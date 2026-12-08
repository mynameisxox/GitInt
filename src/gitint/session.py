"""Everything explored during one GitInt run, shared by the terminal and the web view."""
from __future__ import annotations

import re
import shutil
import tempfile
import threading
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import TYPE_CHECKING

from . import depth as depths
from . import keys
from .models import EntityType, Run, entity_id
from .pivot.consensus import record_pivot, run_consensus_cmd
from .tools import external

if TYPE_CHECKING:
    from .config import Config

ACCOUNT_JOBS = 3  # user and organization analyses: GitHub API calls only
REPO_JOBS = 1  # a clone, then TruffleHog and Gitleaks, which use every core already
PR_REFS_LIMIT = 1000  # above, a repo's pull requests are left out (the terminal asks)
_LOGIN = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$")
_REPO = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}$")


@dataclass
class Page:
    kind: str  # repo, user, org
    name: str
    parent: str | None
    run: Run


@dataclass
class Job:
    target: str
    deep: bool = False
    state: str = "running"  # running, done, failed
    found: int = 0
    error: str = ""


@dataclass
class Analysis:
    """A user, organization or repo analysis started from the web view."""
    kind: str  # account (user or organization), repo
    target: str
    parent: str | None
    grep: str | None = None  # a repo's extra regex, as `gitint repo --grep`
    depth: str = "standard"  # fast, standard or deep, as `--depth`
    state: str = "running"  # running, done, failed
    error: str = ""


@dataclass
class Session:
    """Every page visited during one GitInt run, in order, plus the Consensus
    lookups started from the web view. Pages are added by the terminal thread and
    read by the web server's threads: readers only take snapshots."""
    pages: list[Page] = field(default_factory=list)
    started: datetime = field(default_factory=datetime.now)
    busy: str | None = None
    pivots: Run = field(default_factory=lambda: Run(target="consensus", kind="consensus"))
    jobs: dict[str, Job] = field(default_factory=dict)
    # GitHub's commit search on an email the analysis of its account left out,
    # by lowercased address. Results go in `pivots`, with Consensus's.
    searches: dict[str, Job] = field(default_factory=dict)
    # The repos a user opened as a page starred, by lowercased login. Results go
    # in `pivots` too.
    starred: dict[str, Job] = field(default_factory=dict)
    analyses: dict[str, Analysis] = field(default_factory=dict)
    config: "Config | None" = None
    # The graph view's layout (cards moved by hand, zones), kept here so a reload
    # or a save finds it again. Opaque to GitInt.
    ui: dict | None = None
    ui_rev: int = 0
    # The save this session was last written to or opened from.
    save_name: str | None = None
    saved_at: str | None = None
    saved_fingerprint: tuple | None = None
    lock: threading.Lock = field(default_factory=threading.Lock)
    _account_slots: threading.Semaphore = field(
        default_factory=lambda: threading.Semaphore(ACCOUNT_JOBS))
    _repo_slots: threading.Semaphore = field(
        default_factory=lambda: threading.Semaphore(REPO_JOBS))

    def add(self, kind: str, name: str, run: Run, parent: str | None = None) -> None:
        with self.lock:
            if not any(p.run is run for p in self.pages):
                self.pages.append(Page(kind, name, parent, run))

    def set_ui(self, ui: dict) -> None:
        with self.lock:
            if ui != self.ui:
                self.ui = ui
                self.ui_rev += 1

    def fingerprint(self) -> tuple:
        """Changes when something a save holds does: a page, what a run found, the layout."""
        with self.lock:
            runs = [p.run for p in self.pages] + [self.pivots]
            return (len(self.pages), self.ui_rev,
                    *((len(r.entities), len(r.edges), len(r.meta)) for r in runs))

    def saved(self, name: str, at: str | None, fingerprint: tuple) -> None:
        self.save_name, self.saved_at, self.saved_fingerprint = name, at, fingerprint

    @property
    def unsaved(self) -> bool:
        return self.saved_fingerprint != self.fingerprint()

    def merged(self) -> Run:
        """One graph for the whole session. Runs can grow while this reads them
        (a secret scan, a Consensus lookup), so it retries on a concurrent change."""
        for _ in range(5):
            try:
                return self._merge()
            except RuntimeError:  # dict changed size during iteration
                continue
        return self._merge()

    def _merge(self) -> Run:
        graph = Run(target="session", kind="session")
        with self.lock:
            runs = [p.run for p in list(self.pages)] + [self.pivots]
            for run in runs:
                for e in list(run.entities.values()):
                    entity = graph.upsert(e.type, e.value, attrs=dict(e.attrs))
                    for source in list(e.sources):
                        entity.add_source(source)
                for edge in list(run.edges):
                    if edge.src in graph.entities and edge.dst in graph.entities:
                        graph.link(graph.entities[edge.src], graph.entities[edge.dst], edge.rel)
            # The same signing key across pages, or listed on an account analyzed.
            keys.apply(graph, list(self.pages))
        return graph

    def contributions(self) -> list[dict]:
        """Per repo and contributor stats (they would collide in the merged graph)."""
        out = []
        for page in list(self.pages):
            if page.kind != "repo":
                continue
            for edge in list(page.run.edges):
                if edge.rel != "contributor":
                    continue
                p = page.run.entities.get(edge.dst)
                if p is None:
                    continue
                out.append({"repo": page.name, "person": p.id,
                            "commits": p.attrs.get("commit_count"),
                            "timezones": p.attrs.get("timezones") or {},
                            "activity": p.attrs.get("repo_activity"),
                            "roles": p.attrs.get("roles") or [],
                            "first_commit": p.attrs.get("first_commit"),
                            "last_commit": p.attrs.get("last_commit")})
        return out

    # ---- Consensus from the web view ----

    def pivot_targets(self) -> dict[str, str]:
        """Lowercased value -> value, for every email or username that can be looked up."""
        targets = {}
        for page in list(self.pages):
            for e in list(page.run.entities.values()):
                if e.type is EntityType.USERNAME or (
                        e.type is EntityType.EMAIL and e.attrs.get("pivotable")):
                    targets[e.value.lower()] = e.value
        return targets

    def start_consensus(self, target: str, deep: bool = False) -> Job:
        """Look `target` up in the background; raises LookupError or RuntimeError."""
        value = self.pivot_targets().get(target.strip().lower())
        if value is None:
            raise LookupError("not an email or username of this session")
        binary = external.TOOLS["consensus"].path()
        if not binary:
            raise RuntimeError("Consensus is not installed. Pick Consensus lookup in "
                               "the terminal menu once to install it.")
        key = value.lower()
        with self.lock:
            job = self.jobs.get(key)
            if job and job.state == "running":
                return job
            job = self.jobs[key] = Job(value, deep)
        threading.Thread(target=self._consensus, args=(job, binary), daemon=True).start()
        return job

    def _consensus(self, job: Job, binary: str) -> None:
        out_dir = Path(tempfile.mkdtemp(prefix="gitint-web-"))
        try:
            # Waits for any other Consensus run, terminal ones included.
            requests = self.config.consensus_requests if self.config else 20
            result = run_consensus_cmd(job.target, binary, out_dir, requests=requests,
                                       deep=job.deep)
            with self.lock:
                record_pivot(self.pivots, result)
                job.found = len(result.accounts)
                job.state = "done" if result.ok else "failed"
                job.error = "" if result.ok else (result.error_tail.splitlines() or
                                                  ["Consensus failed"])[-1]
        except Exception as exc:  # the thread must always end the job
            job.state, job.error = "failed", str(exc)
        finally:
            shutil.rmtree(out_dir, ignore_errors=True)

    # ---- GitHub's commit search on an email, from the web view ----

    def search_targets(self) -> dict[str, str]:
        """Lowercased address -> address, for the emails of the accounts opened as
        pages (where the search's results are shown), bot and example ones aside."""
        targets = {}
        for page in list(self.pages):
            if page.kind not in ("user", "org"):
                continue
            run, owner = page.run, page_entity_id(page)
            for edge in list(run.edges):
                e = run.entities.get(edge.dst)
                if (edge.src == owner and edge.rel == "email" and e is not None
                        and not (e.attrs.get("bot") or e.attrs.get("example"))):
                    targets[e.value.lower()] = e.value
        return targets

    def start_github_search(self, target: str, depth: str | None = None) -> Job:
        """Search GitHub for the commits `target` authored, in the background, as
        deep as `depth` says; raises LookupError or RuntimeError."""
        if self.config is None:
            raise RuntimeError("GitHub searches are not available in this run")
        value = self.search_targets().get(target.strip().lower())
        if value is None:
            raise LookupError("not an email of an account opened in this session")
        depth = depth or self.config.depth
        if depth not in depths.DEPTHS:
            raise LookupError("depth: fast, standard or deep")
        key = value.lower()
        with self.lock:
            job = self.searches.get(key)
            if job and job.state == "running":
                return job
            job = self.searches[key] = Job(value, deep=depth == "deep")
        threading.Thread(target=self._github_search, args=(job, depth), daemon=True).start()
        return job

    def _github_search(self, job: Job, depth: str) -> None:
        from .github import GitHubAPI
        from .pivot.github_search import record_search, search_email

        try:
            # Searches wait for GitHub's limit (30 a minute) in the API client.
            with GitHubAPI(self.config.github_token) as api:
                pages = depths.for_api(depths.get(depth), api).search_pages
                found = search_email(api, job.target, pages=pages)
            with self.lock:
                record_search(self.pivots, job.target, found)
                job.found = len(found["repos"])
                job.state = "done"
        except Exception as exc:  # the thread must always end the job
            job.state, job.error = "failed", str(exc) or exc.__class__.__name__

    # ---- the repos a user starred, from the web view ----

    def start_starred(self, target: str, depth: str | None = None) -> Job:
        """List the repos `target` (a user opened as a page) starred, in the
        background, as many as `depth` says; raises LookupError or RuntimeError."""
        if self.config is None:
            raise RuntimeError("starred repositories are not available in this run")
        users = {p.name.lower(): p.name for p in list(self.pages) if p.kind == "user"}
        login = users.get(target.strip().lower())
        if login is None:
            raise LookupError("not a user opened in this session")
        depth = depth or self.config.depth
        if depth not in depths.DEPTHS:
            raise LookupError("depth: fast, standard or deep")
        key = login.lower()
        with self.lock:
            job = self.starred.get(key)
            if job and job.state == "running":
                return job
            job = self.starred[key] = Job(login, deep=depth == "deep")
        threading.Thread(target=self._starred, args=(job, depth), daemon=True).start()
        return job

    def _starred(self, job: Job, depth: str) -> None:
        from .github import GitHubAPI
        from .pivot.starred import fetch_starred, record_starred

        try:
            with GitHubAPI(self.config.github_token) as api:
                limit = depths.for_api(depths.get(depth), api).starred_listed
                found = fetch_starred(api, job.target, limit)
            with self.lock:
                record_starred(self.pivots, job.target, found)
                job.found = len(found["repos"])
                job.state = "done"
        except Exception as exc:  # the thread must always end the job
            job.state, job.error = "failed", str(exc) or exc.__class__.__name__

    # ---- analyses from the web view ----

    def analysis_targets(self) -> tuple[dict[str, str], dict[str, str]]:
        """Accounts and repos seen in the session (lowercased -> as written): the
        only ones the web view may have analyzed."""
        accounts, repos = {}, {}
        for run in [p.run for p in list(self.pages)] + [self.pivots]:
            for e in list(run.entities.values()):
                login = e.attrs.get("login") if e.type is EntityType.PERSON else (
                    e.value if e.type in (EntityType.ORG, EntityType.USERNAME) else None)
                if login and _LOGIN.match(login):
                    accounts[login.lower()] = login
                elif e.type is EntityType.REPO and _REPO.match(e.value):
                    repos[e.value.lower()] = e.value
        return accounts, repos

    def start_analysis(self, kind: str, target: str, parent: str | None,
                       grep: str | None = None, depth: str | None = None) -> Analysis:
        """Analyze an account or a repo of the session in the background, as the
        terminal would, without its questions; raises LookupError or RuntimeError."""
        if self.config is None:
            raise RuntimeError("analyses are not available in this run")
        accounts, repos = self.analysis_targets()
        known = {"account": accounts, "repo": repos}.get(kind)
        if known is None:
            raise LookupError("unknown kind of analysis")
        value = known.get(target.strip().lower())
        if value is None:
            raise LookupError(f"not a{'n account' if kind == 'account' else ' repo'} of this session")
        depth = depth or self.config.depth
        if depth not in depths.DEPTHS:
            raise LookupError("depth: fast, standard or deep")
        if grep:
            problem = grep_problem(grep)
            if problem:
                raise LookupError(f"invalid grep regex: {problem}")
        pages = {p.name.lower(): p.name for p in list(self.pages)}
        parent = pages.get((parent or "").lower())
        key = f"{kind}:{value.lower()}"
        with self.lock:
            job = self.analyses.get(key)
            if job and job.state == "running":
                return job
            job = self.analyses[key] = Analysis(kind, value, parent,
                                                grep if kind == "repo" and grep else None,
                                                depth=depth)
        threading.Thread(target=self._analyze, args=(job,), daemon=True).start()
        return job

    def _analyze(self, job: Analysis) -> None:
        try:
            # Past the limit, a job waits for a slot; its card says "Analyzing…" meanwhile.
            if job.kind == "account":
                with self._account_slots:
                    self._analyze_account(job)
            else:
                with self._repo_slots:
                    self._analyze_repo(job)
            job.state = "done"
        except Exception as exc:  # the thread must always end the job
            job.state, job.error = "failed", str(exc) or exc.__class__.__name__

    def _analyze_account(self, job: Analysis) -> None:
        from .collect.org import analyze_org
        from .collect.user import analyze_user
        from .github import GitHubAPI

        with GitHubAPI(self.config.github_token) as api:
            profile = api.user(job.target)
            if profile.get("type") == "Organization":
                run = Run(target=job.target, kind="org")
                name = analyze_org(run, job.target, api, depth=depths.get(job.depth))
                self.add("org", name, run, job.parent)
            else:
                run = Run(target=job.target, kind="user")
                analyze_user(run, job.target, api, profile=profile,
                             depth=depths.get(job.depth),
                             trufflehog=external.TOOLS["trufflehog"].path(),
                             gitleaks=external.TOOLS["gitleaks"].path(),
                             emails=self.emails_of(job.target))
                self.add("user", run.meta["users"][-1], run, job.parent)

    def emails_of(self, login: str) -> list[str]:
        """The addresses the session already ties to an account: its commits in
        the repos analyzed, its noreply address."""
        low = login.lower()
        found: set[str] = set()
        for page in list(self.pages):
            run = page.run
            ids = {e.id for e in list(run.entities.values())
                   if e.type is EntityType.PERSON and (e.attrs.get("login") or "").lower() == low}
            for edge in list(run.edges):
                if edge.src in ids and edge.rel == "email" and edge.dst in run.entities:
                    found.add(run.entities[edge.dst].value)
        return sorted(found)

    def _analyze_repo(self, job: Analysis) -> None:
        """As `gitint repo`: a light clone (no secret scan) for a repo over the size
        limit, pull requests left out when there are too many, and the secret scan
        only with the tools already installed."""
        from .collect.repo import analyze_repo
        from .github import GitHubAPI, clone_repo, count_pr_refs, parse_repo_url, remove_clone
        from .scan.secrets import scan_secrets

        cfg = self.config
        with GitHubAPI(cfg.github_token) as api:
            ref = parse_repo_url(job.target)
            meta = api.repo(ref)
            if meta.get("message") == "Not Found":
                raise LookupError(f"repository not found: {ref.full}")
            light = (meta.get("size") or 0) / 1024 > cfg.large_repo_mb
            run = Run(target=ref.full, kind="repo")
            prs = count_pr_refs(ref)
            clone = clone_repo(ref, cfg.cache_dir, light=light,
                               include_pr_refs=prs <= PR_REFS_LIMIT)
            if prs > PR_REFS_LIMIT:
                run.limit(f"{prs:,} pull requests left out (over {PR_REFS_LIMIT:,}: "
                          f"gitint repo asks)")
            try:
                analyze_repo(run, ref, clone, api, grep_patterns=[job.grep] if job.grep else None,
                             repo_meta=meta, depth=depths.get(job.depth))
                th, gl = external.TOOLS["trufflehog"].path(), external.TOOLS["gitleaks"].path()
                if light:
                    run.meta["secrets_skipped"] = "light clone"
                elif not (th or gl):
                    run.meta["secrets_skipped"] = "TruffleHog and Gitleaks unavailable"
                else:
                    scan_secrets(run, clone.path, ref.full, th, gl)
                    run.meta["secrets_scanned"] = True
            finally:
                remove_clone(clone.path)
            self.add("repo", ref.full, run, job.parent)


def grep_problem(pattern: str) -> str | None:
    """Why `pattern` can't be used as a grep regex, or None. Python's `re`, as the
    grep itself."""
    if len(pattern) > 500:
        return "too long"
    try:
        re.compile(pattern)
    except re.error as exc:
        return str(exc)
    return None


def page_entity_id(page: Page) -> str:
    etype = {"repo": EntityType.REPO, "user": EntityType.PERSON, "org": EntityType.ORG}
    return entity_id(etype[page.kind], page.name)


SESSION = Session()
