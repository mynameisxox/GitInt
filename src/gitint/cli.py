from __future__ import annotations

import re
import shutil
import tempfile
from contextlib import contextmanager
from pathlib import Path

import typer
from typer.core import TyperCommand, TyperGroup
from rich.console import Console
from rich.style import Style
from rich.table import Table
from rich.text import Text

from .collect.repo import analyze_repo
from .collect.org import analyze_org
from .collect.user import analyze_user, search_emails
from . import depth as depths
from .config import Config
from .github import GitHubAPI, clone_repo, count_pr_refs, parse_repo_url, parse_user, remove_clone
from .models import EntityType, Run, entity_id
from .pivot.consensus import FAST_AT_ONCE, record_pivot, run_consensus_cmd
from .scan.secrets import group_findings, scan_secrets
from .session import SESSION
from .tools import external

console = Console()
DESCRIPTION = "GitHub OSINT: contributors, secrets, pivots."


EPILOG = (
    "Run [bold]gitint -h COMMAND[/] for a command's arguments and options.\n\n"
    "Examples:\n\n"
    "  gitint repo https://github.com/owner/repo\n\n"
    "  gitint repo owner/repo --no-secrets --grep 'AKIA[0-9A-Z]{16}'\n\n"
    "  gitint user https://github.com/login\n\n"
    "  gitint org https://github.com/some-org"
)


class _Group(TyperGroup):
    def parse_args(self, ctx, args):
        if len(args) > 1 and args[0] in ("-h", "--help") and args[1] in self.commands:
            args = [args[1], args[0], *args[2:]]
        return super().parse_args(ctx, args)

    def format_help(self, ctx, formatter):
        console.print(f"\n [bold]{DESCRIPTION}[/]")
        clean = self.commands.get("clean")
        if clean is not None:
            # What `clean` would free, measured now.
            clean.short_help = f"{CLEAN_HELP} (currently {_cache_usage(Config.load().cache_dir / 'repos')})"
        super().format_help(ctx, formatter)


class _Command(TyperCommand):
    def get_help_option(self, ctx):
        option = super().get_help_option(ctx)
        if option is not None:
            option.hidden = True
        return option


app = typer.Typer(cls=_Group, add_completion=False, no_args_is_help=True,
                  rich_markup_mode="rich", epilog=EPILOG,
                  context_settings={"help_option_names": ["-h", "--help"]})


def _ensure(name: str, cfg: Config) -> str | None:
    tool = external.TOOLS[name]
    path = tool.path()
    if path:
        return path
    if not typer.confirm(f"{name} is not installed. Install it "
                         f"({tool.describe_install()})?", default=True):
        console.print(f"[yellow]Skipping {name}.[/]")
        return None
    with console.status(f"Installing {name}…"):
        try:
            path = external.install(tool, cfg.github_token)
        except external.InstallError as exc:
            console.print(f"[red]Could not install {name}:[/] {exc}")
            if exc.tail:
                console.print(exc.tail, style="dim", markup=False, highlight=False)
            console.print(f"Full log: {exc.log}")
            return None
    console.print(f"[green]✓[/] {name} installed")
    return path


def _config(depth: str | None) -> Config:
    cfg = Config.load()
    if depth is not None:
        if depth not in depths.DEPTHS:
            raise typer.BadParameter("fast, standard or deep", param_hint="--depth")
        cfg.depth = depth
    return cfg


def _depth(cfg: Config):
    return depths.get(cfg.depth)


def _api(cfg: Config) -> GitHubAPI:
    if not cfg.github_token:
        console.print("[yellow]No GitHub token found — limited to 60 requests/hour. "
                      "Set GITHUB_TOKEN or run `gh auth login`.[/]")
    return GitHubAPI(cfg.github_token)


PR_PROMPT_LIMIT = 1000


def _confirm(message: str, default: bool) -> bool:
    """typer.confirm, or the default when there is no terminal to ask in."""
    import sys
    if not sys.stdin.isatty():
        return default
    return typer.confirm(message, default=default)


_UI_URL: str | None = None


def _start_ui(disabled: bool, cfg: Config) -> None:
    """Serve the graph view while GitInt runs (interactive runs only: the server
    stops when GitInt exits). The browser is never opened: the link is printed."""
    global _UI_URL
    import sys
    if disabled or _UI_URL or not (sys.stdin.isatty() and sys.stdout.isatty()):
        return
    from .web.server import start
    SESSION.config = cfg  # analyses started from the web view use it
    _UI_URL = start(SESSION)
    if _UI_URL:
        _ui_banner()
        console.print()


def _ui_banner() -> None:
    if _UI_URL:
        console.print(Text("◉ Graph view  ").append_text(_link(_UI_URL, _UI_URL)), soft_wrap=True)


@contextmanager
def _busy(what: str):
    """Tell the graph view what the terminal is doing."""
    previous, SESSION.busy = SESSION.busy, what
    try:
        yield
    finally:
        SESSION.busy = previous


def _page_top() -> None:
    """Every page starts with the graph view link, and a blank line."""
    console.print()
    if _UI_URL:
        _ui_banner()
        console.print()


def _ask(prompt, message: str, **kwargs):
    """A questionary prompt with the graph view link on its first line, so it
    stays on screen while picking from a long list."""
    if _UI_URL:
        kwargs.setdefault("qmark", f"◉ Graph view  {_UI_URL}\n?")
    return prompt(message, **kwargs).unsafe_ask()


@app.command(cls=_Command, short_help="Analyze a repository: contributors, emails, keys and leaked secrets.")
def repo(
    url: str = typer.Argument(..., help="Repository URL (any github.com link) or owner/name."),
    full: bool = typer.Option(False, "--full", help="Full clone without asking (default unless the repo is over 500 MB)."),
    light: bool = typer.Option(False, "--light", help="Metadata only: no file contents, no secret scan."),
    no_secrets: bool = typer.Option(False, "--no-secrets", help="Skip secret scanning."),
    verify: bool = typer.Option(False, "--verify",
                                help="Check whether found keys are live (authorized use only)."),
    grep: list[str] = typer.Option(None, "--grep", help="Extra regex to search for (repeatable)."),
    live: bool = typer.Option(False, "--live", help="Show Consensus output live, one target at a time."),
    keep_cache: bool = typer.Option(False, "--keep-cache", help="Keep the cloned repo after the run."),
    depth: str = typer.Option(None, "--depth", metavar="fast|standard|deep",
                              help="How far to dig: fast, standard (default) or deep."),
    no_ui: bool = typer.Option(False, "--no-ui", help="Don't serve the graph view."),
):
    """Clones the repo (all branches, tags and pull requests) and lists everyone who
    committed, merged or is named in a commit: names, emails, GitHub logins,
    commit timezones and co-authors (--depth sets how many logins are looked up). Then
    scans the whole history for secrets with trufflehog and gitleaks, plus your own
    --grep patterns. Each finding links to its source on GitHub.
    """
    try:
        ref = parse_repo_url(url)
    except ValueError as exc:
        raise typer.BadParameter(str(exc), param_hint="URL")
    for pattern in grep or []:
        try:
            re.compile(pattern)
        except re.error as exc:
            raise typer.BadParameter(f"{pattern!r}: {exc}", param_hint="--grep")
    cfg = _config(depth)
    _start_ui(no_ui, cfg)
    api = _api(cfg)
    try:
        if not _repo_flow(cfg, api, ref, full=full, light=light, no_secrets=no_secrets,
                          verify=verify, grep=grep or None, live=live,
                          keep_cache=keep_cache):
            raise typer.Exit(1)
    finally:
        api.close()


def _repo_flow(cfg: Config, api: GitHubAPI, ref, *, full: bool = False, light: bool = False,
               no_secrets: bool = False, verify: bool = False, grep: list[str] | None = None,
               live: bool = False, keep_cache: bool = False,
               parent: str | None = None) -> bool:
    with _busy(f"Analyzing {ref.full}"):
        run = _collect_repo(cfg, api, ref, full=full, light=light, no_secrets=no_secrets,
                            verify=verify, grep=grep, keep_cache=keep_cache)
    if run is None:
        return False
    SESSION.add("repo", ref.full, run, parent)
    _print_repo(run, ref.full)
    _repo_menu(cfg, api, run, ref.full, live=live, parent=parent)
    return True


def _collect_repo(cfg: Config, api: GitHubAPI, ref, *, full: bool, light: bool,
                  no_secrets: bool, verify: bool, grep: list[str] | None,
                  keep_cache: bool) -> Run | None:
    run = Run(target=ref.full, kind="repo")

    meta = api.repo(ref)
    if meta.get("message") == "Not Found":
        console.print(f"[red]Repository not found:[/] {ref.full}")
        return None
    size_mb = (meta.get("size") or 0) / 1024

    use_light = light
    if not light and not full and size_mb > cfg.large_repo_mb:
        use_light = not _confirm(
            f"{ref.full} is ~{size_mb:.0f} MB. Full clone (scan whole history)?", default=False)

    with console.status(f"[cyan]Counting pull requests of {ref.full}…[/]"):
        prs = count_pr_refs(ref)
    include_prs = prs <= PR_PROMPT_LIMIT or _confirm(
        f"{ref.full} has {prs:,} pull requests. Include their commits too (slow)?", default=False)

    mode = "light" if use_light else "full"
    with console.status(f"[cyan]Cloning {ref.full} ({mode})…[/]") as status:
        clone = clone_repo(ref, cfg.cache_dir, light=use_light, include_pr_refs=include_prs,
                           on_step=lambda m: status.update(
                               f"[cyan]Cloning {ref.full} ({mode}) — {m}…[/]"))
    console.print(f"[cyan]Cloned[/] {ref.full} ({mode}"
                  + (f", {prs:,} pull requests" if include_prs and prs else
                     ", without pull requests" if prs else "") + ")")
    if prs and not include_prs:
        run.limit(f"{prs:,} pull requests left out")
    try:
        analyze_repo(run, ref, clone, api, grep_patterns=grep, repo_meta=meta,
                     depth=_depth(cfg))
        if no_secrets:
            run.meta["secrets_skipped"] = "--no-secrets"
        elif use_light:
            run.meta["secrets_skipped"] = "light clone"
        else:
            if verify:
                console.print("[red]--verify will test found keys against their providers. "
                              "Only do this within an authorized engagement.[/]")
            th = _ensure("trufflehog", cfg)
            gl = _ensure("gitleaks", cfg)
            if th or gl:
                with console.status("[cyan]Scanning for secrets…[/]") as status:
                    found = scan_secrets(
                        run, clone.path, ref.full, th, gl, verify=verify,
                        on_step=lambda m: status.update(f"[cyan]Scanning — {m}[/]"))
                console.print(f"[cyan]Secret scan done[/] — {found} finding(s)")
                run.meta["secrets_scanned"] = True
                run.meta["secret_tools"] = " + ".join(t for t, ok in (("TruffleHog", th), ("Gitleaks", gl)) if ok)
            else:
                run.meta["secrets_skipped"] = "TruffleHog and Gitleaks unavailable"
    finally:
        if not keep_cache:
            remove_clone(clone.path)
    return run


@app.command(cls=_Command, short_help="Analyze a user: profile, GPG/SSH keys, orgs and repos.")
def user(
    login: str = typer.Argument(..., help="GitHub username or profile URL."),
    max_repos: int = typer.Option(None, "--max-repos",
                                  help="Cap on repos listed (default: set by --depth)."),
    depth: str = typer.Option(None, "--depth", metavar="fast|standard|deep",
                              help="How far to dig: fast, standard (default) or deep."),
    live: bool = typer.Option(False, "--live", help="Show Consensus output live, one target at a time."),
    no_ui: bool = typer.Option(False, "--no-ui", help="Don't serve the graph view."),
):
    """Collects the public profile (name, company, location, bio, public email),
    the emails found in their GPG keys, the commits of their own repos and their
    gists, the repos GitHub's commit search finds for those emails, their SSH keys,
    organizations, followers, following and repos. --depth sets how many of each
    are read; the page says what a cap left out.
    """
    try:
        login = parse_user(login)
    except ValueError as exc:
        raise typer.BadParameter(str(exc), param_hint="LOGIN")
    cfg = _config(depth)
    _start_ui(no_ui, cfg)
    api = _api(cfg)
    try:
        if not _user_flow(cfg, api, login, max_repos=max_repos, live=live):
            raise typer.Exit(1)
    finally:
        api.close()


def _user_flow(cfg: Config, api: GitHubAPI, login: str, *, max_repos: int | None = None,
               live: bool = False, parent: str | None = None) -> bool:
    run = Run(target=login, kind="user")
    try:
        with _busy(f"Analyzing {login}"), \
                console.status(f"[cyan]Collecting {login}…[/]") as status:
            profile = api.user(login)
            is_org = profile.get("type") == "Organization"
            if not is_org:
                analyze_user(run, login, api, max_repos=max_repos, profile=profile,
                             depth=_depth(cfg),
                             on_step=lambda m: status.update(f"[cyan]Collecting {login} — {m}[/]"),
                             trufflehog=external.TOOLS["trufflehog"].path(),
                             gitleaks=external.TOOLS["gitleaks"].path())
    except LookupError as exc:
        console.print(f"[red]{exc}[/]")
        return False
    if is_org:
        console.print(f"[dim]{login} is an organization.[/]")
        return _org_flow(cfg, api, login, max_repos=max_repos, live=live, parent=parent)
    login = run.meta["users"][-1]
    SESSION.add("user", login, run, parent)
    _print_user(run, login)
    _user_menu(cfg, api, run, login, live=live, parent=parent,
               max_repos=max_repos)
    return True


@app.command(cls=_Command, short_help="Analyze an organization: profile, public members and repos.")
def org(
    login: str = typer.Argument(..., help="Organization login or URL."),
    max_repos: int = typer.Option(None, "--max-repos",
                                  help="Cap on repos listed (default: set by --depth)."),
    depth: str = typer.Option(None, "--depth", metavar="fast|standard|deep",
                              help="How far to dig: fast, standard (default) or deep."),
    live: bool = typer.Option(False, "--live", help="Show Consensus output live, one target at a time."),
    no_ui: bool = typer.Option(False, "--no-ui", help="Don't serve the graph view."),
):
    """Collects the organization's public profile (name, description, location,
    blog, email, creation date), its public members and its repos. --depth sets
    how many of each are read; the page says what a cap left out.
    """
    try:
        login = parse_user(login)
    except ValueError as exc:
        raise typer.BadParameter(str(exc), param_hint="LOGIN")
    cfg = _config(depth)
    _start_ui(no_ui, cfg)
    api = _api(cfg)
    try:
        if not _org_flow(cfg, api, login, max_repos=max_repos, live=live):
            raise typer.Exit(1)
    finally:
        api.close()


def _org_flow(cfg: Config, api: GitHubAPI, login: str, *, max_repos: int | None = None,
              live: bool = False, parent: str | None = None) -> bool:
    run = Run(target=login, kind="org")
    try:
        with _busy(f"Analyzing {login}"), \
                console.status(f"[cyan]Collecting {login}…[/]") as status:
            login = analyze_org(run, login, api, max_repos=max_repos, depth=_depth(cfg),
                                on_step=lambda m:
                                status.update(f"[cyan]Collecting {login} — {m}[/]"))
    except LookupError as exc:
        console.print(f"[red]{exc}[/]")
        return False
    SESSION.add("org", login, run, parent)
    _print_org(run, login)
    _org_menu(cfg, api, run, login, live=live, parent=parent, max_repos=max_repos)
    return True


def _pick_save(prompt: str) -> str | None:
    import questionary
    from . import saves

    found = saves.list_saves()
    if not found:
        console.print("No saves yet. [dim]Save a session from its menu or from the graph view.[/]")
        return None
    width = max(len(s.name) for s in found)
    try:
        picked = _ask(questionary.select, prompt, choices=[
            questionary.Choice(f"{s.name:<{width}}  {_save_pages(s.pages)}", s.name) for s in found
        ] + [questionary.Choice("Back", "__back")])
    except KeyboardInterrupt:
        return None
    return None if picked in (None, "__back") else picked


def _open_save(name: str) -> bool:
    """Back to a saved session: its pages, and the graph view as it was left (the
    cards where they were, the zones, the view). Its first page's menu follows."""
    from . import saves

    if SESSION.pages:
        console.print("[red]A session is already open in this run.[/]")
        return False
    try:
        saves.load(name, SESSION)
    except (LookupError, ValueError) as exc:
        console.print(f"[red]{exc}[/]")
        return False
    if not SESSION.pages:
        console.print(f"[yellow]{name} has no pages.[/]")
        return False
    cfg = Config.load()
    _start_ui(False, cfg)
    console.print(f"[cyan]Opened[/] {name} — {_save_pages([p.name for p in SESSION.pages])}")
    api = _api(cfg)
    try:
        first = SESSION.pages[0]
        if first.kind == "repo":
            _print_repo(first.run, first.name)
            _repo_menu(cfg, api, first.run, first.name, live=False)
        elif first.kind == "org":
            _print_org(first.run, first.name)
            _org_menu(cfg, api, first.run, first.name, live=False)
        else:
            _print_user(first.run, first.name)
            _user_menu(cfg, api, first.run, first.name, live=False)
    finally:
        api.close()
    return True


def _save_pages(pages: list[str]) -> str:
    if not pages:
        return "no pages"
    more = len(pages) - 1
    return pages[0] + (f" + {more} page{'s' if more > 1 else ''}" if more else "")


def _save_date(at: str | None) -> str:
    from datetime import datetime
    if not at:
        return "—"
    try:
        return datetime.fromisoformat(at).astimezone().strftime("%Y-%m-%d %H:%M")
    except ValueError:
        return at


@app.command("saves", cls=_Command, short_help="Saved sessions and their size: open or delete them.")
def saves_():
    """Lists the sessions saved in ~/.local/share/gitint/saves, the latest first,
    with the size each takes, then offers to open one (its graph view as it was
    left, its first page's menu) or delete some. Saves hold everything found,
    secrets included: keep them to yourself.
    """
    import sys
    import questionary
    from . import saves

    found = saves.list_saves()
    if not found:
        console.print("No saves yet. [dim]Save a session from its menu or from the graph view.[/]")
        return
    table = Table(box=None, header_style="dim", pad_edge=False)
    table.add_column("save", no_wrap=True)
    table.add_column("pages")
    table.add_column("saved", no_wrap=True, style="dim")
    table.add_column("size", justify="right", no_wrap=True)
    for s in found:
        table.add_row(s.name, _save_pages(s.pages), _save_date(s.saved_at), saves.human_size(s.size))
    console.print()
    console.print(table)
    console.print(f"\n[dim]{len(found)} save{'s' if len(found) > 1 else ''}, "
                  f"{saves.human_size(sum(s.size for s in found))} in {saves.saves_dir()}[/]")
    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        return
    console.print()
    try:
        action = _ask(questionary.select, "What next?", choices=[
            questionary.Choice("Open a save", "open"),
            questionary.Choice("Delete saves", "delete"),
            questionary.Choice("Quit", "quit"),
        ])
        if action == "open":
            name = _pick_save("Which save to open?")
            if name:
                _open_save(name)
        elif action == "delete":
            width = max(len(s.name) for s in found)
            picked = _ask(questionary.checkbox,
                          "Which saves to delete? (space to select, enter to confirm)",
                          choices=[questionary.Choice(
                              f"{s.name:<{width}}  {saves.human_size(s.size):>8}  {_save_pages(s.pages)}", s)
                              for s in found])
            _delete_saves(picked or [])
    except KeyboardInterrupt:
        return


def _delete_saves(picked: list) -> None:
    from . import saves

    if not picked:
        return
    size = saves.human_size(sum(s.size for s in picked))
    names = ", ".join(s.name for s in picked)
    if not _confirm(f"Delete {names} ({size})? This can't be undone.", default=False):
        return
    for s in picked:
        saves.delete(s.name)
    console.print(f"[green]Deleted[/] {names} ({size} freed)")


CLEAN_HELP = "Delete all cloned repositories from the cache"


def _cache_size(repos: Path) -> int:
    return sum(f.stat().st_size for f in repos.rglob("*") if f.is_file()) if repos.exists() else 0


def _cache_usage(repos: Path) -> str:
    size = _cache_size(repos)
    if not size:
        return "empty"
    return f"{size / 1e9:.1f} GB" if size >= 1e9 else f"{max(1, round(size / 1e6))} MB"


@app.command(cls=_Command, short_help=CLEAN_HELP + ".")
def clean(
    yes: bool = typer.Option(False, "--yes", "-y", help="Skip confirmation."),
):
    """Deletes the cloned repos in ~/.cache/gitint/repos: those kept with
    --keep-cache, or left behind by an interrupted run.
    """
    repos = Config.load().cache_dir / "repos"
    if not _cache_size(repos):
        shutil.rmtree(repos, ignore_errors=True)  # empty folders at most
        console.print("Nothing to clean.")
        return
    size_mb = _cache_size(repos) / 1e6
    if not yes and not typer.confirm(
            f"Delete all cloned repos in {repos} (~{size_mb:.0f} MB)?", default=True):
        return
    shutil.rmtree(repos, ignore_errors=True)
    console.print(f"[green]Removed[/] {repos} (~{size_mb:.0f} MB freed)")


def _ask_depth(count: int) -> bool | None:
    """Fast or deep search; None if the question was dismissed."""
    import questionary

    each = " per target" if count > 1 else ""
    try:
        return _ask(questionary.select, "How deep should Consensus search?", choices=[
            questionary.Choice(f"Fast — about 20 s{each}: the 300 most common sites "
                               "(GitHub, Instagram, Telegram, Snapchat…)", False),
            questionary.Choice(f"Deep — about 6 min{each}: every check Consensus has, "
                               "~9,400 sites and modules; finds more, one target at a time", True),
        ])
    except KeyboardInterrupt:
        return None


def _run_pivots(cfg: Config, run: Run, targets: list[str], live: bool, deep: bool) -> None:
    binary = _ensure("consensus", cfg)
    if not binary:
        return
    targets = list(dict.fromkeys(targets))
    out_dir = Path(tempfile.mkdtemp(prefix="gitint-"))

    def done(result, i: int) -> None:
        record_pivot(run, result)
        console.print(f"  ({i}/{len(targets)}) ", end="")
        _report_pivot(result)

    plural = "s" if len(targets) != 1 else ""
    try:
        with _busy(f"Consensus on {len(targets)} target{plural}"):
            def search(t: str):
                return run_consensus_cmd(t, binary, out_dir, live=live,
                                         requests=cfg.consensus_requests, deep=deep)

            # Deep searches (and live output) one at a time; fast ones side by
            # side, as many as FAST_AT_ONCE (see pivot/consensus.py).
            if deep or live or len(targets) == 1:
                for i, t in enumerate(targets, 1):
                    console.print(f"[cyan]Consensus[/] {t}…")
                    done(search(t), i)
            else:
                from concurrent.futures import ThreadPoolExecutor, as_completed
                console.print(f"[cyan]Consensus[/] on {len(targets)} targets…")
                with ThreadPoolExecutor(max_workers=FAST_AT_ONCE) as pool:
                    futures = [pool.submit(search, t) for t in targets]
                    for i, future in enumerate(as_completed(futures), 1):
                        done(future.result(), i)
    finally:
        shutil.rmtree(out_dir, ignore_errors=True)
    _print_accounts(run, targets)


def _report_pivot(result) -> None:
    if not result.ok:
        console.print(f"[red]✗[/] {result.target} — Consensus failed")
        if result.error_tail:
            console.print(result.error_tail, style="dim", markup=False, highlight=False)
        return
    n = len(result.accounts)
    console.print(f"[green]✓[/] {result.target} — {n} account{'s' if n != 1 else ''} found")


def _print_accounts(run: Run, targets: list[str]) -> None:
    wanted = {t.lower() for t in targets}
    rows = []
    for edge in run.edges:
        if edge.rel != "account":
            continue
        src, acc = run.entities.get(edge.src), run.entities.get(edge.dst)
        if src and acc and src.value.lower() in wanted:
            rows.append((src.value, acc.attrs))
    if not rows:
        return
    rows.sort(key=lambda r: (r[0], -(r[1].get("confidence") or 0)))
    table = Table(title="Accounts found by Consensus")
    table.add_column("target", overflow="fold", max_width=24)
    table.add_column("site", no_wrap=True)
    table.add_column("conf.", justify="right", no_wrap=True)
    table.add_column("found", no_wrap=True)
    table.add_column("link", overflow="fold", min_width=26)
    previous = None
    for target, acc in rows:
        conf = acc.get("confidence")
        table.add_row(target if target != previous else "", str(acc.get("site") or ""),
                      f"{conf:.0%}" if isinstance(conf, (int, float)) else "—",
                      "profile" if _is_profile_url(acc["url"]) else "[dim]account[/]",
                      Text(acc["url"], style=Style(link=acc["url"], color="cyan")))
        previous = target
    console.print(table)


def _is_profile_url(url: str) -> bool:
    """A link to a page of its own, not just the site's home or login page."""
    from urllib.parse import urlparse
    parsed = urlparse(url)
    path = parsed.path.strip("/").lower()
    return bool(path or parsed.query) and path not in ("login", "signin", "sign-in", "signup",
                                                        "register", "account", "accounts")


def _pivot_candidates(run: Run) -> list:
    ids = {e.dst for e in run.edges if e.rel in ("email", "username")}
    return [run.entities[i] for i in ids if i in run.entities and (
        run.entities[i].type is EntityType.USERNAME or
        (run.entities[i].type is EntityType.EMAIL and run.entities[i].attrs.get("pivotable")))]


def _pivotable_targets(run: Run) -> list[str]:
    return [e.value for e in _pivot_candidates(run)]


def _offer_pivots(cfg: Config, run: Run, live: bool) -> None:
    import sys
    if not (sys.stdin.isatty() and sys.stdout.isatty()) or not _pivotable_targets(run):
        return
    console.print()
    targets = _select_targets(run)
    if not targets:
        return
    deep = _ask_depth(len(targets))
    if deep is None:
        return
    try:
        _run_pivots(cfg, run, targets, live=live, deep=deep)
    except KeyboardInterrupt:
        console.print("\n[yellow]Stopped.[/]")


def _run_menu(name: str, parent: str | None, build, redraw=None) -> None:
    """Loop over `build()` -> [(label, action)]: a menu of the actions, then Save
    session, then Go back / Quit. An action that returns True went to another
    page: this page is shown again before its menu."""
    import sys
    import questionary

    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        return
    while True:
        items = build()
        choices = [questionary.Choice(label, i) for i, (label, _) in enumerate(items)]
        choices.append(questionary.Choice(_save_label(), "save"))
        choices.append(questionary.Choice(f"Go back to {parent}" if parent else "Quit", "quit"))
        console.print()
        try:
            picked = _ask(questionary.select,
                          f"{name} — what next? (Ctrl+C to {'go back' if parent else 'quit'})",
                          choices=choices)
        except KeyboardInterrupt:
            return
        if picked in (None, "quit"):
            return
        if picked == "save":
            _run_action(_save_session)
            continue
        if _run_action(items[picked][1]) and redraw:
            redraw()


def _save_label() -> str:
    if not SESSION.save_name:
        return "Save session"
    return f"Save session ({SESSION.save_name}{'' if SESSION.unsaved else ', up to date'})"


def _save_session() -> bool:
    """Write everything explored, and the graph view's layout, to a save."""
    import questionary
    from . import saves

    current = SESSION.save_name
    name = _ask(questionary.text, "Save as:", default=current or saves.default_name(SESSION),
                validate=lambda v: saves.name_problem(v.strip()) or True).strip()
    if name != current and saves.path_of(name).exists() and not _ask(
            questionary.confirm, f"A save named {name} already exists. Replace it?", default=False):
        return False
    path = saves.save(SESSION, name)
    console.print(f"[green]✓[/] Saved as [bold]{name}[/] ({saves.human_size(path.stat().st_size)}) "
                  "[dim]— reopen it from[/] gitint saves")
    return False


def _run_action(action) -> bool:
    try:
        return bool(action())
    except KeyboardInterrupt:
        console.print("\n[yellow]Stopped.[/]")
        return False


def _with_consensus(items: list, cfg: Config, run: Run, live: bool) -> list:
    """Consensus last among the actions."""
    if _pivot_candidates(run):
        items.append(("Consensus lookup",
                      lambda: _offer_pivots(cfg, run, live=live)))
    return items


def _account_flow(cfg: Config, api: GitHubAPI, login: str, *, live: bool,
                  parent: str | None, max_repos: int | None = None) -> bool:
    """User or organization, whichever `login` is."""
    return _user_flow(cfg, api, login, max_repos=max_repos, live=live, parent=parent)


def _repo_menu(cfg: Config, api: GitHubAPI, run: Run, name: str, live: bool,
               parent: str | None = None) -> None:
    repo = run.entities.get(entity_id(EntityType.REPO, name))
    owner = (repo.attrs.get("owner") if repo else None) or name.split("/")[0]
    is_org = bool(repo and repo.attrs.get("owner_type") == "Organization")

    def analyze_contributor() -> bool:
        picked = _pick_contributor(run, owner, is_org)
        return bool(picked) and _account_flow(cfg, api, picked, live=live, parent=name)

    def build():
        # The owner is in the list too, an organization included.
        items = [("Contributors analysis", analyze_contributor)]
        return _with_consensus(items, cfg, run, live)

    _run_menu(name, parent, build, redraw=lambda: _print_repo(run, name))


def _contributors_with_login(run: Run) -> list:
    people = [e for e in run.entities.values()
              if e.type is EntityType.PERSON and e.attrs.get("login")]
    return sorted(people, key=_people_order)


def _pick_contributor(run: Run, owner: str, is_org: bool) -> str | None:
    """A contributor, or the repo's owner: listed first when it is not a contributor
    (an organization, or an owner without commits here)."""
    import questionary

    people = _contributors_with_login(run)
    width = len(str(len(people)))
    choices = [questionary.Choice("Back", "__back"), questionary.Separator()]
    if not any(p.attrs["login"].lower() == owner.lower() for p in people):
        choices.append(questionary.Choice(
            f"{'':>{width}}  {owner} (owner{', organization' if is_org else ''})", owner))
    for i, p in enumerate(people, 1):
        commits = p.attrs.get("commit_count") or 0
        roles = "".join(f" ({r})" for r in p.attrs.get("roles") or [])
        choices.append(questionary.Choice(
            f"{i:>{width}}  {p.attrs['login']}{roles}  ({commits} commit{'s' if commits != 1 else ''})",
            p.attrs["login"]))
    try:
        answer = _ask(questionary.select, "Which contributor? (type to filter, Ctrl+C to go back)",
                                    choices=choices, use_search_filter=True,
                                    use_jk_keys=False)
    except KeyboardInterrupt:
        return None
    return None if answer in (None, "__back") else answer


def _user_menu(cfg: Config, api: GitHubAPI, run: Run, login: str, live: bool,
               parent: str | None = None, max_repos: int | None = None) -> None:
    import questionary

    person = run.entities[entity_id(EntityType.PERSON, login)]

    def analyze(picked: str | None) -> bool:
        return bool(picked) and _account_flow(cfg, api, picked, max_repos=max_repos,
                                              live=live, parent=login)

    def pager(kind: str) -> _Pages:
        return _Pages(f"{kind.capitalize()} of {login}",
                      lambda page: api.user_follows_page(login, kind, page),
                      total=person.attrs.get(kind) or 0)

    def pick_follow() -> bool:
        kinds = [k for k in ("followers", "following") if person.attrs.get(k)]
        kind = kinds[0] if len(kinds) == 1 else _ask(questionary.select,
            "Which list?", choices=[questionary.Choice(
                f"{k.capitalize()} ({person.attrs[k]:,})", k) for k in kinds])
        return analyze(_pick_account(pager(kind)))

    def search_more() -> bool:
        depth = depths.for_api(_depth(cfg), api)
        with console.status("[cyan]Searching GitHub…[/]") as status:
            search_emails(run, person, api, lambda m: status.update(f"[cyan]Searching — {m}[/]"),
                          limit=run.meta.get("emails_not_searched") or 0,
                          pages=depth.search_pages)
        return True

    def pick_org() -> bool:
        orgs = [o.value for o in _linked(run, person.id, "member_of")]
        picked = _pick_name("Which organization? (Ctrl+C to go back)", orgs)
        return bool(picked) and _org_flow(cfg, api, picked, max_repos=max_repos, live=live,
                                          parent=login)

    def build():
        items = []
        for rel, kind in (("followed_by", "followers"), ("follows", "following")):
            total = person.attrs.get(kind) or 0
            if total > len(_linked(run, person.id, rel)):
                items.append((f"{kind.capitalize()} list ({total:,})",
                              lambda kind=kind: analyze(_browse_accounts(pager(kind)))))
        if person.attrs.get("followers") or person.attrs.get("following"):
            items.append(("Followers/following analysis", pick_follow))
        if _linked(run, person.id, "member_of"):
            items.append(("Org analysis", pick_org))
        left = run.meta.get("emails_not_searched") or 0
        if left:
            items.append((f"Search GitHub for commits by {left} more "
                          f"email{'s' if left > 1 else ''}", search_more))
        _repo_items(items, cfg, api, run, _linked(run, person.id, "owns"), login, live)
        return _with_consensus(items, cfg, run, live)

    _run_menu(login, parent, build, redraw=lambda: _print_user(run, login))


def _org_menu(cfg: Config, api: GitHubAPI, run: Run, login: str, live: bool,
              parent: str | None = None, max_repos: int | None = None) -> None:
    org = run.entities[entity_id(EntityType.ORG, login)]
    members = _Pages(f"Public members of {login}",
                     lambda page: api.org_members_page(login, page))

    def analyze(picked: str | None) -> bool:
        return bool(picked) and _account_flow(cfg, api, picked, max_repos=max_repos,
                                              live=live, parent=login)

    def build():
        items = []
        shown = len(_linked(run, org.id, "member"))
        if (org.attrs.get("members_first_page") or 0) > shown:
            items.append(("Members list",
                          lambda: analyze(_browse_accounts(members))))
        if shown:
            items.append(("Member analysis",
                          lambda: analyze(_pick_account(members))))
        _repo_items(items, cfg, api, run, _linked(run, org.id, "owns"), login, live)
        return _with_consensus(items, cfg, run, live)

    _run_menu(login, parent, build, redraw=lambda: _print_org(run, login))


def _repo_items(items: list, cfg: Config, api: GitHubAPI, run: Run, repos: list,
                owner: str, live: bool) -> None:
    if len(repos) > REPOS_SHOWN:
        items.append((f"Repositories list ({len(repos)})", lambda: (
            _page_top(), _section(f"Repositories of {owner} ({len(repos)})"),
            _print_repos(repos))[-1]))
    if repos:
        items.append(("Repository analysis",
                      lambda: _pick_and_analyze_repo(cfg, api, repos, owner, live=live)))
    if any(not r.attrs.get("fork") for r in repos):
        items.append(("Secret scan",
                      lambda: _scan_repos(cfg, run, repos)))


class _Pages:
    """A GitHub list fetched 100 per page, cached; `total` may be unknown."""

    def __init__(self, title: str, fetch, total: int | None = None):
        self.title, self.fetch, self.total = title, fetch, total
        self.cache: dict[int, list[dict] | None] = {}

    @property
    def pages(self) -> int | None:
        import math
        return max(1, math.ceil(self.total / 100)) if self.total else None

    def get(self, page: int) -> list[dict]:
        if self.cache.get(page) is None:
            with console.status(f"[cyan]Fetching {self.title[0].lower() + self.title[1:]}, "
                                f"page {page}…[/]"):
                self.cache[page] = self.fetch(page)
        return self.cache[page] or []

    def label(self, page: int) -> str:
        return f"page {page}/{self.pages}" if self.pages else f"page {page}"


def _page_nav(pager: _Pages, page: int, count: int) -> list:
    import questionary

    pages = pager.pages
    nav = []
    if count == 100 and (pages is None or page < pages):
        nav.append(questionary.Choice(
            f"Next page ({page + 1}{'/' + str(pages) if pages else ''})", "__next"))
    if page > 1:
        nav.append(questionary.Choice(
            f"Previous page ({page - 1}{'/' + str(pages) if pages else ''})", "__prev"))
    if pages and pages > 2:
        nav.append(questionary.Choice("Go to page…", "__goto"))
    return nav


def _ask_page(pages: int) -> int:
    import questionary

    answer = _ask(questionary.text,
        f"Page (1-{pages}):",
        validate=lambda v: (v.isdigit() and 1 <= int(v) <= pages)
        or f"Enter a number between 1 and {pages}")
    return int(answer)


def _pick_account(pager: _Pages, page: int = 1) -> str | None:
    """Pick one account from a paged list, 100 per page, in list order."""
    import questionary

    while True:
        accounts = pager.get(page)
        first = (page - 1) * 100 + 1
        choices = _page_nav(pager, page, len(accounts))
        choices.append(questionary.Choice("Back", "__back"))
        choices.append(questionary.Separator())
        width = len(str(first + len(accounts) - 1))
        choices += [questionary.Choice(f"{i:>{width}}  {acc['login']}", acc["login"])
                    for i, acc in enumerate(accounts, first)]
        try:
            answer = _ask(questionary.select,
                f"{pager.title}, {pager.label(page)}: who to analyze?",
                choices=choices, use_search_filter=True, use_jk_keys=False)
            if answer == "__goto":
                page = _ask_page(pager.pages)
                continue
        except KeyboardInterrupt:
            return None
        if answer == "__next":
            page += 1
        elif answer == "__prev":
            page -= 1
        elif answer in (None, "__back"):
            return None
        else:
            return answer


def _browse_accounts(pager: _Pages) -> str | None:
    import questionary

    page = 1
    while True:
        accounts = pager.get(page)
        first = (page - 1) * 100 + 1
        span = f"{first:,}–{first + len(accounts) - 1:,}" if accounts else "none"
        total = f" of {pager.total:,}" if pager.total else ""
        _page_top()
        table = Table(title=f"{pager.title} — {pager.label(page)} ({span}{total})",
                      box=None, header_style="dim")
        table.add_column("#", justify="right", style="dim")
        table.add_column("login", no_wrap=True)
        table.add_column("account id", justify="right", style="dim")
        table.add_column("type", style="dim")
        for i, acc in enumerate(accounts, first):
            table.add_row(str(i), _link(acc["login"], f"https://github.com/{acc['login']}"),
                          str(acc.get("id") or ""),
                          "" if acc.get("type") == "User" else str(acc.get("type") or ""))
        console.print(table)

        choices = _page_nav(pager, page, len(accounts))
        if accounts:
            choices.append(questionary.Choice("Account analysis…", "__pick"))
        choices.append(questionary.Choice("Back to menu", "__back"))
        try:
            action = _ask(questionary.select, "Page:", choices=choices)
            if action == "__goto":
                page = _ask_page(pager.pages)
                continue
            if action == "__pick":
                picked = _pick_account(pager, page=page)
                if picked:
                    return picked
                continue
        except KeyboardInterrupt:
            return None
        if action == "__next":
            page += 1
        elif action == "__prev":
            page -= 1
        else:
            return None


def _pick_name(prompt: str, names: list[str]) -> str | None:
    import questionary

    choices = [questionary.Choice("Back", "__back"), questionary.Separator()]
    choices += [questionary.Choice(n, n) for n in names]
    try:
        answer = _ask(questionary.select, prompt, choices=choices)
    except KeyboardInterrupt:
        return None
    return None if answer in (None, "__back") else answer


def _pick_and_analyze_repo(cfg: Config, api: GitHubAPI, repos: list, owner: str,
                           live: bool) -> bool:
    import questionary

    repos = sorted(repos, key=lambda r: (bool(r.attrs.get("fork")), -(r.attrs.get("stars") or 0)))
    choices = [questionary.Choice("Back", "__back"), questionary.Separator()]
    for r in repos:
        bits = [b for b in (r.attrs.get("language"), f"★ {r.attrs.get('stars') or 0:,}",
                            "fork" if r.attrs.get("fork") else None) if b]
        desc = (r.attrs.get("description") or "")[:50]
        choices.append(questionary.Choice(
            f"{r.value}  ({', '.join(bits)}){'  — ' + desc if desc else ''}", r.value))
    picked = _ask(questionary.select, "Which repo? (type to filter, Ctrl+C to go back)",
                                choices=choices, use_search_filter=True,
                                use_jk_keys=False)
    if not picked or picked == "__back":
        return False
    return _repo_flow(cfg, api, parse_repo_url(picked), live=live, parent=owner)


def _scan_repos(cfg: Config, run: Run, repos: list) -> bool:
    """Clone each of their own repos in turn and scan it like `gitint repo` does."""
    import questionary

    own = sorted((r for r in repos if not r.attrs.get("fork")),
                 key=lambda r: r.attrs.get("pushed_at") or "", reverse=True)
    answer = _ask(questionary.text,
        f"How many of their {len(own)} repos to scan, latest pushed first? (Enter = all)",
        validate=lambda v: v == "" or (v.isdigit() and 1 <= int(v) <= len(own))
        or f"Enter a number between 1 and {len(own)}")
    own = own[:int(answer)] if answer else own
    th, gl = _ensure("trufflehog", cfg), _ensure("gitleaks", cfg)
    if not (th or gl):
        return False
    before = sum(1 for e in run.entities.values() if e.type is EntityType.SECRET)
    done = 0
    try:
        with _busy("Scanning repos for secrets"):
            for i, r in enumerate(own, 1):
                ref = parse_repo_url(r.value)
                tag = f"({i}/{len(own)}) {ref.full}"
                if (r.attrs.get("size_kb") or 0) / 1024 > cfg.large_repo_mb:
                    console.print(f"  {tag}: [yellow]skipped[/] (over {cfg.large_repo_mb} MB, "
                                  f"use gitint repo for it)")
                    continue
                with console.status(f"[cyan]{tag} — cloning…[/]") as status:
                    clone = clone_repo(ref, cfg.cache_dir, include_pr_refs=False)
                    try:
                        found = scan_secrets(run, clone.path, ref.full, th, gl, on_step=lambda m:
                                             status.update(f"[cyan]{tag} — {m}[/]"))
                    finally:
                        remove_clone(clone.path)
                done = i
                console.print(f"  {tag}: {found} finding{'s' if found != 1 else ''}")
    except KeyboardInterrupt:
        console.print(f"\n[yellow]Stopped[/] after {done} of {len(own)} repos.")
    run.meta["secrets_scanned"] = True
    if sum(1 for e in run.entities.values() if e.type is EntityType.SECRET) > before:
        _print_secrets(run)
    else:
        console.print("[green]No secrets found.[/]")
    return False


def _person_labels(run: Run) -> dict[str, str]:
    """Email or username id -> the label of the first person it belongs to: one
    pass over the edges, not one per target."""
    labels: dict[str, str] = {}
    for edge in run.edges:
        if edge.rel in ("email", "username") and edge.dst not in labels:
            person = run.entities.get(edge.src)
            if person:
                labels[edge.dst] = person.attrs.get("login") or \
                    (person.attrs.get("names") or [person.value])[0]
    return labels


def _select_targets(run: Run) -> list[str]:
    import sys
    import questionary

    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        console.print("[yellow]Interactive selection needs a terminal.[/]")
        return []

    choices = []
    labels = _person_labels(run)
    for e in _pivot_candidates(run):
        kind = "email" if e.type is EntityType.EMAIL else "username"
        who = labels.get(e.id, "")
        suffix = f"  — {who}" if who and who != e.value else ""
        choices.append(questionary.Choice(
            title=f"{e.value}  [{kind}]{suffix}", value=e.value))
    if len(choices) == 1:
        choices[0].checked = True
    if not choices:
        console.print("[yellow]No pivotable targets found.[/]")
        return []
    choices.sort(key=lambda c: c.title)
    try:
        picked = _ask(questionary.checkbox,
            "Run Consensus on (space to select, Enter to run, Ctrl+C to go back):",
            choices=choices,
            validate=lambda sel: bool(sel) or "Press space to select a target first",
        )
    except KeyboardInterrupt:
        return []
    return picked or []


def _linked(run: Run, src_id: str, rel: str) -> list:
    return [run.entities[e.dst] for e in run.edges
            if e.src == src_id and e.rel == rel and e.dst in run.entities]


def _link(text: str, url: str | None) -> Text:
    return Text(text, style=Style(link=url, color="cyan")) if url else Text(text)


def _section(title: str) -> None:
    console.print(f"\n[bold]{title}[/]")


def _print_user(run: Run, login: str) -> None:
    person = run.entities.get(entity_id(EntityType.PERSON, login))
    if person is None:
        return
    a = person.attrs
    header = Text(a.get("login") or login, style="bold")
    if a.get("name"):
        header.append(f"  {a['name']}")
    if a.get("url"):
        header.append("  ").append_text(_link(a["url"], a["url"]))
    _page_top()
    console.print(header)

    grid = Table.grid(padding=(0, 2))
    grid.add_column(style="dim", no_wrap=True)
    grid.add_column()
    blog = a.get("blog")
    for label, value in (
        ("Bio", a.get("bio")),
        ("Formerly", ", ".join(a.get("former_logins") or [])),
        ("Company", a.get("company")),
        ("Location", a.get("location")),
        ("Blog", _link(blog, blog if str(blog).startswith("http") else f"https://{blog}") if blog else None),
        ("Twitter", _link(f"@{a['twitter']}", f"https://x.com/{a['twitter']}")
         if a.get("twitter") and "links" not in a else None),
        ("Joined", (a.get("created_at") or "")[:10]),
        ("Network", f"{a.get('followers') or 0:,} followers · {a.get('following') or 0:,} following"),
        ("Avatar", _link(a["avatar_url"], a["avatar_url"]) if a.get("avatar_url") else None),
    ):
        if value:
            grid.add_row(label, value)
    console.print(grid)
    _print_links(a.get("links") or [])

    emails = _linked(run, person.id, "email")
    _section(f"Emails ({len(emails)})")
    if emails:
        grid = Table.grid(padding=(0, 2))
        for e in sorted(emails, key=lambda e: (e.attrs.get("noreply", False), e.value)):
            kinds = [s.kind for s in e.sources]
            origin = ", ".join(dict.fromkeys(
                {"profile": "public profile", "gpg_key": "GPG key",
                 "readme": "profile README"}.get(k, k) for k in kinds
                if k != "commit"))
            commits = kinds.count("commit")
            if commits:
                origin = ", ".join(filter(None, [origin, f"{commits} commit{'s' if commits > 1 else ''}"]))
            note = "noreply" if e.attrs.get("noreply") else ""
            grid.add_row(e.value, f"[dim]{origin}[/]", f"[dim]{note}[/]")
        console.print(grid)
    else:
        console.print("[dim]none found[/]")

    gpg = _linked(run, person.id, "gpg_key")
    ssh = _linked(run, person.id, "ssh_key")
    _section("Keys")
    grid = Table.grid(padding=(0, 2))
    grid.add_column(style="dim")
    grid.add_row("GPG", "1 public key" if gpg else "none")
    grid.add_row("SSH", f"{len(ssh)} key{'s' if len(ssh) != 1 else ''}" if ssh else "none")
    for k in ssh:
        key = str(k.attrs.get("key") or k.value)
        grid.add_row("", f"[dim]{key[:28]}…{key[-12:]}[/]" if len(key) > 44 else key)
    console.print(grid)

    orgs = _linked(run, person.id, "member_of")
    _section(f"Organizations ({len(orgs)})")
    console.print(_join_links([(o.value, o.attrs.get("url")) for o in orgs]) if orgs
                  else Text("none public", style="dim"))

    for rel, title, total in (("followed_by", "Followers", a.get("followers")),
                              ("follows", "Following", a.get("following"))):
        people = _linked(run, person.id, rel)
        shown = f", first {len(people)}" if total and total > len(people) else ""
        _section(f"{title} ({total or 0:,}{shown})")
        console.print(_join_links([(p.value, p.attrs.get("profile")) for p in people]) if people
                      else Text("none", style="dim"))

    repos = _linked(run, person.id, "owns")
    forks = sum(1 for r in repos if r.attrs.get("fork"))
    shown = f", latest {REPOS_SHOWN}" if len(repos) > REPOS_SHOWN else ""
    _section(f"Repositories ({len(repos)}{f', {forks} forks' if forks else ''}{shown})")
    if repos:
        _print_repos(repos, limit=REPOS_SHOWN)
        _scan_hint(run, repos)
    else:
        console.print("[dim]none public[/]")
    _print_email_commits(run, emails, repos)
    _print_gists(run, person)
    _print_session_keys(run)
    _print_limits(run)


REPOS_SHOWN = 25
GISTS_SHOWN = 10
SEARCHED_SHOWN = 10


def _print_email_commits(run: Run, emails: list, repos: list) -> None:
    """GitHub's commit search on their addresses: the repos beyond their own."""
    owned = {r.value.lower() for r in repos}
    for e in emails:
        found = e.attrs.get("github_search")
        if not isinstance(found, dict):
            continue
        rows = found.get("repos") or []
        others = [r for r in rows if r["repo"].lower() not in owned]
        own = len(rows) - len(others)
        note = (f", latest {found.get('fetched', 0):,} of {found.get('total', 0):,} commits"
                if found.get("total", 0) > found.get("fetched", 0) else "")
        _section(f"Commits by {e.value} ({len(others)} other repo{'s' if len(others) != 1 else ''}{note})")
        if own:
            console.print(f"[dim]also in {own} of their repos[/]")
        if not others:
            if not own:
                console.print("[dim]none found by GitHub's search[/]")
            continue
        table = Table(box=None, pad_edge=False, show_header=True, header_style="dim")
        table.add_column("repo", no_wrap=True, overflow="ellipsis", max_width=50)
        table.add_column("commits", justify="right", style="dim")
        table.add_column("last", style="dim", no_wrap=True)
        for r in others[:SEARCHED_SHOWN]:
            name = _link(r["repo"], f"https://github.com/{r['repo']}")
            if r.get("copies"):
                name = Text.assemble(name, (f" +{len(r['copies'])} copies", "dim"))
            table.add_row(name, f"{r['commits']:,}", (r.get("last") or "")[:10])
        console.print(table)
    if run.meta.get("github_search_error"):
        console.print(f"[dim]GitHub search stopped: {run.meta['github_search_error']}[/]")


def _print_gists(run: Run, person) -> None:
    gists = sorted(_linked(run, person.id, "gist"),
                   key=lambda g: g.attrs.get("updated_at") or "", reverse=True)
    if not gists:
        return
    shown = f", latest {GISTS_SHOWN}" if len(gists) > GISTS_SHOWN else ""
    _section(f"Gists ({len(gists)}{shown})")
    table = Table(box=None, pad_edge=False, show_header=True, header_style="dim")
    table.add_column("gist", no_wrap=True, overflow="ellipsis", max_width=45)
    table.add_column("files", style="dim", no_wrap=True, overflow="ellipsis", max_width=40)
    table.add_column("updated", style="dim", no_wrap=True)
    for g in gists[:GISTS_SHOWN]:
        files = g.attrs.get("files") or []
        label = g.attrs.get("description") or (files[0] if files else g.value)
        if g.attrs.get("fork_of"):
            label = f"{label} (fork of {g.attrs['fork_of']})"
        table.add_row(_link(label, g.attrs.get("url")), ", ".join(files),
                      (g.attrs.get("updated_at") or "")[:10])
    console.print(table)
    secrets = [s for g in gists for s in _linked(run, g.id, "secret")]
    if secrets:
        _print_secrets(run, secrets)
    elif not run.meta.get("gists_scanned"):
        console.print("[dim]Gists not scanned for secrets: TruffleHog and Gitleaks are not "
                      "installed (a secret scan from the menu installs them).[/]")


def _print_session_keys(run: Run) -> None:
    """This page's people signing with a key seen elsewhere in the session: in
    another repo, or listed on an account analyzed."""
    from . import keys

    found = keys.links_of(list(SESSION.pages), run)
    if not found:
        return
    _section("Same signing key elsewhere in this session")
    for this, other, kind in found:
        where = (f"listed on @{other.login}'s profile" if other.where == "profile"
                 else f"in {other.where}")
        who = f"@{other.login}" if other.login else other.label
        line = Text(f"{this.label} ({this.short}): {who}, {where}",
                    style="bold red" if kind == "accounts" else "")
        console.print(line)


def _print_limits(run: Run) -> None:
    """What the depth's caps left out: the page is not exhaustive."""
    notes = run.meta.get("limits") or []
    if not notes:
        return
    depth = run.meta.get("depth")
    _section("Not exhaustive" + (f" ({depth} depth)" if depth else ""))
    for note in notes:
        console.print(Text(f"• {note}", style="dim"))
    if depth and depth != "deep":
        console.print(Text("--depth deep, or Deep in the graph view, digs further", style="dim"))


def _print_links(links: list[dict]) -> None:
    """Their other accounts: declared on GitHub, or linked from their bio or README."""
    if not links:
        return
    _section(f"Links ({len(links)})")
    grid = Table.grid(padding=(0, 2))
    grid.add_column(style="dim", no_wrap=True)
    for link in links:
        where = [f for f in link.get("from", []) if f != "profile"]
        grid.add_row(link.get("site") or "", _link(link.get("handle") or link["url"], link["url"]),
                     f"[dim]from {', '.join(where)}[/]" if where and "profile" not in
                     link.get("from", []) else "")
    console.print(grid)


def _print_org(run: Run, login: str) -> None:
    org = run.entities.get(entity_id(EntityType.ORG, login))
    if org is None:
        return
    a = org.attrs
    header = Text(a.get("login") or login, style="bold")
    if a.get("name"):
        header.append(f"  {a['name']}")
    header.append("  ").append_text(_link(a["url"], a["url"]))
    header.append("  organization", style="dim")
    _page_top()
    console.print(header)

    grid = Table.grid(padding=(0, 2))
    grid.add_column(style="dim", no_wrap=True)
    grid.add_column()
    blog = a.get("blog")
    for label, value in (
        ("About", a.get("description")),
        ("Location", a.get("location")),
        ("Blog", _link(blog, blog if str(blog).startswith("http") else f"https://{blog}") if blog else None),
        ("Email", a.get("public_email")),
        ("Twitter", _link(f"@{a['twitter']}", f"https://x.com/{a['twitter']}")
         if a.get("twitter") and "links" not in a else None),
        ("Created", (a.get("created_at") or "")[:10]),
        ("Verified", "yes (domain verified by GitHub)" if a.get("verified") else None),
        ("Network", f"{a.get('followers') or 0:,} followers"),
        ("Avatar", _link(a["avatar_url"], a["avatar_url"]) if a.get("avatar_url") else None),
    ):
        if value:
            grid.add_row(label, value)
    console.print(grid)
    _print_links(a.get("links") or [])

    members = _linked(run, org.id, "member")
    more = (a.get("members_first_page") or 0) > len(members)
    _section(f"Public members ({'first ' if more else ''}{len(members)})")
    console.print(_join_links([(m.value, m.attrs.get("profile")) for m in members]) if members
                  else Text("none public", style="dim"))

    repos = _linked(run, org.id, "owns")
    forks = sum(1 for r in repos if r.attrs.get("fork"))
    shown = f", latest {REPOS_SHOWN}" if len(repos) > REPOS_SHOWN else ""
    _section(f"Repositories ({len(repos)}{f', {forks} forks' if forks else ''}{shown})")
    if repos:
        _print_repos(repos, limit=REPOS_SHOWN)
        _scan_hint(run, repos)
    else:
        console.print("[dim]none public[/]")
    _print_limits(run)


def _print_repos(repos: list, limit: int | None = None) -> None:
    repos = sorted(repos, key=lambda r: r.attrs.get("pushed_at") or "", reverse=True)[:limit]
    table = Table(box=None, pad_edge=False, show_header=True, header_style="dim")
    longest = max(len(r.value) + (7 if r.attrs.get("fork") else 0) for r in repos)
    table.add_column("repo", no_wrap=True, min_width=min(longest, 45))
    table.add_column("language", style="dim", no_wrap=True, min_width=10)
    table.add_column("★", justify="right", style="dim", no_wrap=True, min_width=6)
    table.add_column("last push", style="dim", no_wrap=True, min_width=10)
    table.add_column("description", overflow="ellipsis", no_wrap=True, max_width=50)
    for r in repos:
        name = r.value + (" (fork)" if r.attrs.get("fork") else "")
        table.add_row(_link(name, r.attrs.get("url")), r.attrs.get("language") or "",
                      f"{r.attrs.get('stars') or 0:,}", (r.attrs.get("pushed_at") or "")[:10],
                      r.attrs.get("description") or "")
    console.print(table)


def _scan_hint(run: Run, repos: list) -> None:
    if not run.meta.get("secrets_scanned") and any(not r.attrs.get("fork") for r in repos):
        console.print('[dim]Secrets not scanned — pick "Secret scan" in the menu.[/]')


def _join_links(items: list[tuple[str, str | None]]) -> Text:
    out = Text()
    for i, (label, url) in enumerate(items):
        if i:
            out.append(", ", style="dim")
        out.append_text(_link(label, url))
    return out


def _people_order(person) -> tuple:
    roles = person.attrs.get("roles") or []
    return ("owner" not in roles, "first commit" not in roles,
            -(person.attrs.get("commit_count") or 0))


def _print_repo(run: Run, name: str) -> None:
    repo = run.entities.get(entity_id(EntityType.REPO, name))
    _page_top()
    header = Text(name, style="bold")
    if repo and repo.attrs.get("url"):
        header.append("  ").append_text(_link(repo.attrs["url"], repo.attrs["url"]))
    console.print(header)
    if repo and repo.attrs.get("description"):
        console.print(repo.attrs["description"], style="dim", markup=False, highlight=False)
    _print_people(run)
    _print_session_keys(run)
    _print_secrets(run)
    _print_limits(run)


def utc(offset: str) -> str:
    """+05:30 -> UTC+5:30, -03:00 -> UTC-3, +00:00 -> UTC."""
    sign, hours, minutes = offset[0], int(offset[1:3]), offset[4:6]
    if hours == 0 and minutes == "00":
        return "UTC"
    return f"UTC{sign}{hours}" + (f":{minutes}" if minutes != "00" else "")


def _print_people(run: Run) -> None:
    people = [e for e in run.entities.values() if e.type is EntityType.PERSON]
    if not people:
        return
    table = Table(title="Contributors", show_lines=False)
    table.add_column("login/name")
    table.add_column("emails")
    table.add_column("commits", justify="right")
    table.add_column("timezones (commits)")
    emails_by_person: dict[str, list[str]] = {}
    for edge in run.edges:
        if edge.rel == "email":
            emails_by_person.setdefault(edge.src, []).append(
                run.entities[edge.dst].value)
    for p in sorted(people, key=_people_order):
        name = Text(p.attrs.get("login") or (p.attrs.get("names") or [p.value])[0])
        for role in p.attrs.get("roles") or []:
            name.append(f" ({role})", style="yellow")
        if p.attrs.get("former_logins"):
            name.append(f" (formerly {', '.join(p.attrs['former_logins'])})", style="dim")
        if p.attrs.get("account_gone"):
            name.append(" (account deleted)", style="dim")
        merged = p.attrs.get("merged_identities") or []
        if merged:
            keys = ", ".join(dict.fromkeys(m["key"] for m in merged))
            name.append(f" (+{len(merged)} identit{'y' if len(merged) == 1 else 'ies'}, "
                        f"same signing key {keys})", style="dim")
        for other in p.attrs.get("same_key_as") or []:
            name.append(f"\nsame signing key as {other['label']} ({other['key']})", style="bold red")
        table.add_row(
            name,
            ", ".join(emails_by_person.get(p.id, [])) or "—",
            str(p.attrs.get("commit_count") or ""),
            ", ".join(f"{utc(tz)}({n})" for tz, n in
                      (p.attrs.get("timezones") or {}).items()) or "—",
        )
    console.print(table)


def _print_secrets(run: Run, secrets: list | None = None) -> None:
    if secrets is None:
        secrets = [e for e in run.entities.values() if e.type is EntityType.SECRET]
    if not secrets:
        return
    groups = group_findings(secrets)
    groups.sort(key=lambda g: (-len({s.attrs.get("engine") or s.attrs.get("kind") for s in g}),
                               -len(g)))
    table = Table(title=f"Secrets / matches ({len(groups)} distinct, {len(secrets)} findings)")
    table.add_column("secret", no_wrap=True, overflow="ellipsis", max_width=36)
    table.add_column("type")
    table.add_column("found by")
    table.add_column("where", max_width=40)
    table.add_column("verified")
    table.add_column("source", no_wrap=True)
    for g in groups:
        def uniq(*keys):
            vals = []
            for s in g:
                for k in keys:
                    v = s.attrs.get(k)
                    if v and str(v) not in vals:
                        vals.append(str(v))
                        break
            return vals
        shown = uniq("secret_prefix") or uniq("match")
        multi = len({s.attrs.get("repo") for s in secrets}) > 1
        files = []
        for s in g:
            f = s.attrs.get("file")
            if f:
                f = f"{s.attrs.get('repo')}:{f}" if multi and s.attrs.get("repo") else f
                if f not in files:
                    files.append(f)
        places = len({(s.attrs.get("commit"), s.attrs.get("file"), s.attrs.get("line")) for s in g})
        where = (files[0] if files else "—") + (f" +{len(files) - 1} files" if len(files) > 1 else "")
        if places > 1:
            where += f" ({places} places)"
        verified = {s.attrs.get("verified") for s in g}
        first = next((s.attrs for s in g if s.attrs.get("url")), g[0].attrs)
        table.add_row(
            ", ".join(shown) or "—",
            ", ".join(uniq("detector", "rule", "pattern")),
            ", ".join(uniq("engine", "kind")),
            where,
            "yes" if True in verified else ("no" if False in verified else "—"),
            _source_link(first),
        )
    console.print(table)
    if any(s.attrs.get("url") for s in secrets):
        console.print("[dim]Cmd/Ctrl+click a source to open it on GitHub.[/]")


def _source_link(attrs: dict) -> Text:
    url = attrs.get("url")
    if not url:
        return Text("—")
    label = f"{str(attrs.get('commit') or '')[:7]}"
    if attrs.get("line"):
        label += f":L{attrs['line']}"
    return Text(f"{label} ↗", style=Style(link=url, color="cyan"))


if __name__ == "__main__":
    app()
