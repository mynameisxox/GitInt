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
from ..scan.secrets import scan_secrets

CLONED = 30  # gists cloned (emails, secrets), the latest updated first
MAX_KB = 5_000  # a gist bigger than this is listed, not cloned


def collect_gists(run: Run, person: Entity, login: str, api: GitHubAPI, add_email,
                  trufflehog: str | None = None, gitleaks: str | None = None,
                  on_step=None) -> None:
    gists = api.user_gists(login)
    if not gists:
        return
    run.meta["gists_scanned"] = bool(trufflehog or gitleaks)
    work = Path(tempfile.mkdtemp(prefix="gitint-gists-"))
    try:
        for i, g in enumerate(gists):
            gid = g.get("id")
            if not gid:
                continue
            files = g.get("files") or {}
            size = sum((f or {}).get("size") or 0 for f in files.values())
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
            if i >= CLONED or size > MAX_KB * 1024:
                continue
            if on_step:
                on_step(f"gist {i + 1}/{min(len(gists), CLONED)}…")
            dest = work / f"{gid}.git"
            proc = subprocess.run(["git", "clone", "--bare", "--quiet",
                                   f"https://gist.github.com/{gid}.git", str(dest)],
                                  capture_output=True, text=True, errors="replace", timeout=120)
            if proc.returncode != 0:
                continue
            gist.attrs["cloned"] = True
            log = subprocess.run(["git", "-C", str(dest), "log", "--all", "--format=%H%x1f%an%x1f%ae"],
                                 capture_output=True, text=True, errors="replace")
            commits = 0
            for line in log.stdout.splitlines():
                parts = line.split("\x1f")
                if len(parts) != 3:
                    continue
                commits += 1
                sha, _, address = parts
                if EMAIL_RE.fullmatch(address):
                    add_email(address, Source(kind="gist", ref=gid, detail=sha))
            gist.attrs["revisions"] = commits
            if trufflehog or gitleaks:
                scan_secrets(run, dest, f"{login}/{gid}", trufflehog, gitleaks,
                             entity=gist, link=gist_url)
    finally:
        shutil.rmtree(work, ignore_errors=True)
