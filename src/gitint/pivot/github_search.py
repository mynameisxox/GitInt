"""Every public commit an email address authored, through GitHub's commit search:
the repos it was used in, and the GitHub accounts it is tied to.

GitHub indexes the default branch of public repos, so the same commit shows up
in each copy of a repo (a project pushed again elsewhere, not forked). Repos
holding exactly the same commits are grouped: the first is shown, the others
are its copies.
"""
from __future__ import annotations

import time
from datetime import datetime

from ..github.api import GitHubAPI
from ..models import EntityType, Run, Source

PAGES = 10  # 100 commits each: all the search gives (1,000)


class SearchError(RuntimeError):
    pass


def search_email(api: GitHubAPI, email: str, pages: int = PAGES) -> dict:
    """Its latest `pages` hundred commits. Stopped by GitHub past the first
    page, what was fetched is kept (its "fetched" is below its "total")."""
    items: list[dict] = []
    total = 0
    for page in range(1, pages + 1):
        r = _get(api, email, page)
        error = None
        if r.status_code in (403, 429):
            error = "GitHub's search limit is reached: try again in a minute"
        elif r.status_code == 422:
            error = "GitHub can't search this address"
        elif r.status_code != 200:
            error = f"GitHub answered {r.status_code}"
        if error:
            if items:
                break
            raise SearchError(error)
        data = r.json()
        total = data.get("total_count") or 0
        batch = [i for i in data.get("items") or [] if isinstance(i, dict)]
        items.extend(i for i in batch if public(i))
        if len(batch) < 100 or len(items) >= total:
            break
    return summarize(items, total)


WAIT_MAX = 65  # seconds waited for the search limit to reset, once


def public(item: dict) -> bool:
    """A search result from a public repo. The token GitInt runs with (often the
    user's own, from gh) can read private repos, and GitHub's commit search
    returns their commits too: the query asks for public ones only, and this
    drops any that would still come back, so a private repo never shows."""
    return (item.get("repository") or {}).get("private") is False


def _get(api: GitHubAPI, email: str, page: int):
    """One page of the search; past the limit (30 a minute), wait for it to reset once."""
    def get():
        return api._get("/search/commits", q=f"author-email:{email} is:public", sort="author-date",
                        order="desc", per_page=100, page=page)
    r = get()
    if r.status_code in (403, 429):
        try:
            wait = int(r.headers.get("retry-after") or 0) or int(r.headers.get("x-ratelimit-reset") or 0) - time.time()
        except ValueError:
            wait = 0
        if 0 < wait <= WAIT_MAX:
            time.sleep(wait + 1)
            r = get()
    return r


def summarize(items: list[dict], total: int) -> dict:
    accounts: dict[str, dict] = {}
    repos: dict[str, dict] = {}
    for item in items:
        sha = item.get("sha") or ""
        repo = item.get("repository") or {}
        name = repo.get("full_name")
        if not name or not sha:
            continue
        date = ((item.get("commit") or {}).get("author") or {}).get("date") or ""
        author = item.get("author") or {}
        if author.get("login"):
            a = accounts.setdefault(author["login"].lower(), {
                "login": author["login"], "id": author.get("id"),
                "avatar": author.get("avatar_url"), "shas": set()})
            a["shas"].add(sha)
        r = repos.setdefault(name, {"repo": name, "fork": bool(repo.get("fork")),
                                    "owner": (repo.get("owner") or {}).get("login") or "",
                                    "shas": set(), "first": date, "last": date})
        r["shas"].add(sha)
        if date:
            r["first"] = min(r["first"] or date, date)
            r["last"] = max(r["last"] or date, date)

    logins = {a["login"].lower() for a in accounts.values()}
    # Repos shown first: owned by the account, not forks, the most commits. A
    # repo whose commits are mostly in one of them already is a copy of it.
    order = sorted(repos.values(), key=lambda r: (
        r["owner"].lower() not in logins, r["fork"], -len(r["shas"]), r["repo"].lower()))
    heads: list[dict] = []
    for r in order:
        best = max(heads, key=lambda h: len(h["shas"] & r["shas"]), default=None)
        if best is not None and len(best["shas"] & r["shas"]) * 2 >= len(r["shas"]):
            best["copies"].append(r["repo"])
            continue
        r["copies"] = []
        heads.append(r)
    rows = [{"repo": h["repo"], "commits": len(h["shas"]), "fork": h["fork"],
             "first": h["first"], "last": h["last"], "copies": h["copies"]} for h in heads]
    rows.sort(key=lambda r: (-r["commits"], -_ts(r["last"]) if r["last"] else 0, r["repo"].lower()))
    return {
        "total": total,
        "fetched": len(items),
        "commits": len({i.get("sha") for i in items if i.get("sha")}),
        "accounts": sorted(({"login": a["login"], "id": a["id"], "avatar": a["avatar"],
                             "commits": len(a["shas"])} for a in accounts.values()),
                           key=lambda a: -a["commits"]),
        "repos": rows,
    }


def record_search(run: Run, email: str, found: dict) -> None:
    """Keep a search's results on its email, and its repos and accounts as
    entities, so they can be analyzed from the web view."""
    target = run.upsert(EntityType.EMAIL, email, attrs={"github_search": found},
                        source=Source(kind="pivot", ref="github"))
    for a in found["accounts"]:
        account = run.upsert(EntityType.USERNAME, a["login"],
                             attrs={"profile": f"https://github.com/{a['login']}",
                                    "account_id": a.get("id")},
                             source=Source(kind="pivot", ref="github", detail=email))
        run.link(target, account, "github_account")
    for r in found["repos"]:
        repo = run.upsert(EntityType.REPO, r["repo"],
                          attrs={"url": f"https://github.com/{r['repo']}", "fork": r["fork"]},
                          source=Source(kind="pivot", ref="github", detail=email))
        run.link(target, repo, "committed_to")


def _ts(iso: str) -> float:
    try:
        return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0
