from __future__ import annotations

import re
import subprocess
from collections import Counter
from pathlib import Path

from .. import depth as depths
from ..depth import Depth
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
# People a commit message names. A co-author wrote the commit with its author;
# the others signed off, reviewed, tested, reported or suggested it: named, with
# an address, but not commits of theirs.
_TRAILER_RE = re.compile(r"^(Co-authored-by|Signed-off-by|Reviewed-by|Acked-by|Tested-by|"
                         r"Reported-by|Suggested-by|Helped-by):\s*(.*?)\s*<([^>]+)>",
                         re.I | re.M)


def _tz_offset(iso_date: str) -> str | None:
    # ISO author date ends with the commit's own UTC offset, e.g. +02:00.
    if len(iso_date) >= 6 and iso_date[-6] in "+-":
        return iso_date[-6:]
    return None


def analyze_repo(run: Run, ref: RepoRef, clone: CloneResult, api: GitHubAPI,
                 grep_patterns: list[str] | None = None,
                 repo_meta: dict | None = None, depth: Depth | None = None) -> Run:
    """`repo_meta`: the repo as the API gives it, when the caller has it already.
    `depth`: how many lookups to make (standard by default)."""
    depth = depths.for_api(depth or depths.STANDARD, api)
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

    _lookup_logins(run, ref, commits, email_to_login, api, depth.login_lookups)
    # Logins GitHub gave for commits: current ones. A login read from a noreply
    # address may be one the account has since dropped.
    current = {login.lower() for login in email_to_login.values()}

    people: dict[str, dict] = {}

    def register(name: str, email: str, date: str, origin: str, counted: set) -> str:
        """`counted`: the contributors this commit was counted for already. A
        commit counts once per person (author and committer, or author and
        sign-off, are often the same person), and not at all for whoever merged
        it or is only named in its message."""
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
            "keys": Counter(), "merged": [], "same_key": {}, "merges": 0, "named": 0,
        })
        if login and not person["login"]:
            person["login"] = login
        if info and info.noreply_id and not person["account_id"]:
            person["account_id"] = info.noreply_id
        if name:
            person["names"].add(name)
        if info:
            person["emails"].setdefault(info.email, info)
        if date:
            person["first"] = min(person["first"] or date, date)
            person["last"] = max(person["last"] or date, date)
        if key in counted:
            return key
        counted.add(key)
        if origin == "merge":
            person["merges"] += 1
            return key
        if origin == "named":
            person["named"] += 1
            return key
        person["commits"] += 1
        if date:
            tz = _tz_offset(date)
            if tz:
                person["timezones"][tz] = person["timezones"].get(tz, 0) + 1
            if origin != "co-author":  # a co-author's hour is the author's
                activity.add(person["activity"], date)
        return key

    first_key = None
    for c in commits:
        merge = c.get("merge", False)
        counted: set = set()
        key = register(c["author_name"], c["author_email"], c["author_date"],
                       "merge" if merge else "author", counted)
        if c["sha"] == root:
            first_key = key
        signer = key
        if c["committer_email"] != c["author_email"]:
            signer = register(c["committer_name"], c["committer_email"], c["committer_date"],
                              "merge" if merge else "committer", counted)
        # A commit is signed by whoever committed it.
        if c["sha"] in signers:
            people[signer]["keys"][signers[c["sha"]]] += 1
        for kind, name, email in _TRAILER_RE.findall(c["body"] or ""):
            co_author = kind.lower() == "co-authored-by" and not merge
            register(name, email, c["author_date"], "co-author" if co_author else "named",
                     counted)

    renamed = _follow_renames(run, people, current, api, depth.rename_lookups)
    if first_key in renamed:
        first_key = renamed[first_key]
    joined = _join_by_key(people)
    first_key = joined.get(first_key, first_key)
    on_profile = _keys_on_profiles(run, people, api, depth.profile_lookups)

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
        if not person["commits"]:  # in the history, but no commit of theirs
            roles.append("merges only" if person["merges"] else "named in commits")
        person_entity = run.upsert(
            EntityType.PERSON, label,
            attrs={
                "login": person["login"],
                "names": sorted(person["names"]),
                "commit_count": person["commits"],
                "merge_count": person["merges"] or None,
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
        "depth": depth.name,
    })
    return run


def _lookup_logins(run: Run, ref: RepoRef, commits: list[dict], email_to_login: dict,
                   api: GitHubAPI, budget: int) -> None:
    """The GitHub account of each address the recent commits didn't map, from
    one commit of its own: GitHub ties a commit to the account holding its
    address. The busiest addresses first, `budget` at most."""
    count: Counter = Counter()
    latest: dict[str, tuple[str, str]] = {}  # address -> (sha, role) of its latest commit
    for c in commits:
        for role in ("author", "committer"):
            email = (c[f"{role}_email"] or "").strip()
            if not EMAIL_RE.fullmatch(email):
                continue
            info = classify(email)
            if info.is_noreply or info.is_bot or info.is_example or info.email in email_to_login:
                continue
            count[info.email] += 1
            latest.setdefault(info.email, (c["sha"], role))
    wanted = sorted(count, key=lambda e: (-count[e], e))
    if len(wanted) > budget:
        run.limit(f"GitHub accounts looked up for the {budget:,} busiest of "
                  f"{len(wanted):,} addresses without one")
    skipped = 0
    picked = wanted[:budget]
    if api.token:  # GraphQL: a hundred commits a query
        size = api.GRAPHQL_BATCH
        batches = [picked[i:i + size] for i in range(0, len(picked), size)]

        def lookup_batch(batch: list[str]) -> list[str | None]:
            nonlocal skipped
            if not api.spare():
                skipped += len(batch)
                return [None] * len(batch)
            return api.commit_logins_batch(ref, [latest[e] for e in batch])

        with ordered(lookup_batch, batches, 4) as answers:
            for batch, logins in zip(batches, answers):
                for email, login in zip(batch, logins):
                    if login:
                        email_to_login[email] = login
    else:
        def lookup(email: str) -> str | None:
            nonlocal skipped
            if not api.spare():
                skipped += 1
                return None
            sha, role = latest[email]
            return api.commit_login(ref, sha, role)

        with ordered(lookup, picked, workers_for(api)) as logins:
            for email, login in zip(picked, logins):
                if login:
                    email_to_login[email] = login
    if skipped:
        run.limit(f"{skipped:,} account lookups skipped to keep API quota in reserve")


def _follow_renames(run: Run, people: dict[str, dict], current: set[str], api: GitHubAPI,
                    budget: int) -> dict[str, str]:
    """Give each contributor known by a noreply address its account's login today.

    "12345+oldname@users.noreply.github.com" keeps the account's id when it is
    renamed: GitHub's /user/<id> answers with the new login. The old one is kept
    as a former login; an account GitHub no longer has is marked gone. Returns
    old key -> new key for the contributors merged into another.
    """
    def wanted(person: dict | None) -> bool:
        login = (person or {}).get("login")
        return bool(person and login and person["account_id"] and login.lower() not in current)

    # The lookups the loop below will make, made side by side beforehand. Each
    # answer is used once; a lookup not made here is made in the loop, as before.
    candidates = [p["account_id"] for p in people.values() if wanted(p)]
    if len(candidates) > budget:
        run.limit(f"renames followed for {budget:,} of {len(candidates):,} accounts")
    ids = candidates[:budget]
    answers: dict[int, list] = {}
    skipped = 0

    def login_of(account_id: int) -> str | None:
        nonlocal skipped
        if not api.spare():
            skipped += 1
            return None
        return api.login_of(account_id)

    with ordered(login_of, ids, workers_for(api)) as lookups:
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
        now = early.pop(0) if early else login_of(person["account_id"])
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
    if skipped:
        run.limit(f"{skipped:,} rename lookups skipped to keep API quota in reserve")
    return moved


def _merge(into: dict, other: dict) -> None:
    into["names"] |= other["names"]
    for email, info in other["emails"].items():
        into["emails"].setdefault(email, info)
    into["commits"] += other["commits"]
    into["merges"] += other["merges"]
    into["named"] += other["named"]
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


def _keys_on_profiles(run: Run, people: dict[str, dict], api: GitHubAPI, budget: int) -> dict:
    """Signing key -> the login whose GitHub profile lists it, for the `budget`
    contributors who signed the most."""
    signed = sorted((p for p in people.values() if p["login"] and p["keys"]),
                    key=lambda p: -sum(p["keys"].values()))
    if len(signed) > budget:
        run.limit(f"profile keys compared for the {budget:,} of {len(signed):,} signing "
                  f"contributors who signed the most")
    signed = signed[:budget]
    found: dict = {}

    def keys_of(person: dict):
        return api.signing_keys(person["login"]) if api.spare() else (set(), [])

    with ordered(keys_of, signed, workers_for(api)) as keys:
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
            run.limit(f"grep stopped at {GREP_LIMIT:,} matches")
            proc.kill()
            break
    proc.wait()
    return len(seen)
