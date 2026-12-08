"""The repos a GitHub user starred: public, like its followers. What they
watch says what they work on, use or follow, sometimes where (an employer's
projects, a niche tool); when they starred each one dates it.
"""
from __future__ import annotations

from ..github.api import GitHubAPI
from ..models import EntityType, Run, Source


def fetch_starred(api: GitHubAPI, login: str, limit: int) -> dict:
    """The latest `limit` repos `login` starred. The token GitInt runs with can
    read private repos: only public ones are kept, as everywhere else."""
    stars, more = api.user_starred(login, limit)
    repos = []
    for s in stars:
        r = s["repo"]
        if r.get("private") is not False or not r.get("full_name"):
            continue
        repos.append({"repo": r["full_name"], "starred_at": s.get("starred_at"),
                      "url": r.get("html_url"), "description": r.get("description"),
                      "language": r.get("language"), "stars": r.get("stargazers_count"),
                      "fork": bool(r.get("fork")), "pushed_at": r.get("pushed_at")})
    return {"repos": repos, "more": more, "limit": limit}


def record_starred(run: Run, login: str, found: dict) -> None:
    """Keep the list on the account (in the order starred, with when), and each
    repo as an entity linked from it, so it can be analyzed from the web view."""
    person = run.upsert(EntityType.PERSON, login, attrs={
        "starred": {"repos": [{"repo": r["repo"], "at": r["starred_at"]} for r in found["repos"]],
                    "more": found["more"], "limit": found["limit"]}})
    for r in found["repos"]:
        repo = run.upsert(EntityType.REPO, r["repo"], attrs={
            "url": r["url"], "description": r["description"], "language": r["language"],
            "stars": r["stars"], "fork": r["fork"], "pushed_at": r["pushed_at"]},
            source=Source(kind="api", ref=f"users/{login}/starred"))
        run.link(person, repo, "starred")
