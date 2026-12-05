from __future__ import annotations

import hashlib
import json
import subprocess
from pathlib import Path

from ..github.links import source_url
from ..models import EntityType, Run, Source


def scan_secrets(run: Run, repo_path: Path, repo_value: str,
                 trufflehog: str | None, gitleaks: str | None,
                 verify: bool = False, on_step=None, entity=None, link=source_url) -> int:
    """Secrets anywhere in a bare clone's history, each linked to `entity` (by
    default the repo `repo_value`), its source page given by `link`."""
    def step(msg: str) -> None:
        if on_step:
            on_step(msg)

    found = 0
    repo_entity = entity or run.entities.get(f"repo:{repo_value.lower()}")
    if trufflehog:
        step("trufflehog" + (" (verifying keys against providers, slower)"
                             if verify else "") + "…")
        found += _trufflehog(run, repo_path, repo_entity, repo_value, trufflehog, verify, link)
    if gitleaks:
        step("gitleaks…")
        found += _gitleaks(run, repo_path, repo_entity, repo_value, gitleaks, link)
    return found


def fingerprint(secret: str) -> str:
    return hashlib.sha256(secret.strip().encode()).hexdigest()[:16]


def prefix(secret: str, masked: str = "") -> str:
    """The start of a secret, enough to recognize it without printing it whole."""
    secret = secret.strip()
    if secret.startswith("-----BEGIN"):
        return secret.splitlines()[0].strip("- ").removeprefix("BEGIN ")
    if "://" in secret and masked:
        return masked
    secret = " ".join(secret.split())
    if not secret:
        return ""
    shown = min(8, max(3, len(secret) // 2))
    return secret[:shown] + ("…" if len(secret) > shown else "")


def _add(run: Run, repo_entity, value: str, attrs: dict, source: Source) -> None:
    entity = run.upsert(EntityType.SECRET, value, attrs=attrs, source=source)
    if repo_entity:
        run.link(repo_entity, entity, "secret")


def _trufflehog(run: Run, repo_path: Path, repo_entity, repo: str, binary: str,
                verify: bool, link=source_url) -> int:
    args = [binary, "git", f"file://{repo_path}", "--bare", "--json", "--no-update"]
    args.append("--results=verified,unknown" if verify else "--no-verification")
    proc = subprocess.run(args, capture_output=True, text=True, errors="replace")
    count = 0
    for line in proc.stdout.splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            r = json.loads(line)
        except json.JSONDecodeError:
            continue
        meta = (r.get("SourceMetadata") or {}).get("Data", {}).get("Git", {})
        detector = r.get("DetectorName", "unknown")
        raw = str(r.get("Raw") or r.get("RawV2") or r.get("Redacted") or "")
        fp = fingerprint(raw)
        value = (f"trufflehog:{detector}:{meta.get('commit', '')}:{meta.get('file', '')}:"
                 f"{meta.get('line', '')}:{fp}")
        _add(run, repo_entity, value, {
            "engine": "trufflehog", "detector": detector, "repo": repo,
            "secret_prefix": prefix(raw, str(r.get("Redacted") or "")), "fingerprint": fp,
            "file": meta.get("file"), "commit": meta.get("commit"),
            "email": meta.get("email"), "verified": r.get("Verified") if verify else None,
            "line": meta.get("line"),
            "url": link(repo, meta.get("commit"), meta.get("file"), meta.get("line")),
        }, Source(kind="secret_scan", ref=meta.get("commit", ""),
                  detail=meta.get("file", "")))
        count += 1
    return count


def _gitleaks(run: Run, repo_path: Path, repo_entity, repo: str, binary: str,
              link=source_url) -> int:
    args = [binary, "git", str(repo_path), "--report-format=json",
            "--report-path=-", "--log-opts=--all",
            "--no-banner", "--exit-code=0"]
    proc = subprocess.run(args, capture_output=True, text=True, errors="replace")
    try:
        findings = json.loads(proc.stdout or "[]")
    except json.JSONDecodeError:
        return 0
    count = 0
    for f in findings:
        raw = str(f.get("Secret") or f.get("Match") or "")
        fp = fingerprint(raw)
        value = (f"gitleaks:{f.get('RuleID')}:{f.get('Commit')}:{f.get('File')}:"
                 f"{f.get('StartLine')}:{fp}")
        _add(run, repo_entity, value, {
            "engine": "gitleaks", "rule": f.get("RuleID"), "repo": repo,
            "secret_prefix": prefix(raw), "fingerprint": fp, "file": f.get("File"),
            "commit": f.get("Commit"), "email": f.get("Email"),
            "verified": None, "line": f.get("StartLine"),
            "url": link(repo, f.get("Commit"), f.get("File"), f.get("StartLine")),
        }, Source(kind="secret_scan", ref=str(f.get("Commit", "")),
                  detail=str(f.get("File", ""))))
        count += 1
    return count


def group_findings(secrets: list) -> list[list]:
    """Union of findings sharing the same key (fingerprint) or the exact same place."""
    parent = list(range(len(secrets)))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    seen: dict[tuple, int] = {}
    for i, s in enumerate(secrets):
        a = s.attrs
        keys = [("fp", a.get("fingerprint") or s.value)]
        if a.get("commit") and a.get("file"):
            keys.append(("at", a["commit"], a["file"], a.get("line")))
        for key in keys:
            if key in seen:
                parent[find(i)] = find(seen[key])
            else:
                seen[key] = i
    groups: dict[int, list] = {}
    for i, s in enumerate(secrets):
        groups.setdefault(find(i), []).append(s)
    return list(groups.values())
