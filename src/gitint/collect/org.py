from __future__ import annotations

from ..github.api import GitHubAPI
from ..models import EntityType, Run, Source
from ..scan.emails import classify

MEMBERS_SHOWN = 50


def analyze_org(run: Run, login: str, api: GitHubAPI, max_repos: int = 100,
                on_step=None) -> str:
    def step(msg: str) -> None:
        if on_step:
            on_step(msg)

    profile = api.org(login)
    if not profile.get("login"):
        raise LookupError(f"GitHub organization not found: {login}")
    login = profile["login"]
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
    if profile.get("email"):
        info = classify(profile["email"])
        email = run.upsert(EntityType.EMAIL, info.email,
                           attrs={"noreply": info.is_noreply, "bot": info.is_bot,
                                  "example": info.is_example, "pivotable": info.usable},
                           source=Source(kind="profile", ref=login))
        run.link(org, email, "email")

    step("members…")
    members = api.org_members_page(login, 1)
    org.attrs["members_first_page"] = len(members)
    for m in members[:MEMBERS_SHOWN]:
        member = run.upsert(EntityType.USERNAME, m["login"],
                            attrs={"profile": f"https://github.com/{m['login']}",
                                   "account_id": m.get("id")},
                            source=Source(kind="api", ref=f"orgs/{login}/public_members"))
        run.link(org, member, "member")

    step("repos…")
    for repo in api.org_repos(login, limit=max_repos):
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
