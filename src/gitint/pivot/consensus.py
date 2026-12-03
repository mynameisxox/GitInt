from __future__ import annotations

import json
import os
import subprocess
import threading
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path

from ..models import EntityType, Run, Source

_ENV = {**os.environ, "CONSENSUS_NO_UPDATE_CHECK": "1", "CONSENSUS_AUTO_UPDATE": "0"}

# Consensus checks thousands of sites, each on its own host, so each request
# starts with a DNS lookup. Its default, 100 requests at once, is more than a
# home resolver answers: on a test run half the checks (GitHub, TikTok,
# Telegram…) failed on DNS and 11 accounts were found; at 20, 27 were. So each
# run goes at a pace the resolver keeps up with (config: consensus_requests).
REQUESTS = 20

# Two depths. Fast: Consensus's --fast, the 300 most common sites, about 20 s.
# Deep: every check it has (about 9,400 sites and modules), about 6 minutes.
# Fast searches can run side by side; a deep one runs alone.
FAST_AT_ONCE = 3


class _Slots:
    """Fast searches take one slot each, a deep search takes them all."""

    def __init__(self, count: int):
        self.count, self.free = count, count
        self.cv = threading.Condition()

    @contextmanager
    def take(self, n: int):
        n = min(n, self.count)
        with self.cv:
            self.cv.wait_for(lambda: self.free >= n)
            self.free -= n
        try:
            yield
        finally:
            with self.cv:
                self.free += n
                self.cv.notify_all()


_SLOTS = _Slots(FAST_AT_ONCE)


def _mode(target: str) -> str:
    return "email" if "@" in target else "user"


@dataclass
class PivotResult:
    target: str
    mode: str
    ok: bool
    accounts: list[dict] = field(default_factory=list)
    deep: bool = False
    error_tail: str = ""


def run_consensus_cmd(target: str, binary: str, out_dir: Path, live: bool = False,
                      requests: int = REQUESTS, deep: bool = False) -> PivotResult:
    """Run Consensus on one target and read the accounts it found.

    Thread-safe: it does not touch the Run, and runs wait for their turn (see
    FAST_AT_ONCE). Register the result with `record_pivot` on the main thread.
    """
    mode = _mode(target)
    safe = target.replace("@", "_at_").replace("/", "_")
    out_dir.mkdir(parents=True, exist_ok=True)
    data = out_dir / f"consensus-{mode}-{safe}.json"
    log = out_dir / f"consensus-{mode}-{safe}.log"
    cmd = [binary, mode, target, "-o", str(data), "-c", str(max(1, requests))]
    if not deep:
        cmd.append("--fast")

    with _SLOTS.take(FAST_AT_ONCE if deep else 1):
        if live:
            proc = subprocess.run(cmd, env=_ENV, check=False)
        else:
            with log.open("w") as fh:
                proc = subprocess.run([*cmd, "-q"], stdout=fh, stderr=subprocess.STDOUT,
                                      env=_ENV, check=False)

    result = PivotResult(target, mode, ok=proc.returncode == 0 and data.exists(), deep=deep)
    if not result.ok:
        if log.exists():
            result.error_tail = "\n".join(log.read_text(errors="replace").splitlines()[-10:])
        return result

    result.accounts = _found_accounts(data)
    return result


def _found_accounts(path: Path) -> list[dict]:
    try:
        findings = json.loads(path.read_text()).get("findings") or []
    except (OSError, json.JSONDecodeError):
        return []
    accounts = []
    for f in findings:
        if f.get("status") != "found" or not f.get("url"):
            continue
        profile = {k: v for k, v in (f.get("extra") or {}).items()
                   if not k.startswith("_") and v not in (None, "", [], {})}
        accounts.append({
            "site": f.get("site"), "url": f.get("url"), "category": f.get("category"),
            "confidence": f.get("confidence"), "profile": profile,
        })
    return accounts


def record_pivot(run: Run, result: PivotResult) -> None:
    etype = EntityType.EMAIL if result.mode == "email" else EntityType.USERNAME
    # The search's depth, so the web view can offer a deep one after a fast one.
    depth = ("deep" if result.deep else "fast") if result.ok else ""
    target = run.upsert(etype, result.target,
                        source=Source(kind="pivot", ref="consensus", detail=depth))
    for acc in result.accounts:
        account = run.upsert(EntityType.ACCOUNT, acc["url"], attrs=acc,
                             source=Source(kind="pivot", ref="consensus",
                                           detail=result.target))
        run.link(target, account, "account")
