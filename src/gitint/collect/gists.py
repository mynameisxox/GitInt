"""An account's public gists: often configs, dotfiles and snippets with keys in
them. Each gist is a git repo: its commits give emails, its history is scanned
for secrets like a repo's."""
from __future__ import annotations

import shutil
import subprocess
import tempfile
from pathlib import Path

from ..github.api import GitHubAPI
from ..github.links import gist_url
from ..models import Entity, EntityType, Run, Source
from ..scan.emails import EMAIL_RE
from ..parallel import ordered
from ..scan.secrets import record_outputs, tool_outputs

MAX_KB = 5_000  # a gist bigger than this is listed, not cloned
WORKERS = 6  # gists cloned and scanned at once (git over HTTPS, not the API)


def _size(g: dict) -> int:
    return sum((f or {}).get("size") or 0 for f in (g.get("files") or {}).values())


def _fetch(work: Path, gid: str, api: GitHubAPI, trufflehog: str | None, gitleaks: str | None):
    """Clone a gist, read its log and who made its revisions, and run the
    scanners on it, without touching the Run: (cloned, log, history, scanner
    outputs)."""
    history = api.gist_history(gid) if api.spare() else None
    dest = work / f"{gid}.git"
    proc = subprocess.run(["git", "clone", "--bare", "--quiet",
                           f"https://gist.github.com/{gid}.git", str(dest)],
                          capture_output=True, text=True, errors="replace", timeout=120)
    if proc.returncode != 0:
        return False, "", history, (None, None)
    log = subprocess.run(["git", "-C", str(dest), "log", "--all", "--format=%H%x1f%an%x1f%ae"],
                         capture_output=True, text=True, errors="replace")
    outputs = tool_outputs(dest, trufflehog, gitleaks) if trufflehog or gitleaks else (None, None)
    return True, log.stdout, history, outputs


def collect_gists(run: Run, person: Entity, login: str, api: GitHubAPI, add_email,
                  trufflehog: str | None = None, gitleaks: str | None = None,
                  on_step=None, gists: list[dict] | None = None, cloned: int = 100) -> None:
    """`gists`: the account's gists, when the caller has them already. The
    `cloned` latest updated are cloned (emails, secrets)."""
    gists = api.user_gists(login) if gists is None else gists
    if not gists:
        return
    run.meta["gists_scanned"] = bool(trufflehog or gitleaks)
    work = Path(tempfile.mkdtemp(prefix="gitint-gists-"))
    # The gists to clone, cloned and scanned side by side; what they hold is
    # recorded below in the gists' order.
    to_clone = [g["id"] for i, g in enumerate(gists)
                if g.get("id") and i < cloned and _size(g) <= MAX_KB * 1024]
    fetched = ordered(lambda gid: _fetch(work, gid, api, trufflehog, gitleaks), to_clone, WORKERS)
    try:
        for i, g in enumerate(gists):
            gid = g.get("id")
            if not gid:
                continue
            files = g.get("files") or {}
            size = _size(g)
            gist = run.upsert(EntityType.GIST, gid, attrs={
                "owner": login,
                "url": g.get("html_url") or f"https://gist.github.com/{login}/{gid}",
                "description": g.get("description") or None,
                "files": sorted(files),
                "languages": sorted({(f or {}).get("language") for f in files.values()} - {None}),
                "size": size,
                "created_at": g.get("created_at"),
                "updated_at": g.get("updated_at"),
                "comments": g.get("comments") or 0,
            }, source=Source(kind="api", ref=f"users/{login}/gists"))
            run.link(person, gist, "gist")
            if i >= cloned or size > MAX_KB * 1024:
                continue
            if on_step:
                on_step(f"gist {i + 1}/{min(len(gists), cloned)}…")
            ok, log, history, outputs = next(fetched)
            fork_of, authors = history or (None, {})
            if fork_of:
                gist.attrs["fork_of"] = fork_of
            if not ok:
                continue
            gist.attrs["cloned"] = True
            commits = 0
            for line in log.splitlines():
                parts = line.split("\x1f")
                if len(parts) != 3:
                    continue
                commits += 1
                sha, _, address = parts
                # A fork keeps the revisions of the gist it was forked from:
                # their addresses are those of their authors, not the owner's.
                by = authors.get(sha)
                if (by.lower() != login.lower()) if by is not None else bool(fork_of):
                    continue
                if EMAIL_RE.fullmatch(address):
                    add_email(address, Source(kind="gist", ref=gid, detail=sha))
            gist.attrs["revisions"] = commits
            if trufflehog or gitleaks:
                record_outputs(run, outputs, f"{login}/{gid}", entity=gist, link=gist_url)
        if len(gists) > cloned:
            run.limit(f"gists: the {cloned:,} latest updated cloned and scanned, "
                      f"of {len(gists):,}")
    finally:
        fetched.close()  # waits for the clones still running before their folder goes
        shutil.rmtree(work, ignore_errors=True)
