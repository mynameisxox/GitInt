from __future__ import annotations

from ..github.api import GitHubAPI
from .gists import collect_gists
from ..github.social import gather, readme_emails
from ..models import EntityType, Run, Source
from ..pivot.github_search import SearchError, record_search, search_email
from ..scan import activity
from ..scan.emails import EMAIL_RE, classify, extract

FOLLOW_LIMIT = 50
SEARCHED_EMAILS = 4  # addresses searched on GitHub, theirs before noreply ones
SEARCH_PAGES = 3  # 100 commits each


def analyze_user(run: Run, login: str, api: GitHubAPI, max_repos: int = 100,
                 on_step=None, profile: dict | None = None,
                 trufflehog: str | None = None, gitleaks: str | None = None,
                 emails: list[str] | None = None) -> Run:
    """`trufflehog` and `gitleaks`, when given, scan the account's gists for
    secrets. `emails`: addresses already tied to the account (its commits in a
    repo analyzed), searched on GitHub with its own."""
    def step(msg: str) -> None:
        if on_step:
            on_step(msg)

    profile = profile or api.user(login)
    if not profile.get("login"):
        raise LookupError(f"GitHub user not found: {login}")
    login = profile["login"]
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
    readme = api.profile_readme(login)
    person.attrs["links"] = gather(profile, api.social_accounts(login), readme)
    for address in readme_emails(readme):
        add_email(address, Source(kind="readme", ref=f"{login}/{login}"))

    step("keys…")
    gpg = api.gpg_text(login)
    if gpg:
        for info in extract(gpg):
            add_email(info.email, Source(kind="gpg_key", ref=login))
        key = run.upsert(EntityType.GPG_KEY, f"{login}-gpg",
                         attrs={"login": login, "armored": gpg[:4000]},
                         source=Source(kind="gpg_key", ref=login))
        run.link(person, key, "gpg_key")

    for line in api.ssh_keys(login):
        parts = line.split()
        key = run.upsert(EntityType.SSH_KEY, parts[1] if len(parts) > 1 else line,
                         attrs={"login": login, "type": parts[0] if parts else "", "key": line},
                         source=Source(kind="api", ref=f"{login}.keys"))
        run.link(person, key, "ssh_key")

    for org in api.user_orgs(login):
        if isinstance(org, dict) and org.get("login"):
            org_entity = run.upsert(EntityType.ORG, org["login"],
                                    attrs={"url": f"https://github.com/{org['login']}"},
                                    source=Source(kind="api", ref=f"users/{login}/orgs"))
            run.link(person, org_entity, "member_of")

    step("commit hours…")
    grid = activity.empty()
    for date in api.commit_dates(login):
        activity.add(grid, date)
    if activity.total(grid):
        person.attrs["activity"] = grid

    step("followers…")
    for kind, rel in (("followers", "followed_by"), ("following", "follows")):
        for other in api.user_follows(login, kind, limit=FOLLOW_LIMIT):
            entity = run.upsert(EntityType.USERNAME, other,
                                attrs={"profile": f"https://github.com/{other}"},
                                source=Source(kind="api", ref=f"users/{login}/{kind}"))
            run.link(person, entity, rel)

    step("repos…")
    repos = [r for r in api.user_repos(login, limit=max_repos) if isinstance(r, dict)]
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
    for i, repo in enumerate(own, 1):
        step(f"commit emails in {repo['full_name']} ({i}/{len(own)})…")
        owner, name = repo["full_name"].split("/", 1)
        for commit_name, address, sha in api.commit_identities(owner, name, login):
            if not EMAIL_RE.fullmatch(address):
                continue
            add_email(address, Source(kind="commit", ref=repo["full_name"], detail=sha))
            if commit_name:
                names = set(person.attrs.get("commit_names") or [])
                names.add(commit_name)
                person.attrs["commit_names"] = sorted(names)

    step("gists…")
    collect_gists(run, person, login, api, add_email, trufflehog, gitleaks, on_step=step)

    for address in emails or []:
        if EMAIL_RE.fullmatch(address):
            add_email(address, Source(kind="commit", ref="session"))
    search_emails(run, person, api, step)

    run.meta.setdefault("users", []).append(login)
    return run


def search_emails(run: Run, person, api: GitHubAPI, step) -> None:
    """GitHub's commit search on the account's addresses: the repos each was used
    in, beyond the account's own. Its own addresses first, then noreply ones;
    the search's limit (30 a minute) stops it early, noted in the run."""
    ids = {e.dst for e in run.edges if e.src == person.id and e.rel == "email"}
    found = [run.entities[i] for i in ids if i in run.entities]
    found = [e for e in found if not (e.attrs.get("bot") or e.attrs.get("example"))]
    found.sort(key=lambda e: (bool(e.attrs.get("noreply")), e.value))
    limit = SEARCHED_EMAILS if api.token else 1
    for i, email in enumerate(found[:limit], 1):
        step(f"repos with commits by {email.value} ({i}/{min(limit, len(found))})…")
        try:
            record_search(run, email.value, search_email(api, email.value, pages=SEARCH_PAGES))
        except SearchError as exc:
            run.meta["github_search_error"] = str(exc)
            break
