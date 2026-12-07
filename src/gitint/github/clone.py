from __future__ import annotations

import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path

from .api import RepoRef


@dataclass
class CloneResult:
    path: Path
    light: bool
    cached: bool


def _git(args: list[str], cwd: Path | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, errors="replace")


def count_pr_refs(ref: RepoRef) -> int:
    """Number of pull requests, from the remote's refs (no download)."""
    try:
        proc = subprocess.run(["git", "ls-remote", "--refs", ref.clone_url, "refs/pull/*/head"],
                              capture_output=True, text=True, errors="replace", timeout=120)
    except subprocess.TimeoutExpired:
        return 0
    return len(proc.stdout.splitlines()) if proc.returncode == 0 else 0


def clone_repo(ref: RepoRef, cache_dir: Path, light: bool = False,
               include_pr_refs: bool = True, on_step=None) -> CloneResult:
    """Bare-clone a repo's full ref graph into the cache.

    light=True skips blob contents (metadata only, no diff scanning).
    """
    dest = cache_dir / "repos" / ref.owner / f"{ref.name}.git"
    if (dest / "HEAD").exists():
        if on_step:
            on_step("updating the cached clone")
        _git(["fetch", "--quiet", "--all"], cwd=dest)
        if include_pr_refs:
            _git(["fetch", "--quiet", "origin", "+refs/pull/*/head:refs/pull/*"], cwd=dest)
        else:
            refs = _git(["for-each-ref", "--format=delete %(refname)", "refs/pull/"], cwd=dest)
            if refs.stdout.strip():
                subprocess.run(["git", "update-ref", "--stdin"], cwd=dest, input=refs.stdout,
                               capture_output=True, text=True, errors="replace")
        return CloneResult(path=dest, light=light, cached=True)

    dest.parent.mkdir(parents=True, exist_ok=True)
    if on_step:
        on_step("downloading branches and tags")
    args = ["clone", "--bare", "--quiet", "--no-tags"]
    if light:
        args += ["--filter=blob:none"]
    args += [ref.clone_url, str(dest)]
    try:
        proc = _git(args)
        if proc.returncode != 0:
            raise RuntimeError(f"git clone failed: {proc.stderr.strip()}")
        if include_pr_refs:
            if on_step:
                on_step("downloading pull requests")
            _git(["fetch", "--quiet", "origin",
                  "+refs/pull/*/head:refs/pull/*"], cwd=dest)
    except BaseException:
        # Interrupted (Ctrl+C) or failed: leave nothing half-downloaded behind.
        remove_clone(dest)
        raise
    return CloneResult(path=dest, light=light, cached=False)


def remove_clone(path: Path) -> None:
    """Delete a clone, and its owner's folder once empty, so the cache is left clean."""
    shutil.rmtree(path, ignore_errors=True)
    for parent in (path.parent, path.parent.parent):  # repos/<owner>, then repos
        try:
            parent.rmdir()
        except OSError:  # not empty, or already gone
            break


def iter_commits(repo_path: Path) -> list[dict]:
    """One record per commit across all refs, newest first, merges included
    (marked: whoever merges is a contributor too, but did not write them)."""
    fmt = "%H%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%cn%x1f%ce%x1f%cI%x1f%B%x1e"
    proc = _git(["log", "--all", f"--format={fmt}"], cwd=repo_path)
    if proc.returncode != 0:
        return []
    records = []
    for raw in proc.stdout.split("\x1e"):
        raw = raw.strip("\n")
        if not raw:
            continue
        parts = raw.split("\x1f")
        if len(parts) < 9:
            continue
        sha, parents, an, ae, ad, cn, ce, cd, body = parts[:9]
        records.append({
            "sha": sha, "merge": len(parents.split()) > 1,
            "author_name": an, "author_email": ae, "author_date": ad,
            "committer_name": cn, "committer_email": ce, "committer_date": cd,
            "body": body,
        })
    return records
