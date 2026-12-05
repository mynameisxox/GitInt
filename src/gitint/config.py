from __future__ import annotations

import os
import tomllib
from dataclasses import dataclass
from pathlib import Path

CONFIG_PATH = Path(os.environ.get("GITINT_CONFIG",
                   Path.home() / ".config" / "gitint" / "config.toml"))


@dataclass
class Config:
    large_repo_mb: int = 500
    # Requests Consensus makes at once; raise it if your DNS resolver keeps up.
    consensus_requests: int = 20
    cache_dir: Path = Path.home() / ".cache" / "gitint"
    github_token: str | None = None
    # How far analyses dig: fast, standard or deep (see depth.py).
    depth: str = "standard"

    @classmethod
    def load(cls) -> "Config":
        cfg = cls()
        if CONFIG_PATH.exists():
            data = tomllib.loads(CONFIG_PATH.read_text())
            if "large_repo_mb" in data:
                cfg.large_repo_mb = data["large_repo_mb"]
            if "consensus_requests" in data:
                cfg.consensus_requests = int(data["consensus_requests"])
            if "cache_dir" in data:
                cfg.cache_dir = Path(data["cache_dir"]).expanduser()
            if data.get("depth") in ("fast", "standard", "deep"):
                cfg.depth = data["depth"]
        cfg.github_token = _resolve_token()
        return cfg


def _resolve_token() -> str | None:
    for var in ("GITINT_GITHUB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"):
        token = os.environ.get(var)
        if token:
            return token.strip()
    import shutil
    import subprocess
    if shutil.which("gh"):
        try:
            out = subprocess.run(["gh", "auth", "token"], capture_output=True,
                                 text=True, timeout=5)
            if out.returncode == 0 and out.stdout.strip():
                return out.stdout.strip()
        except Exception:
            pass
    return None
