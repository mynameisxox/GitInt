"""Signing keys across the whole session: the same key under two identities
links them, whichever repos they were seen in; a key listed on an analyzed
account's profile ties whoever signs with it to that account.

A repo's own analysis already links the identities signing with one key in
it (collect/repo.py). This adds what only the session as a whole shows, from
what its pages hold: no request is made.
"""
from __future__ import annotations

import base64
import hashlib
from dataclasses import dataclass

from .models import EntityType, Run, entity_id


@dataclass(frozen=True)
class Holder:
    """Someone a key belongs to: an identity that signed with it, or an
    account whose profile lists it."""
    eid: str  # its person entity
    label: str
    login: str | None
    where: str  # the repo it signed in, or "profile"
    short: str  # the key, short
    # An identity several people commit as (an agent, a bot, a CI): its
    # signatures say who used it, not that it is them.
    shared: bool = False


@dataclass(frozen=True)
class KeyLink:
    a: Holder
    b: Holder
    kind: str  # "accounts": two GitHub accounts; "profile": an identity signs with an account's
    # listed key; "shared": the same key otherwise


def ssh_fingerprint(b64: str) -> str | None:
    """"SHA256:…" as ssh-keygen prints it, for a public key's base64 part."""
    try:
        blob = base64.b64decode(b64)
    except ValueError:
        return None
    return "SHA256:" + base64.b64encode(hashlib.sha256(blob).digest()).decode().rstrip("=")


def _index(pages) -> dict[str, list[Holder]]:
    """Key ("gpg:<id>" or "ssh:<fingerprint>") -> its holders, from every page."""
    index: dict[str, list[Holder]] = {}

    def add(key: str, holder: Holder) -> None:
        holders = index.setdefault(key, [])
        if all(h.eid != holder.eid for h in holders):
            holders.append(holder)

    for page in pages:
        run: Run = page.run
        emails: dict[str, list] = {}
        for edge in list(run.edges):
            if edge.rel == "email" and edge.dst in run.entities:
                emails.setdefault(edge.src, []).append(run.entities[edge.dst].attrs)
        for e in list(run.entities.values()):
            if e.type is not EntityType.PERSON:
                continue
            a = e.attrs
            login = a.get("login") or None
            own = emails.get(e.id) or []
            shared = bool(own) and all(x.get("bot") or x.get("example") for x in own)
            for k in a.get("signing_keys") or []:
                key = f"{k.get('kind')}:{str(k.get('id') or '').upper() if k.get('kind') == 'gpg' else k.get('id')}"
                add(key, Holder(e.id, e.value, login, page.name, str(k.get("short") or ""), shared))
            listed = a.get("profile_keys") or {}
            for gid in listed.get("gpg") or []:
                add(f"gpg:{gid.upper()}", Holder(e.id, e.value, login, "profile", gid[-8:]))
            for b64 in [*(listed.get("ssh") or []), *(listed.get("ssh_auth") or [])]:
                fp = ssh_fingerprint(b64)
                if fp:
                    add(f"ssh:{fp}", Holder(e.id, e.value, login, "profile", fp[7:15]))
    return index


def key_links(pages) -> list[KeyLink]:
    """Every pair of distinct holders of one key, in the session."""
    links: list[KeyLink] = []
    seen: set[tuple[str, str]] = set()
    for holders in _index(pages).values():
        for i, a in enumerate(holders):
            for b in holders[i + 1:]:
                pair = tuple(sorted((a.eid, b.eid)))
                if pair in seen:
                    continue
                seen.add(pair)
                la, lb = (a.login or "").lower(), (b.login or "").lower()
                if a.shared or b.shared:
                    kind = "shared"
                elif la and lb and la != lb:
                    kind = "accounts"
                elif "profile" in (a.where, b.where) and (la or lb) and not (la and lb):
                    kind = "profile"
                else:
                    kind = "shared"
                links.append(KeyLink(a, b, kind))
    return links


def apply(graph: Run, pages) -> None:
    """Draw the session's key links on its merged graph: the links between the
    cards, and on each card who else signs with its key (attrs added to the
    graph's copies only)."""
    for link in key_links(pages):
        a, b = graph.entities.get(link.a.eid), graph.entities.get(link.b.eid)
        if a is None or b is None or a is b:
            continue
        graph.link(a, b, "same_key" if link.kind == "accounts" else "shares_key")
        if link.kind == "accounts":
            for this, other in ((a, link.b), (b, link.a)):
                notes = list(this.attrs.get("same_key_as") or [])
                if all(n.get("label") != other.label for n in notes):
                    notes.append({"label": other.label, "login": other.login, "key": other.short})
                this.attrs["same_key_as"] = notes
        elif link.kind == "profile":
            # The identity with no account signs with the account's listed key.
            identity, account = (a, link.b) if not link.a.login else (b, link.a)
            notes = list(identity.attrs.get("key_of") or [])
            if all(n.get("login") != account.login for n in notes):
                notes.append({"login": account.login, "key": account.short})
            identity.attrs["key_of"] = notes


def links_of(pages, run: Run) -> list[tuple[Holder, Holder, str]]:
    """The session's key links that involve one of `run`'s people and someone
    seen elsewhere: (theirs, the other, kind), for the terminal."""
    mine = {e.id for e in run.entities.values() if e.type is EntityType.PERSON}
    out = []
    for link in key_links(pages):
        for this, other in ((link.a, link.b), (link.b, link.a)):
            if this.eid in mine and other.eid not in mine:
                out.append((this, other, link.kind))
    return out


def person_id(label: str) -> str:
    return entity_id(EntityType.PERSON, label)
