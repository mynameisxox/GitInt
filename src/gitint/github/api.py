from __future__ import annotations

import re
import threading
import time
from dataclasses import dataclass

import httpx

API_ROOT = "https://api.github.com"
_GITHUB_RE = re.compile(r"^(?:https?://)?(?:www\.)?github\.com/(.*)$", re.I)
_LOGIN_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$")
_RESERVED = {"orgs", "users", "settings", "marketplace", "explore", "topics",
             "sponsors", "features", "about", "login", "search", "notifications"}


@dataclass
class RepoRef:
    owner: str
    name: str

    @property
    def full(self) -> str:
        return f"{self.owner}/{self.name}"

    @property
    def clone_url(self) -> str:
        return f"https://github.com/{self.owner}/{self.name}.git"


def _github_path(value: str) -> list[str] | None:
    value = re.sub(r"^git@github\.com:", "github.com/", value.strip(), flags=re.I)
    m = _GITHUB_RE.match(value)
    if not m:
        return None
    path = re.split(r"[?#]", m.group(1), maxsplit=1)[0]
    return [p for p in path.split("/") if p]


def parse_repo_url(url: str) -> RepoRef:
    parts = _github_path(url)
    if parts is None:
        parts = [p for p in url.strip().split("/") if p]
    if len(parts) == 1 and _LOGIN_RE.match(parts[0]):
        raise ValueError(f"'{url}' looks like a profile, use `gitint user` instead.")
    if (len(parts) < 2 or parts[0].lower() in _RESERVED
            or not _LOGIN_RE.match(parts[0])):
        raise ValueError(f"Not a GitHub repo: {url}")
    return RepoRef(owner=parts[0], name=parts[1].removesuffix(".git"))


def parse_user(value: str) -> str:
    parts = _github_path(value)
    if parts is None:
        login = value.strip().lstrip("@")
    else:
        if len(parts) > 1 and parts[0].lower() in ("orgs", "users"):
            parts = parts[1:]
        if not parts or parts[0].lower() in _RESERVED:
            raise ValueError(f"Not a GitHub profile: {value}")
        login = parts[0]
    if not _LOGIN_RE.match(login):
        raise ValueError(f"Not a valid GitHub login: {value}")
    return login


def _gql_str(value: str) -> str:
    import json
    return json.dumps(value)


class _Limits:
    """GitHub's rate limits, shared by every client of the process (the web
    view's analyses run side by side, with the same token).

    - Pace: GitHub's secondary limit allows 900 REST requests a minute; requests
      go out at most 800 a minute, in bursts of up to 300.
    - Search: 30 a minute (10 without a token). Past it, the next search waits
      for the window to reset instead of failing.
    - Quota: the hourly core quota GitHub reports. Optional lookups stop while
      less than a tenth of it is left (see `GitHubAPI.spare`).
    """
    RATE = 800 / 60
    BURST = 300

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.tokens, self.at = float(self.BURST), time.monotonic()
        self.search_left: int | None = None
        self.search_reset = 0.0
        self.core_left: int | None = None
        self.core_limit: int | None = None

    def wait(self, search: bool) -> None:
        with self.lock:
            now = time.monotonic()
            self.tokens = min(self.BURST, self.tokens + (now - self.at) * self.RATE)
            self.at = now
            self.tokens -= 1
            delay = max(0.0, -self.tokens / self.RATE)
            if search and self.search_left is not None:
                if self.search_left <= 0 and time.time() < self.search_reset:
                    delay = max(delay, self.search_reset + 1 - time.time())
                self.search_left -= 1
        if delay > 0:
            time.sleep(delay)

    def note(self, r: httpx.Response) -> None:
        h = r.headers
        try:
            resource = h.get("x-ratelimit-resource")
            left, reset = int(h["x-ratelimit-remaining"]), float(h["x-ratelimit-reset"])
        except (KeyError, ValueError):
            return
        with self.lock:
            if resource == "search":
                # Answers to requests sent earlier in the same window can come
                # back after later ones: the lowest count is the right one.
                same = reset == self.search_reset and self.search_left is not None
                self.search_left = min(self.search_left, left) if same else left
                self.search_reset = reset
            elif resource == "core":
                self.core_left = left
                self.core_limit = int(h.get("x-ratelimit-limit") or 0) or self.core_limit


LIMITS = _Limits()


class GitHubAPI:
    def __init__(self, token: str | None = None):
        headers = {"Accept": "application/vnd.github+json",
                   "User-Agent": "gitint"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        self.token = token
        self._client = httpx.Client(headers=headers, timeout=30.0,
                                    follow_redirects=True)

    def close(self) -> None:
        self._client.close()

    def __enter__(self) -> "GitHubAPI":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    def _get(self, path: str, headers: dict | None = None, **params) -> httpx.Response:
        url = path if path.startswith("http") else f"{API_ROOT}{path}"
        LIMITS.wait(search="/search/" in url)
        r = self._client.get(url, params=params or None, headers=headers)
        LIMITS.note(r)
        return r

    def spare(self) -> bool:
        """Whether optional lookups may go on: more than a tenth of the hourly
        quota left (or not known yet), so the rest of the session still works."""
        left, limit = LIMITS.core_left, LIMITS.core_limit
        return left is None or not limit or left > limit // 10

    def repo(self, ref: RepoRef) -> dict:
        return self._get(f"/repos/{ref.owner}/{ref.name}").json()

    def user(self, login: str) -> dict:
        return self._get(f"/users/{login}").json()

    def user_orgs(self, login: str) -> list[dict]:
        return self._get(f"/users/{login}/orgs", per_page=100).json()

    def user_follows(self, login: str, kind: str, limit: int = 100) -> list[str]:
        """Logins of `kind` ("followers" or "following"), first page only."""
        batch = self._get(f"/users/{login}/{kind}", per_page=min(limit, 100)).json()
        return [u["login"] for u in batch if isinstance(u, dict) and u.get("login")] \
            if isinstance(batch, list) else []

    def user_follows_page(self, login: str, kind: str, page: int) -> list[dict]:
        """One page (100) of followers or followed accounts."""
        batch = self._get(f"/users/{login}/{kind}", per_page=100, page=page).json()
        if not isinstance(batch, list):
            return []
        return [{"login": u.get("login"), "id": u.get("id"), "type": u.get("type")}
                for u in batch if isinstance(u, dict)]

    def login_of(self, account_id: int) -> str | None:
        """The current login of an account, by its numeric id: "" if the account
        is gone, None if GitHub didn't answer (rate limit…)."""
        r = self._get(f"/user/{account_id}")
        if r.status_code == 404:
            return ""
        if r.status_code != 200:
            return None
        return (r.json() or {}).get("login") or None

    def signing_keys(self, login: str) -> tuple[set[str], list[list[str]]]:
        """The keys an account signs commits with, as listed on its profile: GPG
        key ids (subkeys included), and SSH signing keys as [type, base64]."""
        gpg: set[str] = set()
        data = self._get(f"/users/{login}/gpg_keys").json()
        for key in data if isinstance(data, list) else []:
            for k in [key, *(key.get("subkeys") or [])]:
                if isinstance(k, dict) and k.get("key_id"):
                    gpg.add(str(k["key_id"]).upper())
        ssh: list[list[str]] = []
        data = self._get(f"/users/{login}/ssh_signing_keys").json()
        for key in data if isinstance(data, list) else []:
            if isinstance(key, dict) and key.get("key"):
                ssh.append(str(key["key"]).split()[:2])
        return gpg, ssh

    def user_gists(self, login: str, limit: int = 300) -> list[dict]:
        """The account's public gists, the latest updated first."""
        out: list[dict] = []
        page = 1
        while len(out) < limit:
            batch = self._get(f"/users/{login}/gists", per_page=100, page=page).json()
            if not isinstance(batch, list) or not batch:
                break
            out.extend(g for g in batch if isinstance(g, dict))
            if len(batch) < 100:
                break
            page += 1
        return out[:limit]

    def user_starred(self, login: str, limit: int = 300) -> tuple[list[dict], bool]:
        """The repos an account starred, the latest starred first, each as
        {"starred_at", "repo"}; and whether it starred more than `limit`."""
        out: list[dict] = []
        page = 1
        while len(out) <= limit:
            r = self._get(f"/users/{login}/starred", per_page=100, page=page,
                          headers={"Accept": "application/vnd.github.star+json"})
            if r.status_code == 404:
                raise LookupError(f"account not found: {login}")
            if r.status_code != 200:
                if out:
                    break
                raise RuntimeError(f"GitHub answered {r.status_code}")
            batch = r.json()
            if not isinstance(batch, list) or not batch:
                break
            out.extend(s for s in batch if isinstance(s, dict) and isinstance(s.get("repo"), dict))
            if len(batch) < 100:
                break
            page += 1
        return out[:limit], len(out) > limit

    def gist_history(self, gid: str) -> tuple[str | None, dict[str, str]] | None:
        """Who made a gist's revisions: (the account it was forked from, or
        None; revision sha -> login). None if GitHub didn't answer."""
        r = self._get(f"/gists/{gid}")
        if r.status_code != 200:
            return None
        data = r.json() or {}
        fork_of = ((data.get("fork_of") or {}).get("owner") or {}).get("login")
        authors = {h["version"]: (h.get("user") or {}).get("login") or ""
                   for h in data.get("history") or [] if isinstance(h, dict) and h.get("version")}
        return fork_of, authors

    def commit_dates(self, login: str, pages: int = 3) -> list[str]:
        """Author dates of the account's latest public commits, from the commit
        search: unlike the commits API, it keeps each date's UTC offset."""
        dates: list[str] = []
        seen: set[str] = set()  # the same commit in each copy of a repo: counted once
        for page in range(1, pages + 1):
            # Public repos only: the token may read private ones (see github_search.public).
            r = self._get("/search/commits", q=f"author:{login} is:public", sort="author-date",
                          order="desc", per_page=100, page=page)
            if r.status_code != 200:
                break
            items = r.json().get("items") or []
            for i in items:
                if (i.get("repository") or {}).get("private") is not False:
                    continue
                date = ((i.get("commit") or {}).get("author") or {}).get("date")
                if date and i.get("sha") not in seen:
                    seen.add(i.get("sha"))
                    dates.append(date)
            if len(items) < 100:
                break
        return dates

    def social_accounts(self, login: str) -> list[dict]:
        """The other accounts a user or organization lists on its GitHub profile."""
        data = self._get(f"/users/{login}/social_accounts").json()
        return [s for s in data if isinstance(s, dict)] if isinstance(data, list) else []

    def profile_readme(self, login: str, org: bool = False) -> str:
        """The README shown on a profile: <login>/<login> for a user,
        <org>/.github's profile/README.md for an organization. Empty if none."""
        path = (f"/repos/{login}/.github/contents/profile/README.md" if org
                else f"/repos/{login}/{login}/readme")
        r = self._get(path, headers={"Accept": "application/vnd.github.raw"})
        return r.text[:200_000] if r.status_code == 200 else ""

    def org(self, login: str) -> dict:
        return self._get(f"/orgs/{login}").json()

    def org_members_page(self, login: str, page: int) -> list[dict]:
        """One page (100) of an organization's public members."""
        batch = self._get(f"/orgs/{login}/public_members", per_page=100, page=page).json()
        if not isinstance(batch, list):
            return []
        return [{"login": u.get("login"), "id": u.get("id"), "type": u.get("type")}
                for u in batch if isinstance(u, dict)]

    def org_repos(self, login: str, limit: int = 100) -> list[dict]:
        out: list[dict] = []
        page = 1
        while len(out) < limit:
            batch = self._get(f"/orgs/{login}/repos", per_page=100, page=page,
                              type="public", sort="pushed").json()
            if not isinstance(batch, list) or not batch:
                break
            out.extend(batch)
            if len(batch) < 100:
                break
            page += 1
        return out[:limit]

    def user_repos(self, login: str, limit: int = 100) -> list[dict]:
        out: list[dict] = []
        page = 1
        while len(out) < limit:
            batch = self._get(f"/users/{login}/repos", per_page=100, page=page,
                              sort="pushed", type="owner").json()
            if not isinstance(batch, list) or not batch:
                break
            out.extend(batch)
            if len(batch) < 100:
                break
            page += 1
        return out[:limit]

    def commit_logins(self, ref: RepoRef, limit: int = 300) -> dict[str, str]:
        """Map lowercased commit-author email -> GitHub login from the commits API."""
        mapping: dict[str, str] = {}
        page = 1
        seen = 0
        while seen < limit:
            batch = self._get(f"/repos/{ref.owner}/{ref.name}/commits",
                             per_page=100, page=page).json()
            if not isinstance(batch, list) or not batch:
                break
            for c in batch:
                seen += 1
                email = (c.get("commit", {}).get("author", {}) or {}).get("email")
                login = (c.get("author") or {}).get("login")
                if email and login:
                    mapping.setdefault(email.lower(), login)
            if len(batch) < 100:
                break
            page += 1
        return mapping

    def gpg_text(self, login: str) -> str:
        r = self._client.get(f"https://github.com/{login}.gpg")
        if r.status_code != 200 or "hasn't uploaded any GPG keys" in r.text:
            return ""
        return r.text if "BEGIN PGP PUBLIC KEY BLOCK" in r.text else ""

    def commit_identities(self, owner: str, name: str, login: str,
                          limit: int = 300) -> tuple[list[tuple[str, str, str]], bool]:
        """(name, email, sha) of commits authored or committed by `login` in a
        repo, its latest `limit` commits there; and whether it has more."""
        out = []
        seen = 0
        page = 1
        while seen < limit:
            batch = self._get(f"/repos/{owner}/{name}/commits", author=login,
                              per_page=100, page=page).json()
            if not isinstance(batch, list):
                break
            for c in batch[:limit - seen]:
                commit = c.get("commit") or {}
                for role in ("author", "committer"):
                    ident = commit.get(role) or {}
                    account = c.get(role) or {}
                    if (account.get("login") or "").lower() == login.lower() and ident.get("email"):
                        out.append((ident.get("name") or "", ident["email"], c.get("sha", "")))
            seen += len(batch)
            if len(batch) < 100:
                return out, False
            page += 1
        return out, True

    GRAPHQL_BATCH = 100  # commits asked about in one GraphQL query

    def commit_logins_batch(self, ref: RepoRef, commits: list[tuple[str, str]]) -> list[str | None]:
        """The GitHub accounts tied to (sha, role) commits, up to GRAPHQL_BATCH
        in one GraphQL query (needs a token). None where GitHub ties none."""
        fields = "\n".join(
            f'c{i}: object(oid: "{sha}") {{ ... on Commit {{ {role} {{ user {{ login }} }} }} }}'
            for i, (sha, role) in enumerate(commits)
            if re.fullmatch(r"[0-9a-f]{40}", sha) and role in ("author", "committer"))
        query = (f'query {{ repository(owner: {_gql_str(ref.owner)}, name: {_gql_str(ref.name)}) '
                 f'{{ {fields} }} }}')
        LIMITS.wait(search=False)
        r = self._client.post(f"{API_ROOT}/graphql", json={"query": query})
        LIMITS.note(r)
        repo = ((r.json() or {}).get("data") or {}).get("repository") or {} \
            if r.status_code == 200 else {}
        out = []
        for i, (_sha, role) in enumerate(commits):
            node = repo.get(f"c{i}") or {}
            out.append(((node.get(role) or {}).get("user") or {}).get("login"))
        return out

    def commit_login(self, ref: RepoRef, sha: str, role: str) -> str | None:
        """The GitHub account GitHub ties to a commit's author or committer."""
        r = self._get(f"/repos/{ref.owner}/{ref.name}/commits/{sha}")
        if r.status_code != 200:
            return None
        return ((r.json() or {}).get(role) or {}).get("login") or None

    def ssh_keys(self, login: str) -> list[str]:
        r = self._client.get(f"https://github.com/{login}.keys")
        if r.status_code != 200:
            return []
        return [line.strip() for line in r.text.splitlines() if line.strip()]

    def rate_limit(self) -> dict:
        return self._get("/rate_limit").json()
