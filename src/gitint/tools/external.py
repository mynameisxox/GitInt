from __future__ import annotations

import hashlib
import io
import os
import platform
import shutil
import subprocess
import sys
import tarfile
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import IO

import httpx

TOOLS_DIR = Path(os.environ.get("GITINT_TOOLS_DIR",
                                Path.home() / ".local" / "share" / "gitint" / "tools"))
_WINDOWS = os.name == "nt"
_EXE = ".exe" if _WINDOWS else ""
_ARCH_ALIASES = {
    "x86_64": {"amd64", "x64"}, "amd64": {"amd64", "x64"},
    "arm64": {"arm64"}, "aarch64": {"arm64"},
}


class InstallError(RuntimeError):
    def __init__(self, message: str, log: Path):
        super().__init__(message)
        self.log = log

    @property
    def tail(self) -> str:
        if not self.log.exists():
            return ""
        return "\n".join(self.log.read_text(errors="replace").splitlines()[-15:])


@dataclass
class ExternalTool:
    name: str
    repo: str = ""
    package: str = ""

    @property
    def managed_path(self) -> Path:
        if self.package:
            scripts = "Scripts" if _WINDOWS else "bin"
            return TOOLS_DIR / self.name / scripts / f"{self.name}{_EXE}"
        return TOOLS_DIR / "bin" / f"{self.name}{_EXE}"

    def path(self) -> str | None:
        found = shutil.which(self.name)
        if found:
            return found
        return str(self.managed_path) if self.managed_path.exists() else None

    def describe_install(self) -> str:
        if self.package:
            return f"pip package {self.package}, in its own environment"
        return f"latest {self.repo} release, checksum verified"


TOOLS: dict[str, ExternalTool] = {
    "trufflehog": ExternalTool("trufflehog", repo="trufflesecurity/trufflehog"),
    "gitleaks": ExternalTool("gitleaks", repo="gitleaks/gitleaks"),
    "consensus": ExternalTool("consensus", package="consensus-osint[modules,pdf]"),
}


def install(tool: ExternalTool, token: str | None = None) -> str:
    log = TOOLS_DIR / "logs" / f"{tool.name}.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    with log.open("w") as fh:
        try:
            if tool.package:
                _install_python(tool, fh)
            else:
                _install_release(tool, fh, token)
        except (httpx.HTTPError, subprocess.CalledProcessError, OSError,
                tarfile.TarError, zipfile.BadZipFile, RuntimeError) as exc:
            fh.write(f"\nERROR: {exc}\n")
            raise InstallError(str(exc), log) from exc
    path = tool.path()
    if not path:
        raise InstallError(f"{tool.name} was not found after installing", log)
    return path


def _install_python(tool: ExternalTool, log: IO[str]) -> None:
    venv = TOOLS_DIR / tool.name
    python = venv / ("Scripts" if _WINDOWS else "bin") / f"python{_EXE}"
    run = dict(stdout=log, stderr=subprocess.STDOUT, check=True)
    subprocess.run([sys.executable, "-m", "venv", str(venv)], **run)
    subprocess.run([str(python), "-m", "pip", "install", "--upgrade", "pip"], **run)
    subprocess.run([str(python), "-m", "pip", "install", tool.package], **run)


def _install_release(tool: ExternalTool, log: IO[str], token: str | None) -> None:
    system = platform.system().lower()
    archs = _ARCH_ALIASES.get(platform.machine().lower(), {platform.machine().lower()})
    headers = {"User-Agent": "gitint", "Accept": "application/vnd.github+json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"

    with httpx.Client(headers=headers, timeout=120, follow_redirects=True) as client:
        release = client.get(f"https://api.github.com/repos/{tool.repo}/releases/latest")
        release.raise_for_status()
        assets = release.json().get("assets", [])
        asset = next((a for a in assets if _matches(a["name"], system, archs)), None)
        if asset is None:
            raise RuntimeError(f"no {tool.name} release for {system}/{platform.machine()}")
        log.write(f"Downloading {asset['browser_download_url']}\n")
        data = client.get(asset["browser_download_url"]).content

        checksums = next((a for a in assets if a["name"].endswith("checksums.txt")), None)
        if checksums is None:
            raise RuntimeError("release has no checksums file")
        expected = _expected_sha256(client.get(checksums["browser_download_url"]).text,
                                    asset["name"])
        actual = hashlib.sha256(data).hexdigest()
        if expected != actual:
            raise RuntimeError(f"checksum mismatch for {asset['name']}")
        log.write(f"sha256 OK {actual}\n")

    binary = f"{tool.name}{_EXE}"
    dest = tool.managed_path
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(_extract(asset["name"], data, binary))
    dest.chmod(0o755)
    log.write(f"Installed {dest}\n")


def _matches(name: str, system: str, archs: set[str]) -> bool:
    name = name.lower()
    return (f"_{system}_" in name and name.endswith((".tar.gz", ".zip"))
            and any(name.endswith((f"_{a}.tar.gz", f"_{a}.zip")) for a in archs))


def _expected_sha256(checksums: str, asset_name: str) -> str:
    for line in checksums.splitlines():
        parts = line.split()
        if len(parts) == 2 and parts[1].lstrip("*") == asset_name:
            return parts[0].lower()
    raise RuntimeError(f"{asset_name} is missing from the checksums file")


def _extract(archive_name: str, data: bytes, binary: str) -> bytes:
    if archive_name.endswith(".zip"):
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            name = next((n for n in zf.namelist() if Path(n).name == binary), None)
            if name:
                return zf.read(name)
    else:
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tf:
            member = next((m for m in tf.getmembers() if Path(m.name).name == binary), None)
            extracted = tf.extractfile(member) if member else None
            if extracted:
                return extracted.read()
    raise RuntimeError(f"{binary} not found in {archive_name}")
