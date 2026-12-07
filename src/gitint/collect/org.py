from __future__ import annotations

from ..github.api import GitHubAPI
from ..github.social import gather, readme_emails
from .. import depth as depths
from ..depth import Depth
from ..models import EntityType, Run, Source
from ..parallel import Background, workers_for
from ..scan.emails import classify

def analyze_org(run: Run, login: str, api: GitHubAPI, max_repos: int | None = None,
                on_step=None, depth: Depth | None = None) -> str:
    """`depth` sets the caps (standard by default); `max_repos` overrides its own."""
    depth = depth or depths.STANDARD
    max_repos = max_repos or depth.max_repos
    def step(msg: str) -> None:
        if on_step:
            on_step(msg)

    profile = api.org(login)
    if not profile.get("login"):
        raise LookupError(f"GitHub organization not found: {login}")
    login = profile["login"]
    with Background(workers_for(api)) as bg:
        # Independent calls, side by side; their answers used in the order below.
        later = {
            "readme": bg.submit(api.profile_readme, login, org=True),
            "social": bg.submit(api.social_accounts, login),
            "members": bg.submit(api.org_members_page, login, 1),
            "repos": bg.submit(api.org_repos, login, limit=max_repos),
        }
        run.meta["depth"] = depth.name
        return _analyze_org(run, login, profile, later, step, depth, max_repos)


def _analyze_org(run: Run, login: str, profile: dict, later: dict, step, depth: Depth,
                 max_repos: int) -> str:
    org = run.upsert(
        EntityType.ORG, login,
        attrs={
            "login": login,
            "name": profile.get("name"),
            "description": profile.get("description"),
            "blog": profile.get("blog"),
            "location": profile.get("location"),
            "public_email": profile.get("email"),
            "twitter": profile.get("twitter_username"),
            "created_at": profile.get("created_at"),
            "followers": profile.get("followers"),
            "public_repos": profile.get("public_repos"),
            "verified": profile.get("is_verified"),
            "avatar_url": profile.get("avatar_url"),
            "url": profile.get("html_url") or f"https://github.com/{login}",
        },
        source=Source(kind="api", ref=f"orgs/{login}"),
    )
    handle = run.upsert(EntityType.USERNAME, login, attrs={"profile": org.attrs["url"]},
                        source=Source(kind="api", ref=f"orgs/{login}"))
    run.link(org, handle, "username")
    def add_email(address: str, source: Source) -> None:
        info = classify(address)
        email = run.upsert(EntityType.EMAIL, info.email,
                           attrs={"noreply": info.is_noreply, "bot": info.is_bot,
                                  "example": info.is_example, "pivotable": info.usable},
                           source=source)
        run.link(org, email, "email")

    if profile.get("email"):
        add_email(profile["email"], Source(kind="profile", ref=login))

    step("links…")
    readme = later["readme"]()
    org.attrs["links"] = gather(profile, later["social"](), readme)
    for address in readme_emails(readme):
        add_email(address, Source(kind="readme", ref=f"{login}/.github"))

    step("members…")
    members = later["members"]()
    org.attrs["members_first_page"] = len(members)
    for m in members[:depth.shown_members]:
        member = run.upsert(EntityType.USERNAME, m["login"],
                            attrs={"profile": f"https://github.com/{m['login']}",
                                   "account_id": m.get("id")},
                            source=Source(kind="api", ref=f"orgs/{login}/public_members"))
        run.link(org, member, "member")

    step("repos…")
    repos = later["repos"]()
    if (profile.get("public_repos") or 0) > len(repos) == max_repos:
        run.limit(f"repos: the {max_repos:,} latest pushed of {profile['public_repos']:,}")
    for repo in repos:
        if not isinstance(repo, dict):
            continue
        repo_entity = run.upsert(
            EntityType.REPO, repo["full_name"],
            attrs={"url": repo.get("html_url"), "language": repo.get("language"),
                   "description": repo.get("description"),
                   "stars": repo.get("stargazers_count"), "fork": repo.get("fork"),
                   "size_kb": repo.get("size"), "pushed_at": repo.get("pushed_at")},
            source=Source(kind="api", ref=f"orgs/{login}/repos"))
        run.link(org, repo_entity, "owns")
    return login
