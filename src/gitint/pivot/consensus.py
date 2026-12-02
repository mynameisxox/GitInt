from __future__ import annotations

import json
import os
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

from ..models import EntityType, Run, Source

_ENV = {**os.environ, "CONSENSUS_NO_UPDATE_CHECK": "1", "CONSENSUS_AUTO_UPDATE": "0"}


def _mode(target: str) -> str:
    return "email" if "@" in target else "user"


@dataclass
class PivotResult:
    target: str
    mode: str
    ok: bool
    accounts: list[dict] = field(default_factory=list)
    error_tail: str = ""


def run_consensus_cmd(target: str, binary: str, out_dir: Path,
                      live: bool = False) -> PivotResult:
    """Run Consensus on one target and read the accounts it found.

    Thread-safe: it does not touch the Run. Register the result with
    `record_pivot` on the main thread.
    """
    mode = _mode(target)
    safe = target.replace("@", "_at_").replace("/", "_")
    out_dir.mkdir(parents=True, exist_ok=True)
    data = out_dir / f"consensus-{mode}-{safe}.json"
    log = out_dir / f"consensus-{mode}-{safe}.log"
    cmd = [binary, mode, target, "-o", str(data)]

    if live:
        proc = subprocess.run(cmd, env=_ENV, check=False)
    else:
        with log.open("w") as fh:
            proc = subprocess.run([*cmd, "-q"], stdout=fh, stderr=subprocess.STDOUT,
                                  env=_ENV, check=False)

    result = PivotResult(target, mode, ok=proc.returncode == 0 and data.exists())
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
    target = run.upsert(etype, result.target, source=Source(kind="pivot", ref="consensus"))
    for acc in result.accounts:
        account = run.upsert(EntityType.ACCOUNT, acc["url"], attrs=acc,
                             source=Source(kind="pivot", ref="consensus",
                                           detail=result.target))
        run.link(target, account, "account")
