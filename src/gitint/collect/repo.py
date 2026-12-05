from __future__ import annotations

import re
import subprocess
from collections import Counter
from pathlib import Path

from ..github.api import GitHubAPI, RepoRef
from ..github.clone import CloneResult, iter_commits
from ..github.links import blob_url, diff_url
from ..models import EntityType, Run, Source
from ..parallel import Background, ordered, workers_for
from ..scan.secrets import fingerprint
from ..scan import activity
from ..scan.signatures import commit_signers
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
                 grep_patterns: list[str] | None = None,
                 repo_meta: dict | None = None) -> Run:
    """`repo_meta`: the repo as the API gives it, when the caller has it already."""
    # The API calls and the walks through the history don't depend on each
    # other: they run side by side.
    with Background(4) as bg:
        meta_of = bg.submit(api.repo, ref) if repo_meta is None else (lambda: repo_meta)
        logins_of = bg.submit(api.commit_logins, ref)
        commits_of = bg.submit(iter_commits, clone.path)
        root_of = bg.submit(_root_commit, clone.path)
        signers_of = bg.submit(commit_signers, clone.path)
        repo_meta = meta_of()
        email_to_login = logins_of()
        commits = commits_of()
        root = root_of()
        signers = signers_of()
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

    # Logins GitHub gave for recent commits: current ones. A login read from a
    # noreply address may be one the account has since dropped.
    current = {login.lower() for login in email_to_login.values()}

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
            "keys": Counter(), "merged": [], "same_key": {},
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

    first_key = None
    for c in commits:
        key = register(c["author_name"], c["author_email"], c["author_date"], c["sha"], "author")
        if c["sha"] == root:
            first_key = key
        signer = key
        if c["committer_email"] != c["author_email"]:
            signer = register(c["committer_name"], c["committer_email"], c["committer_date"],
                              c["sha"], "committer")
        # A commit is signed by whoever committed it.
        if c["sha"] in signers:
            people[signer]["keys"][signers[c["sha"]]] += 1
        for name, email in _TRAILER_RE.findall(c["body"] or ""):
            register(name, email, c["author_date"], c["sha"], "trailer")

    renamed = _follow_renames(people, current, api)
    if first_key in renamed:
        first_key = renamed[first_key]
    joined = _join_by_key(people)
    first_key = joined.get(first_key, first_key)
    on_profile = _keys_on_profiles(people, api)

    owner = (repo_meta.get("owner") or {})
    owner_login = (owner.get("login") or "").lower() if owner.get("type") == "User" else ""
    def label_of(person: dict) -> str:
        return person["login"] or next(iter(sorted(person["names"])), None) or \
            next(iter(person["emails"]), "unknown")

    labels = {key: label_of(person) for key, person in people.items()}
    for key, person in people.items():
        label = labels[key]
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
                "signing_keys": [
                    {"kind": k.kind, "id": k.id, "short": k.short, "commits": n,
                     "public": k.public or None, "on_profile": on_profile.get(k)}
                    for k, n in person["keys"].most_common()] or None,
                "merged_identities": person["merged"] or None,
                "same_key_as": [
                    {"label": labels[o], "login": people[o]["login"], "key": short}
                    for o, (kind, short) in sorted(person["same_key"].items())
                    if kind == "accounts" and o in labels and o != key] or None,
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
        for old in sorted(person["former"]):
            run.link(person_entity, run.upsert(EntityType.USERNAME, old,
                                               source=Source(kind="commit", ref=ref.full)),
                     "former_login")
        for other, (kind, _short) in sorted(person["same_key"].items()):
            if other in labels and other != key:
                run.link(person_entity, run.upsert(EntityType.PERSON, labels[other]),
                         "same_key" if kind == "accounts" else "shares_key")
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

    def wanted(person: dict | None) -> bool:
        login = (person or {}).get("login")
        return bool(person and login and person["account_id"] and login.lower() not in current)

    # The lookups the loop below will make, made side by side beforehand. Each
    # answer is used once; a lookup not made here is made in the loop, as before.
    ids = [p["account_id"] for p in people.values() if wanted(p)][:budget]
    answers: dict[int, list] = {}
    with ordered(api.login_of, ids, workers_for(api)) as lookups:
        for account_id, now in zip(ids, lookups):
            answers.setdefault(account_id, []).append(now)

    moved: dict[str, str] = {}
    for key in list(people):
        person = people.get(key)
        if not wanted(person):
            continue
        login = person["login"]
        if budget <= 0:
            break
        budget -= 1
        early = answers.get(person["account_id"])
        now = early.pop(0) if early else api.login_of(person["account_id"])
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
    into["keys"] += other["keys"]
    into["merged"] += other["merged"]
    into["same_key"] |= other["same_key"]
    for day, hours in enumerate(other["activity"]):
        for hour, n in enumerate(hours):
            into["activity"][day][hour] += n


def _shared_identity(person: dict) -> bool:
    """An identity several people commit as (an AI agent, a bot, a CI): its
    commits signed with someone's key say who used it, not that it is them."""
    infos = list(person["emails"].values())
    return bool(infos) and all(i.is_bot or i.is_example for i in infos)


def _join_by_key(people: dict[str, dict]) -> dict[str, str]:
    """One contributor for the identities a signing key is shared by.

    Kept apart, but linked: two different GitHub accounts ("accounts": most
    likely one person behind both), a shared identity, an agent or a bot
    ("shared": who used it), and an identity with no account whose key two
    accounts use (which one it is, nothing says). Returns merged key -> the
    key kept.
    """
    by_key: dict = {}
    for pkey, person in people.items():
        for k in person["keys"]:
            by_key.setdefault(k, []).append(pkey)
    parent: dict[str, str] = {}

    def find(x: str) -> str:
        while parent.get(x, x) != x:
            x = parent[x]
        return x

    def link(a: str, b: str, kind: str, short: str) -> None:
        for x, y in ((a, b), (b, a)):
            if people[x]["same_key"].get(y, ("",))[0] != "accounts":
                people[x]["same_key"][y] = (kind, short)

    def login(x: str) -> str:
        return (people[x]["login"] or "").lower()

    reason: dict[str, str] = {}
    for k, owners in by_key.items():
        shared = [o for o in owners if _shared_identity(people[o])]
        rest = [o for o in owners if o not in shared]
        for s in shared:
            for o in owners:
                if o != s:
                    link(s, o, "shared", k.short)
        accounts = [o for o in rest if login(o)]
        if len({login(o) for o in accounts}) > 1:
            for i, a in enumerate(accounts):
                for b in accounts[i + 1:]:
                    if login(a) != login(b):
                        link(a, b, "accounts", k.short)
            for o in rest:
                if not login(o):
                    for a in accounts:
                        link(o, a, "shared", k.short)
            continue
        for a, b in zip(rest, rest[1:]):
            ra, rb = find(a), find(b)
            if ra == rb:
                continue
            pa, pb = people[ra], people[rb]
            la, lb = (pa["login"] or "").lower(), (pb["login"] or "").lower()
            if la and lb and la != lb:  # joined through other keys to two accounts
                link(ra, rb, "accounts", k.short)
                continue
            # Kept: the one with a GitHub account, else the one with more commits.
            keep, drop = (ra, rb) if (bool(pa["login"]), pa["commits"]) >= (bool(pb["login"]), pb["commits"]) else (rb, ra)
            parent[drop] = keep
            reason[drop] = k.short
    moved: dict[str, str] = {}
    for drop in sorted(parent, key=lambda d: -people[d]["commits"]):
        keep = find(drop)
        other = people.pop(drop)
        people[keep]["merged"].append({
            "names": sorted(other["names"]), "emails": sorted(other["emails"]),
            "login": other["login"], "commits": other["commits"], "key": reason[drop]})
        merged_away = other["merged"]
        other["merged"] = []
        _merge(people[keep], other)
        people[keep]["merged"] += merged_away
        moved[drop] = keep
    # Links to a contributor that was merged away point to the one kept.
    for person in people.values():
        person["same_key"] = {moved.get(o, o): v for o, v in person["same_key"].items()}
    return moved


PROFILE_LOOKUPS = 30  # contributors whose GitHub keys are fetched, the most signed first


def _keys_on_profiles(people: dict[str, dict], api: GitHubAPI) -> dict:
    """Signing key -> the login whose GitHub profile lists it."""
    signed = sorted((p for p in people.values() if p["login"] and p["keys"]),
                    key=lambda p: -sum(p["keys"].values()))[:PROFILE_LOOKUPS]
    found: dict = {}
    with ordered(lambda p: api.signing_keys(p["login"]), signed, workers_for(api)) as keys:
        for person, (gpg_ids, ssh_keys) in zip(signed, keys):
            for k in person["keys"]:
                if (k.kind == "gpg" and k.id in gpg_ids) or (
                        k.kind == "ssh" and k.public.split()[:2] in ssh_keys):
                    found[k] = person["login"]
    return found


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
