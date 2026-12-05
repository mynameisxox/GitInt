"""Which key signed each commit, read from the commit objects themselves (no gpg
needed): a GPG signature names its key's id, an SSH one carries the public key.

The same key signing under two names or addresses is one person; a key listed
on a GitHub account ties the commits to that account.
"""
from __future__ import annotations

import base64
import hashlib
import struct
import subprocess
from dataclasses import dataclass
from pathlib import Path

# GitHub signs the commits made on github.com (web edits, merges) with its own
# keys: they say nothing about who wrote them.
GITHUB_KEYS = {"4AEE18F83AFDEB23", "B5690EEEBB952194"}


@dataclass(frozen=True)
class SigningKey:
    kind: str  # "gpg" or "ssh"
    id: str  # GPG: the 16-hex key id; SSH: "SHA256:..." as ssh-keygen prints it
    public: str = ""  # SSH: "<type> <base64>", as in authorized_keys

    @property
    def short(self) -> str:
        return self.id[-8:] if self.kind == "gpg" else self.id.removeprefix("SHA256:")[:8]


def commit_signers(repo_path: Path) -> dict[str, SigningKey]:
    """Commit sha -> the key that signed it, for every signed commit on every ref."""
    proc = subprocess.run(["git", "-C", str(repo_path), "rev-list", "--all", "--header"],
                          capture_output=True, errors="replace", text=True)
    out: dict[str, SigningKey] = {}
    for raw in proc.stdout.split("\x00"):
        raw = raw.lstrip("\n")
        if not raw or "\ngpgsig" not in raw:
            continue
        sha, _, rest = raw.partition("\n")
        committer = next((l for l in rest.splitlines() if l.startswith("committer ")), "")
        if "<noreply@github.com>" in committer:
            continue
        key = _key(_signature_block(rest))
        if key and key.id not in GITHUB_KEYS:
            out[sha.strip()] = key
    return out


def _signature_block(headers: str) -> str:
    lines, inside = [], False
    for line in headers.split("\n"):
        if line.startswith("gpgsig ") or line.startswith("gpgsig-sha256 "):
            inside = True
            lines.append(line.split(" ", 1)[1])
        elif inside and line.startswith(" "):
            lines.append(line[1:])
        elif inside:
            break
    return "\n".join(lines)


def _armored_body(block: str) -> bytes:
    body = []
    for line in block.splitlines():
        line = line.strip()
        if not line or line.startswith("-----") or ":" in line or line.startswith("="):
            continue
        body.append(line)
    try:
        return base64.b64decode("".join(body))
    except ValueError:
        return b""


def _key(block: str) -> SigningKey | None:
    if "BEGIN SSH SIGNATURE" in block:
        return _ssh_key(_armored_body(block))
    if "BEGIN PGP SIGNATURE" in block:
        key_id = _pgp_issuer(_armored_body(block))
        return SigningKey("gpg", key_id) if key_id else None
    return None


def _ssh_key(blob: bytes) -> SigningKey | None:
    """SSHSIG: magic, version, then the signer's public key in wire format."""
    if not blob.startswith(b"SSHSIG") or len(blob) < 14:
        return None
    (n,) = struct.unpack(">I", blob[10:14])
    public = blob[14:14 + n]
    if len(public) != n or n < 4:
        return None
    (tn,) = struct.unpack(">I", public[:4])
    key_type = public[4:4 + tn].decode(errors="replace")
    digest = base64.b64encode(hashlib.sha256(public).digest()).decode().rstrip("=")
    return SigningKey("ssh", f"SHA256:{digest}", f"{key_type} {base64.b64encode(public).decode()}")


def _pgp_issuer(data: bytes) -> str | None:
    """The issuer of an OpenPGP signature packet: its fingerprint subpacket (33)
    or its key id subpacket (16), hashed area first."""
    if not data:
        return None
    tag = data[0]
    if not tag & 0x80:
        return None
    if tag & 0x40:  # new format: length follows
        first = data[1]
        if first < 192:
            start = 2
        elif first < 224:
            start = 3
        elif first == 255:
            start = 6
        else:
            return None
    else:  # old format: length type in the low two bits
        start = 1 + {0: 1, 1: 2, 2: 4}.get(tag & 0x03, 0)
    body = data[start:]
    if len(body) < 6 or body[0] not in (4, 5, 6):
        return None
    version = body[0]
    wide = version == 6  # v6 subpacket areas have 4-byte lengths
    pos, found = 4, None
    for _ in range(2):  # hashed, then unhashed subpackets
        size_len = 4 if wide else 2
        if pos + size_len > len(body):
            break
        size = int.from_bytes(body[pos:pos + size_len], "big")
        pos += size_len
        found = found or _issuer_in(body[pos:pos + size])
        pos += size
    return found


def _issuer_in(area: bytes) -> str | None:
    i, key_id = 0, None
    while i < len(area):
        first = area[i]
        if first < 192:
            length, i = first, i + 1
        elif first < 255:
            if i + 1 >= len(area):
                break
            length, i = ((first - 192) << 8) + area[i + 1] + 192, i + 2
        else:
            length, i = int.from_bytes(area[i + 1:i + 5], "big"), i + 5
        if length == 0 or i + length > len(area):
            break
        kind, value = area[i] & 0x7F, area[i + 1:i + length]
        if kind == 33 and len(value) > 1:  # issuer fingerprint: version, then fingerprint
            fingerprint = value[1:].hex().upper()
            # v4: the key id is the fingerprint's last 8 bytes; v5/v6: its first 8.
            return fingerprint[-16:] if value[0] == 4 else fingerprint[:16]
        if kind == 16 and len(value) == 8:
            key_id = value.hex().upper()
        i += length
    return key_id
