from __future__ import annotations

import hashlib
from urllib.parse import quote


def blob_url(repo: str, commit: str, path: str, line: int | None = None) -> str:
    """A file as it was in `commit`, optionally at a line."""
    url = f"https://github.com/{repo}/blob/{commit}/{quote(path)}"
    return f"{url}#L{line}" if line else url


def diff_url(repo: str, commit: str, path: str, line: int | None = None,
             removed: bool = False) -> str:
    """A file's diff in `commit`'s page; `removed` points at the old side."""
    anchor = "diff-" + hashlib.sha256(path.encode()).hexdigest()
    if line:
        anchor += f"{'L' if removed else 'R'}{line}"
    return f"https://github.com/{repo}/commit/{commit}#{anchor}"


def source_url(repo: str, commit: str | None, path: str | None,
               line: int | None = None) -> str | None:
    if not (commit and path):
        return None
    return blob_url(repo, commit, path, line)
