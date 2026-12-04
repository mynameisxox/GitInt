"""Saved sessions: every page explored, the Consensus lookups, and the graph view's
layout (where cards were put, the zones drawn), in one gzipped JSON file each.

They hold what GitInt found, secrets included: the folder and files are only
readable by their owner.
"""
from __future__ import annotations

import gzip
import json
import os
import re
import tempfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import TYPE_CHECKING

from .models import Run

if TYPE_CHECKING:
    from .session import Session

FORMAT = 1
SUFFIX = ".json.gz"
_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")


def saves_dir() -> Path:
    base = os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share"
    return Path(base) / "gitint" / "saves"


def name_problem(name: str) -> str | None:
    """Why `name` can't name a save, or None."""
    if not name:
        return "a name is needed"
    if not _NAME.match(name) or name.endswith("."):
        return "letters, digits, dots, dashes and underscores only (64 at most)"
    return None


def default_name(session: "Session") -> str:
    """The first page's name, made a file name, not taken yet unless by this session."""
    first = session.pages[0].name if session.pages else "session"
    base = re.sub(r"[^A-Za-z0-9._-]+", "-", first.replace("/", "_")).strip(".-")[:56] or "session"
    if session.save_name == base or not path_of(base).exists():
        return base
    i = 2
    while path_of(f"{base}-{i}").exists():
        i += 1
    return f"{base}-{i}"


def path_of(name: str) -> Path:
    return saves_dir() / f"{name}{SUFFIX}"


def snapshot(session: "Session") -> dict:
    """The session as plain data. Runs can grow while this reads them (a secret
    scan, a Consensus lookup), so it retries on a concurrent change."""
    for attempt in range(5):
        try:
            with session.lock:
                return {
                    "gitint_save": FORMAT,
                    "saved_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                    "pages": [{"kind": p.kind, "name": p.name, "parent": p.parent,
                               "run": p.run.to_dict()} for p in list(session.pages)],
                    "pivots": session.pivots.to_dict(),
                    "ui": session.ui,
                }
        except RuntimeError:  # dict changed size during iteration
            if attempt == 4:
                raise
    raise AssertionError("unreachable")


def save(session: "Session", name: str) -> Path:
    """Write the session to the save `name`, replacing it if there is one."""
    problem = name_problem(name)
    if problem:
        raise ValueError(problem)
    folder = saves_dir()
    folder.mkdir(parents=True, exist_ok=True)
    folder.chmod(0o700)
    data = snapshot(session)
    fingerprint = session.fingerprint()
    target = path_of(name)
    fd, tmp = tempfile.mkstemp(dir=folder, prefix=".saving-")
    try:
        with os.fdopen(fd, "wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", mtime=0) as gz:
            gz.write(json.dumps(data, separators=(",", ":")).encode())
        os.chmod(tmp, 0o600)
        os.replace(tmp, target)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise
    session.saved(name, data["saved_at"], fingerprint)
    return target


def load(name: str, session: "Session") -> None:
    """Fill an empty session with the save `name`; raises LookupError or ValueError."""
    from .session import Page

    target = path_of(name)
    if name_problem(name) or not target.is_file():
        raise LookupError(f"no save named {name}")
    try:
        data = json.loads(gzip.decompress(target.read_bytes()))
    except (OSError, ValueError) as exc:
        raise ValueError(f"{target} can't be read: {exc}") from exc
    if not isinstance(data, dict) or data.get("gitint_save") != FORMAT:
        raise ValueError(f"{target} is not a GitInt save this version can open")
    with session.lock:
        session.pages = [Page(p["kind"], p["name"], p.get("parent"), Run.from_dict(p["run"]))
                         for p in data.get("pages", [])]
        if data.get("pivots"):
            session.pivots = Run.from_dict(data["pivots"])
        session.ui = data.get("ui") if isinstance(data.get("ui"), dict) else None
    session.saved(name, data.get("saved_at"), session.fingerprint())


@dataclass
class SaveInfo:
    name: str
    path: Path
    size: int
    saved_at: str | None
    pages: list[str]


def list_saves() -> list[SaveInfo]:
    """Every save, the latest first."""
    out = []
    folder = saves_dir()
    if not folder.is_dir():
        return out
    for f in folder.glob(f"*{SUFFIX}"):
        name = f.name[: -len(SUFFIX)]
        if name_problem(name):
            continue
        try:
            data = json.loads(gzip.decompress(f.read_bytes()))
            pages = [p["name"] for p in data.get("pages", [])]
            saved_at = data.get("saved_at")
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            pages, saved_at = [], None
        out.append(SaveInfo(name, f, f.stat().st_size, saved_at, pages))
    out.sort(key=lambda s: s.saved_at or "", reverse=True)
    return out


def delete(name: str) -> bool:
    if name_problem(name):
        return False
    target = path_of(name)
    if not target.is_file():
        return False
    target.unlink()
    return True


def human_size(size: int) -> str:
    if size >= 1e9:
        return f"{size / 1e9:.1f} GB"
    if size >= 1e6:
        return f"{size / 1e6:.1f} MB"
    return f"{max(1, round(size / 1e3))} KB"
