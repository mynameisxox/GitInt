"""How far an analysis digs: fast, standard or deep. Each caps the lists GitInt
reads and the lookups it makes, so the choice is between time (and API quota)
and how much is found. What a cap leaves out is noted on the page."""
from __future__ import annotations

from dataclasses import dataclass, replace


@dataclass(frozen=True)
class Depth:
    name: str
    # user and org
    max_repos: int  # their repos listed
    commits_per_repo: int  # their latest commits read in each of their repos, for emails
    gists_listed: int
    gists_cloned: int  # cloned for emails and secrets, the latest updated first
    searched_emails: int  # addresses run through GitHub's commit search
    search_pages: int  # 100 commits each, 10 at most (the search gives 1,000)
    activity_pages: int  # latest commits for the commit-hours heatmap, 100 each
    shown_follows: int  # followers and following put in the graph (the terminal pages through all)
    shown_members: int  # an organization's public members put in the graph
    # repo
    login_lookups: int  # contributors' addresses GitHub is asked the account of
    rename_lookups: int  # accounts looked up by id, to follow renames
    profile_lookups: int  # contributors whose profile keys are compared with their signatures
    # asked from the web view
    starred_listed: int  # repos a user starred, the latest first


FAST = Depth("fast", max_repos=30, commits_per_repo=100, gists_listed=100, gists_cloned=10,
             searched_emails=2, search_pages=3, activity_pages=1, shown_follows=50,
             shown_members=50, login_lookups=300, rename_lookups=30, profile_lookups=10,
             starred_listed=100)
STANDARD = Depth("standard", max_repos=100, commits_per_repo=300, gists_listed=300,
                 gists_cloned=50, searched_emails=4, search_pages=5, activity_pages=3,
                 shown_follows=50, shown_members=50, login_lookups=3000, rename_lookups=300,
                 profile_lookups=30, starred_listed=300)
DEEP = Depth("deep", max_repos=300, commits_per_repo=1000, gists_listed=1000, gists_cloned=300,
             searched_emails=10, search_pages=10, activity_pages=10, shown_follows=100,
             shown_members=100, login_lookups=30000, rename_lookups=1000, profile_lookups=100,
             starred_listed=1000)

DEPTHS = {d.name: d for d in (FAST, STANDARD, DEEP)}
DEFAULT = STANDARD.name


def get(name: str | None) -> Depth:
    """The depth called `name`; the default one if None. Raises KeyError."""
    return DEPTHS[name or DEFAULT]


def for_api(depth: Depth, api) -> Depth:
    """Without a token GitHub allows 60 requests an hour, 10 searches a minute:
    the lookups stay few, whatever the depth."""
    if api.token:
        return depth
    return replace(depth, searched_emails=min(depth.searched_emails, 1),
                   search_pages=min(depth.search_pages, 3),
                   login_lookups=min(depth.login_lookups, 10),
                   rename_lookups=min(depth.rename_lookups, 10),
                   profile_lookups=min(depth.profile_lookups, 10),
                   starred_listed=min(depth.starred_listed, 100))
