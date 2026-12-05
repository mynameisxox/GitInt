from __future__ import annotations

import re
from dataclasses import dataclass

EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_NOREPLY_RE = re.compile(r"^(?:(\d+)\+)?([^@]+)@users\.noreply\.github\.com$", re.I)

# Placeholder domains. Not email.com: a real mail provider (mail.com's family).
EXAMPLE_DOMAINS = {"example.com", "example.org", "example.net",
                   "domain.com", "test.com", "localhost"}
EXAMPLE_TLDS = {".test", ".invalid", ".local", ".example"}
BOT_LOCALPARTS = {"noreply", "no-reply", "donotreply"}
BOT_MARKERS = ("[bot]", "dependabot", "github-actions", "renovate")


@dataclass
class EmailInfo:
    email: str
    noreply_login: str | None = None
    # The account's numeric id, in "<id>+<login>@users.noreply.github.com": it
    # stays when the account is renamed, the login in the address does not.
    noreply_id: int | None = None
    is_noreply: bool = False
    is_bot: bool = False
    is_example: bool = False

    @property
    def usable(self) -> bool:
        return not (self.is_noreply or self.is_bot or self.is_example)


def classify(email: str) -> EmailInfo:
    email = email.strip().lower()
    info = EmailInfo(email=email)
    local, _, domain = email.partition("@")

    m = _NOREPLY_RE.match(email)
    if m:
        info.is_noreply = True
        info.noreply_login = m.group(2)
        info.noreply_id = int(m.group(1)) if m.group(1) else None
        return info

    if local in BOT_LOCALPARTS or any(b in email for b in BOT_MARKERS):
        info.is_bot = True
    if domain in EXAMPLE_DOMAINS or any(domain.endswith(t) for t in EXAMPLE_TLDS):
        info.is_example = True
    return info


def extract(text: str) -> list[EmailInfo]:
    out: dict[str, EmailInfo] = {}
    for raw in EMAIL_RE.findall(text or ""):
        info = classify(raw)
        out.setdefault(info.email, info)
    return list(out.values())
