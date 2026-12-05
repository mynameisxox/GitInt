from __future__ import annotations

import re
import subprocess
from pathlib import Path

from ..github.api import GitHubAPI, RepoRef
from ..github.clone import CloneResult, iter_commits
from ..github.links import blob_url, diff_url
from ..models import EntityType, Run, Source
from ..scan.secrets import fingerprint
from ..scan import activity
from ..scan.emails import EMAIL_RE, classify

_HUNK_RE = re.compile(r"^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@")
_TRAILER_RE = re.compile(r"^(?:Co-authored-by|Signed-off-by):\s*(.*?)\s*<([^>]+)>",
                         re.I | re.M)


def _tz_offset(iso_date: str) -> str | None:
    # ISO author date ends with the commit's own UTC offset, e.g. +02:00.
    if len(iso_date) >= 6 and iso_date[-6] in "+-":
        return iso_date[-6:]
    return None


def analyze_repo(run: Run, ref: RepoRef, clone: CloneResult, api: GitHubAPI,
                 grep_patterns: list[str] | None = None) -> Run:
    repo_meta = api.repo(ref)
    repo_entity = run.upsert(
        EntityType.REPO, ref.full,
        attrs={
            "url": f"https://github.com/{ref.full}",
            "description": repo_meta.get("description"),
            "created_at": repo_meta.get("created_at"),
            "pushed_at": repo_meta.get("pushed_at"),
            "homepage": repo_meta.get("homepage"),
            "language": repo_meta.get("language"),
            "size_kb": repo_meta.get("size"),
            "owner": (repo_meta.get("owner") or {}).get("login"),
            "owner_type": (repo_meta.get("owner") or {}).get("type"),
        },
        source=Source(kind="api", ref=ref.full),
    )

    email_to_login = api.commit_logins(ref)
    # Logins GitHub gave for recent commits: current ones. A login read from a
    # noreply address may be one the account has since dropped.
    current = {login.lower() for login in email_to_login.values()}
    commits = iter_commits(clone.path)

    people: dict[str, dict] = {}

    def register(name: str, email: str, date: str, sha: str, origin: str) -> None:
        email = (email or "").strip()
        if email and not EMAIL_RE.fullmatch(email):
            email = ""
        info = classify(email) if email else None
        if info and info.is_noreply and info.noreply_login:
            email_to_login.setdefault(info.email, info.noreply_login)
        addr = info.email if info else ""
        login = email_to_login.get(addr) if addr else None
        key = (login or name or addr or "unknown").lower()
        person = people.setdefault(key, {
            "login": login, "names": set(), "emails": {}, "commits": 0,
            "first": date, "last": date, "timezones": {}, "account_id": None,
            "former": set(), "gone": False, "activity": activity.empty(),
        })
        if login and not person["login"]:
            person["login"] = login
        if info and info.noreply_id and not person["account_id"]:
            person["account_id"] = info.noreply_id
        if name:
            person["names"].add(name)
        if info:
            person["emails"].setdefault(info.email, info)
        person["commits"] += 1
        if date:
            person["first"] = min(person["first"] or date, date)
            person["last"] = max(person["last"] or date, date)
            tz = _tz_offset(date)
            if tz:
                person["timezones"][tz] = person["timezones"].get(tz, 0) + 1
            if origin != "trailer":  # a co-author's hour is the author's
                activity.add(person["activity"], date)
        return key

    root = _root_commit(clone.path)
    first_key = None
    for c in commits:
        key = register(c["author_name"], c["author_email"], c["author_date"], c["sha"], "author")
        if c["sha"] == root:
            first_key = key
        if c["committer_email"] != c["author_email"]:
            register(c["committer_name"], c["committer_email"], c["committer_date"],
                     c["sha"], "committer")
        for name, email in _TRAILER_RE.findall(c["body"] or ""):
            register(name, email, c["author_date"], c["sha"], "trailer")

    renamed = _follow_renames(people, current, api)
    if first_key in renamed:
        first_key = renamed[first_key]

    owner = (repo_meta.get("owner") or {})
    owner_login = (owner.get("login") or "").lower() if owner.get("type") == "User" else ""
    for key, person in people.items():
        label = person["login"] or next(iter(person["names"]), None) or \
            next(iter(person["emails"]), "unknown")
        roles = []
        if owner_login and (person["login"] or "").lower() == owner_login:
            roles.append("owner")
        if key == first_key:
            roles.append("first commit")
        person_entity = run.upsert(
            EntityType.PERSON, label,
            attrs={
                "login": person["login"],
                "names": sorted(person["names"]),
                "commit_count": person["commits"],
                "first_commit": person["first"],
                "last_commit": person["last"],
                "timezones": dict(sorted(person["timezones"].items(),
                                         key=lambda kv: (-kv[1], kv[0]))),
                "roles": roles,
                "account_id": person["account_id"],
                "former_logins": sorted(person["former"]) or None,
                "account_gone": person["gone"] or None,
                "repo_activity": person["activity"] if activity.total(person["activity"]) else None,
            },
            source=Source(kind="commit", ref=ref.full),
        )
        run.link(repo_entity, person_entity, "contributor")
        if person["login"]:
            username_entity = run.upsert(
                EntityType.USERNAME, person["login"],
                attrs={"profile": f"https://github.com/{person['login']}"},
                source=Source(kind="commit", ref=ref.full))
            run.link(person_entity, username_entity, "username")
        for email, info in person["emails"].items():
            email_entity = run.upsert(
                EntityType.EMAIL, email,
                attrs={"noreply": info.is_noreply, "bot": info.is_bot,
                       "example": info.is_example, "pivotable": info.usable},
                source=Source(kind="commit", ref=ref.full),
            )
            run.link(person_entity, email_entity, "email")

    grep_matches = 0
    if grep_patterns and not clone.light:
        grep_matches = _run_grep(run, clone.path, repo_entity, ref.full, grep_patterns)

    run.meta.update({
        "repo": ref.full,
        "clone_light": clone.light,
        "commits_scanned": len(commits),
        "contributors": len(people),
        "grep_matches": grep_matches,
    })
    return run


RENAME_LOOKUPS = 100  # accounts looked up by id, per repo


def _follow_renames(people: dict[str, dict], current: set[str], api: GitHubAPI) -> dict[str, str]:
    """Give each contributor known by a noreply address its account's login today.

    "12345+oldname@users.noreply.github.com" keeps the account's id when it is
    renamed: GitHub's /user/<id> answers with the new login. The old one is kept
    as a former login; an account GitHub no longer has is marked gone. Returns
    old key -> new key for the contributors merged into another.
    """
    budget = RENAME_LOOKUPS if api.token else 10
    moved: dict[str, str] = {}
    for key in list(people):
        person = people.get(key)
        login = (person or {}).get("login")
        if not person or not login or not person["account_id"] or login.lower() in current:
            continue
        if budget <= 0:
            break
        budget -= 1
        now = api.login_of(person["account_id"])
        if now is None:
            continue
        if now == "":
            person["gone"] = True
            continue
        if now.lower() == login.lower():
            continue
        person["former"].add(login)
        person["login"] = now
        new_key = now.lower()
        other = people.get(new_key)
        if other is None:
            people[new_key] = people.pop(key)
        else:  # its newer commits, under the new login: one contributor
            _merge(other, people.pop(key))
        moved[key] = new_key
    # A noreply address of the same account under another login: a former one.
    for person in people.values():
        login = (person["login"] or "").lower()
        for info in person["emails"].values():
            if (login and info.noreply_login and info.noreply_login.lower() != login
                    and info.noreply_id and info.noreply_id == person["account_id"]):
                person["former"].add(info.noreply_login)
    return moved


def _merge(into: dict, other: dict) -> None:
    into["names"] |= other["names"]
    for email, info in other["emails"].items():
        into["emails"].setdefault(email, info)
    into["commits"] += other["commits"]
    into["first"] = min(filter(None, [into["first"], other["first"]]), default=None)
    into["last"] = max(filter(None, [into["last"], other["last"]]), default=None)
    for tz, n in other["timezones"].items():
        into["timezones"][tz] = into["timezones"].get(tz, 0) + n
    into["account_id"] = into["account_id"] or other["account_id"]
    into["former"] |= other["former"]
    for day, hours in enumerate(other["activity"]):
        for hour, n in enumerate(hours):
            into["activity"][day][hour] += n


def _root_commit(repo_path: Path) -> str | None:
    """The oldest root commit of the default branch, as a proxy for the creator."""
    proc = subprocess.run(["git", "-C", str(repo_path), "rev-list", "--max-parents=0", "HEAD"],
                          capture_output=True, text=True, errors="replace")
    roots = proc.stdout.split()
    return roots[-1] if proc.returncode == 0 and roots else None


GREP_LIMIT = 1000


def _run_grep(run: Run, repo_path: Path, repo_entity, repo: str,
              patterns: list[str]) -> int:
    """Search every added or removed line in the whole history, newest first."""
    regexes = [(p, re.compile(p)) for p in patterns]
    proc = subprocess.Popen(
        ["git", "-C", str(repo_path), "log", "--all", "-p", "--no-color",
         "--no-ext-diff", "--format=%x00%H"],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, errors="replace")
    commit = path = ""
    old_no = new_no = 0
    seen: set[tuple[str, str, str]] = set()
    assert proc.stdout is not None
    for line in proc.stdout:
        if line.startswith("\x00"):
            commit = line[1:].strip()
            continue
        if line.startswith(("--- a/", "+++ b/")):
            path = line[6:].rstrip("\n")
            continue
        if line.startswith(("---", "+++")):
            continue
        hunk = _HUNK_RE.match(line)
        if hunk:
            old_no, new_no = int(hunk.group(1)), int(hunk.group(2))
            continue
        kind = line[:1]
        if kind == " ":
            old_no += 1
            new_no += 1
            continue
        if kind not in ("+", "-"):
            continue
        removed = kind == "-"
        line_no = old_no if removed else new_no
        if removed:
            old_no += 1
        else:
            new_no += 1
        text = line[1:].rstrip("\n")
        for pattern, rx in regexes:
            m = rx.search(text)
            if not m or (pattern, m.group(0), path) in seen:
                continue
            seen.add((pattern, m.group(0), path))
            entity = run.upsert(
                EntityType.SECRET, f"grep:{pattern}:{m.group(0)}:{path}",
                attrs={"kind": "grep", "repo": repo, "pattern": pattern, "match": m.group(0)[:200],
                       "fingerprint": fingerprint(m.group(0)),
                       "text": text.strip()[:300], "file": path, "commit": commit,
                       "line": line_no, "change": "removed" if removed else "added",
                       "url": diff_url(repo, commit, path, line_no, removed=True)
                       if removed else blob_url(repo, commit, path, line_no)},
                source=Source(kind="grep", ref=commit, detail=path))
            run.link(repo_entity, entity, "match")
        if len(seen) >= GREP_LIMIT:
            proc.kill()
            break
    proc.wait()
    return len(seen)
