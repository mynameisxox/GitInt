from __future__ import annotations

from .. import depth as depths
from ..depth import Depth
from ..github.api import GitHubAPI
from .gists import collect_gists
from ..github.social import gather, readme_emails
from ..models import EntityType, Run, Source
from ..parallel import Background, ordered, workers_for
from ..pivot.github_search import SearchError, record_search, search_email
from ..scan import activity
from ..scan.emails import EMAIL_RE, classify, extract

def analyze_user(run: Run, login: str, api: GitHubAPI, max_repos: int | None = None,
                 on_step=None, profile: dict | None = None,
                 trufflehog: str | None = None, gitleaks: str | None = None,
                 emails: list[str] | None = None, depth: Depth | None = None) -> Run:
    """`trufflehog` and `gitleaks`, when given, scan the account's gists for
    secrets. `emails`: addresses already tied to the account (its commits in a
    repo analyzed), searched on GitHub with its own. `depth` sets the caps
    (standard by default); `max_repos` overrides its own."""
    depth = depths.for_api(depth or depths.STANDARD, api)
    max_repos = max_repos or depth.max_repos
    def step(msg: str) -> None:
        if on_step:
            on_step(msg)

    profile = profile or api.user(login)
    if not profile.get("login"):
        raise LookupError(f"GitHub user not found: {login}")
    login = profile["login"]
    with Background(workers_for(api)) as bg:
        # The calls below don't depend on each other: started now, side by side,
        # their answers used in the order they were made in one after another.
        later = {
            "readme": bg.submit(api.profile_readme, login),
            "social": bg.submit(api.social_accounts, login),
            "gpg": bg.submit(api.gpg_text, login),
            "ssh": bg.submit(api.ssh_keys, login),
            "signing": bg.submit(api.signing_keys, login),
            "orgs": bg.submit(api.user_orgs, login),
            "dates": bg.submit(api.commit_dates, login, pages=depth.activity_pages),
            "followers": bg.submit(api.user_follows, login, "followers",
                                   limit=depth.shown_follows),
            "following": bg.submit(api.user_follows, login, "following",
                                   limit=depth.shown_follows),
            "repos": bg.submit(api.user_repos, login, limit=max_repos),
            "gists": bg.submit(api.user_gists, login, limit=depth.gists_listed),
        }
        _analyze_user(run, login, api, profile, later, step, trufflehog, gitleaks, emails,
                      depth, max_repos)
    run.meta["depth"] = depth.name
    return run


def _analyze_user(run: Run, login: str, api: GitHubAPI, profile: dict, later: dict,
                  step, trufflehog: str | None, gitleaks: str | None,
                  emails: list[str] | None, depth: Depth, max_repos: int) -> None:
    person = run.upsert(
        EntityType.PERSON, login,
        attrs={
            "login": login,
            "account_id": profile.get("id"),
            "name": profile.get("name"),
            "company": profile.get("company"),
            "blog": profile.get("blog"),
            "location": profile.get("location"),
            "bio": profile.get("bio"),
            "public_email": profile.get("email"),
            "twitter": profile.get("twitter_username"),
            "created_at": profile.get("created_at"),
            "followers": profile.get("followers"),
            "following": profile.get("following"),
            "public_repos": profile.get("public_repos"),
            "avatar_url": profile.get("avatar_url"),
            "url": profile.get("html_url"),
        },
        source=Source(kind="api", ref=f"users/{login}"),
    )
    username = run.upsert(EntityType.USERNAME, login,
                          attrs={"profile": profile.get("html_url")},
                          source=Source(kind="api", ref=f"users/{login}"))
    run.link(person, username, "username")

    def add_email(address: str, source: Source) -> None:
        info = classify(address)
        # Its own noreply address under another login: a name it had before.
        if (info.noreply_login and info.noreply_login.lower() != login.lower()
                and info.noreply_id and info.noreply_id == profile.get("id")):
            person.attrs["former_logins"] = sorted(
                {*(person.attrs.get("former_logins") or []), info.noreply_login})
            run.link(person, run.upsert(EntityType.USERNAME, info.noreply_login, source=source),
                     "former_login")
        email = run.upsert(EntityType.EMAIL, info.email,
                           attrs={"noreply": info.is_noreply, "bot": info.is_bot,
                                  "example": info.is_example, "pivotable": info.usable},
                           source=source)
        run.link(person, email, "email")

    if profile.get("email"):
        add_email(profile["email"], Source(kind="profile", ref=login))

    step("links…")
    readme = later["readme"]()
    person.attrs["links"] = gather(profile, later["social"](), readme)
    for address in readme_emails(readme):
        add_email(address, Source(kind="readme", ref=f"{login}/{login}"))

    step("keys…")
    gpg = later["gpg"]()
    if gpg:
        for info in extract(gpg):
            add_email(info.email, Source(kind="gpg_key", ref=login))
        key = run.upsert(EntityType.GPG_KEY, f"{login}-gpg",
                         attrs={"login": login, "armored": gpg[:4000]},
                         source=Source(kind="gpg_key", ref=login))
        run.link(person, key, "gpg_key")

    # The keys its profile lists, compared with the signatures of the repos in
    # the session (keys.py): signing keys, and authentication ones, often the same.
    signing_gpg, signing_ssh = later["signing"]()
    ssh_lines = later["ssh"]()
    person.attrs["profile_keys"] = {
        "gpg": sorted(signing_gpg), "ssh": [k[1] for k in signing_ssh if len(k) > 1],
        "ssh_auth": [line.split()[1] for line in ssh_lines if len(line.split()) > 1]}
    for line in ssh_lines:
        parts = line.split()
        key = run.upsert(EntityType.SSH_KEY, parts[1] if len(parts) > 1 else line,
                         attrs={"login": login, "type": parts[0] if parts else "", "key": line},
                         source=Source(kind="api", ref=f"{login}.keys"))
        run.link(person, key, "ssh_key")

    for org in later["orgs"]():
        if isinstance(org, dict) and org.get("login"):
            org_entity = run.upsert(EntityType.ORG, org["login"],
                                    attrs={"url": f"https://github.com/{org['login']}"},
                                    source=Source(kind="api", ref=f"users/{login}/orgs"))
            run.link(person, org_entity, "member_of")

    step("commit hours…")
    grid = activity.empty()
    for date in later["dates"]():
        activity.add(grid, date)
    if activity.total(grid):
        person.attrs["activity"] = grid

    step("followers…")
    for kind, rel in (("followers", "followed_by"), ("following", "follows")):
        for other in later[kind]():
            entity = run.upsert(EntityType.USERNAME, other,
                                attrs={"profile": f"https://github.com/{other}"},
                                source=Source(kind="api", ref=f"users/{login}/{kind}"))
            run.link(person, entity, rel)

    step("repos…")
    repos = [r for r in later["repos"]() if isinstance(r, dict)]
    if (profile.get("public_repos") or 0) > len(repos) == max_repos:
        run.limit(f"repos: the {max_repos:,} latest pushed of {profile['public_repos']:,}")
    for repo in repos:
        repo_entity = run.upsert(
            EntityType.REPO, repo["full_name"],
            attrs={"url": repo.get("html_url"), "language": repo.get("language"),
                   "description": repo.get("description"),
                   "stars": repo.get("stargazers_count"), "fork": repo.get("fork"),
                   "size_kb": repo.get("size"),
                   "pushed_at": repo.get("pushed_at")},
            source=Source(kind="api", ref=f"users/{login}/repos"))
        run.link(person, repo_entity, "owns")

    own = [r for r in repos if not r.get("fork")]

    more = skipped = 0

    def identities(repo: dict) -> list:
        nonlocal more, skipped
        if not api.spare():
            skipped += 1
            return []
        owner, name = repo["full_name"].split("/", 1)
        found, truncated = api.commit_identities(owner, name, login,
                                                 limit=depth.commits_per_repo)
        more += truncated
        return found

    with ordered(identities, own, workers_for(api)) as found:
        for i, (repo, idents) in enumerate(zip(own, found), 1):
            step(f"commit emails in {repo['full_name']} ({i}/{len(own)})…")
            for commit_name, address, sha in idents:
                if not EMAIL_RE.fullmatch(address):
                    continue
                add_email(address, Source(kind="commit", ref=repo["full_name"], detail=sha))
                if commit_name:
                    names = set(person.attrs.get("commit_names") or [])
                    names.add(commit_name)
                    person.attrs["commit_names"] = sorted(names)

    if more:
        run.limit(f"commit emails: their latest {depth.commits_per_repo:,} commits in each "
                  f"repo, {more} of which have more")
    if skipped:
        run.limit(f"commit emails: {skipped} repos skipped to keep API quota in reserve")

    step("gists…")
    gists = later["gists"]()
    if (profile.get("public_gists") or 0) > len(gists) == depth.gists_listed:
        run.limit(f"gists: the {depth.gists_listed:,} latest updated listed, "
                  f"of {profile['public_gists']:,}")
    collect_gists(run, person, login, api, add_email, trufflehog, gitleaks, on_step=step,
                  gists=gists, cloned=depth.gists_cloned)

    for address in emails or []:
        if EMAIL_RE.fullmatch(address):
            add_email(address, Source(kind="commit", ref="session"))
    search_emails(run, person, api, step, depth.searched_emails, depth.search_pages)

    run.meta.setdefault("users", []).append(login)


def unsearched_emails(run: Run, person) -> list:
    """The account's addresses GitHub's commit search wasn't run on yet: its own
    before noreply ones, the most seen (commits, gists, profile…) first."""
    ids = {e.dst for e in run.edges if e.src == person.id and e.rel == "email"}
    found = [run.entities[i] for i in ids if i in run.entities]
    found = [e for e in found if not (e.attrs.get("bot") or e.attrs.get("example")
                                      or "github_search" in e.attrs)]
    found.sort(key=lambda e: (bool(e.attrs.get("noreply")), -len(e.sources), e.value))
    return found


def search_emails(run: Run, person, api: GitHubAPI, step, limit: int, pages: int) -> None:
    """GitHub's commit search on the account's addresses: the repos each was used
    in, beyond the account's own. Past the search's limit (30 a minute) a search
    waits for it; one GitHub still refuses is noted in the run and left for the
    menu's "search more" (its partial results kept if it got past a page)."""
    found = unsearched_emails(run, person)
    searched = found[:limit]
    run.meta.pop("github_search_error", None)

    def search(email):
        try:
            return search_email(api, email.value, pages=pages)
        except SearchError as exc:
            return exc

    # Searched side by side (GitHub's search limit is waited for), recorded in order.
    with ordered(search, searched, workers_for(api)) as results:
        for i, (email, found) in enumerate(zip(searched, results), 1):
            step(f"repos with commits by {email.value} ({i}/{len(searched)})…")
            if isinstance(found, SearchError):
                run.meta["github_search_error"] = str(found)
            else:
                record_search(run, email.value, found)
    left = len(unsearched_emails(run, person))
    run.meta["emails_not_searched"] = left
