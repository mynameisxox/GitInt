"""Export of an exploration session as linked Markdown notes (Obsidian and Third
Eye compatible) plus the raw graph in graph.json."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

from .models import Entity, EntityType, Run
from .scan.secrets import group_findings


def utc(offset: str) -> str:
    """+05:30 -> UTC+5:30, -03:00 -> UTC-3, +00:00 -> UTC."""
    sign, hours, minutes = offset[0], int(offset[1:3]), offset[4:6]
    if hours == 0 and minutes == "00":
        return "UTC"
    return f"UTC{sign}{hours}" + (f":{minutes}" if minutes != "00" else "")


@dataclass
class Session:
    """Every page visited during one GitInt run, in order."""
    pages: list[tuple[str, str, Run]] = field(default_factory=list)
    started: datetime = field(default_factory=datetime.now)

    def add(self, kind: str, name: str, run: Run) -> None:
        if not any(r is run for _, _, r in self.pages):
            self.pages.append((kind, name, run))

    def merged(self) -> Run:
        graph = Run(target="session", kind="session")
        for _, _, run in self.pages:
            for e in run.entities.values():
                entity = graph.upsert(e.type, e.value, attrs=e.attrs)
                for source in e.sources:
                    entity.add_source(source)
            for edge in run.edges:
                if edge.src in graph.entities and edge.dst in graph.entities:
                    graph.link(graph.entities[edge.src], graph.entities[edge.dst], edge.rel)
        return graph

    def contributions(self) -> list[dict]:
        """Per repo and contributor stats (they would collide in the merged graph)."""
        out = []
        for kind, name, run in self.pages:
            if kind != "repo":
                continue
            for edge in run.edges:
                if edge.rel != "contributor":
                    continue
                p = run.entities.get(edge.dst)
                if p is None:
                    continue
                out.append({"repo": name, "person": p.id, "commits": p.attrs.get("commit_count"),
                            "timezones": p.attrs.get("timezones") or {},
                            "roles": p.attrs.get("roles") or [],
                            "first_commit": p.attrs.get("first_commit"),
                            "last_commit": p.attrs.get("last_commit")})
        return out


SESSION = Session()

_UNSAFE = re.compile(r'[\\/:*?"<>|#^\[\]]')


def _safe(name: str) -> str:
    """A path segment Obsidian and every OS accept."""
    name = re.sub(r"[\u0000-\u001f]", "", _UNSAFE.sub(" ", name))
    name = re.sub(r"\s+", " ", name).strip().lstrip(".")
    return name[:120].strip() or "untitled"


def _text(value) -> str:
    """Free text (bios, descriptions) without accidental tags or links."""
    text = " ".join(str(value).split())
    return text.replace("#", "\\#").replace("[[", "\\[\\[")


def _yaml(value) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    return json.dumps(str(value), ensure_ascii=False)


class _Notes:
    def __init__(self, graph: Run, contributions: list[dict]):
        self.g = graph
        self.contrib = contributions
        self.paths: dict[str, str] = {}
        self._assign_paths()

    # ---- paths and links ----

    def _assign_paths(self) -> None:
        taken: set[str] = set()

        def claim(eid: str, path: str) -> None:
            base, n = path, 2
            while path.lower() in taken:
                path = f"{base} {n}"
                n += 1
            taken.add(path.lower())
            self.paths[eid] = path

        for e in self.g.entities.values():
            if e.type is EntityType.ORG:
                claim(e.id, f"orgs/{_safe(e.value)}")
            elif e.type is EntityType.PERSON and e.attrs.get("login"):
                claim(e.id, f"users/{_safe(e.attrs['login'])}")
        for e in self.g.entities.values():
            if e.type is EntityType.PERSON and not e.attrs.get("login"):
                emails = self.out(e, "email")
                if emails and all(not self._worth_a_note(em) for em in emails):
                    continue  # GitHub's web-flow committer, bots
                claim(e.id, f"people/{_safe(e.value)}")
            elif e.type is EntityType.REPO:
                owner, _, name = e.value.partition("/")
                claim(e.id, f"repos/{_safe(owner)}/{_safe(name)}")
            elif e.type is EntityType.EMAIL and self._worth_a_note(e):
                claim(e.id, f"emails/{_safe(e.value)}")

    def _worth_a_note(self, email: Entity) -> bool:
        return not (email.attrs.get("bot") or email.attrs.get("example"))

    def link(self, e: Entity, label: str | None = None) -> str:
        label = (label or self.label(e)).replace("|", "/").replace("]", ")")
        if e.id in self.paths:
            return f"[[{self.paths[e.id]}|{label}]]"
        if e.type is EntityType.USERNAME:
            # A GitHub account we did not explore: a link to the note it would get.
            return f"[[users/{_safe(e.value)}|{label}]]"
        return label

    def label(self, e: Entity) -> str:
        if e.type is EntityType.PERSON:
            return e.attrs.get("login") or (e.attrs.get("names") or [e.value])[0]
        return e.value

    def out(self, e: Entity, rel: str) -> list[Entity]:
        return [self.g.entities[x.dst] for x in self.g.edges
                if x.src == e.id and x.rel == rel and x.dst in self.g.entities]

    def into(self, e: Entity, rel: str) -> list[Entity]:
        return [self.g.entities[x.src] for x in self.g.edges
                if x.dst == e.id and x.rel == rel and x.src in self.g.entities]

    def account_of(self, login: str) -> Entity | None:
        """The person or org note for a GitHub login, if we have one."""
        for t in (EntityType.PERSON, EntityType.ORG):
            e = self.g.entities.get(f"{t.value}:{login.lower()}")
            if e is not None:
                return e
        return None

    def account_link(self, login: str, org: bool = False) -> str:
        e = self.account_of(login)
        if e is not None:
            return self.link(e, login)
        return f"[[{'orgs' if org else 'users'}/{_safe(login)}|{login}]]"

    # ---- rendering ----

    @staticmethod
    def frontmatter(props: dict, tags: list[str]) -> list[str]:
        lines = ["---"]
        for key, value in props.items():
            if value in (None, "", [], {}):
                continue
            lines.append(f"{key}: {_yaml(value)}")
        lines += ["tags:"] + [f"  - {t}" for t in tags] + ["---", ""]
        return lines

    def note(self, e: Entity) -> str:
        return {EntityType.PERSON: self.person_note, EntityType.ORG: self.org_note,
                EntityType.REPO: self.repo_note, EntityType.EMAIL: self.email_note}[e.type](e)

    def _accounts(self, targets: list[Entity]) -> list[str]:
        rows = []
        for t in targets:
            for acc in self.out(t, "account"):
                a = acc.attrs
                conf = a.get("confidence")
                found = "profile" if _is_profile(a.get("url", "")) else "account exists"
                rows.append(f"| {_cell(t.value)} | {_cell(a.get('site'))} | "
                            f"{f'{conf:.0%}' if isinstance(conf, (int, float)) else ''} | {found} | "
                            f"[{_cell(a.get('url'))}]({a.get('url')}) |")
        if not rows:
            return []
        return ["## Accounts found by Consensus", "",
                "| Target | Site | Confidence | Found | Link |", "|---|---|---|---|---|",
                *rows, ""]

    def _repo_lines(self, repos: list[Entity]) -> list[str]:
        lines = []
        for r in sorted(repos, key=lambda r: r.attrs.get("pushed_at") or "", reverse=True):
            bits = [b for b in (r.attrs.get("language"),
                                f"★ {r.attrs['stars']:,}" if r.attrs.get("stars") else None,
                                "fork" if r.attrs.get("fork") else None) if b]
            desc = f" — {_text(r.attrs['description'])}" if r.attrs.get("description") else ""
            lines.append(f"- {self.link(r)}{' (' + ', '.join(bits) + ')' if bits else ''}{desc}")
        return lines

    def _contributes(self, person: Entity) -> list[str]:
        lines = []
        for c in self.contrib:
            if c["person"] != person.id:
                continue
            repo = self.g.entities.get(f"repo:{c['repo'].lower()}")
            roles = "".join(f" ({r})" for r in c["roles"])
            tz = ", ".join(f"{utc(k)} ({v})" for k, v in c["timezones"].items())
            lines.append(f"- {self.link(repo) if repo else c['repo']}{roles} — "
                         f"{c['commits']} commit{'s' if c['commits'] != 1 else ''}"
                         f"{' · ' + tz if tz else ''}")
        return lines

    def _emails(self, owner: Entity) -> list[str]:
        lines = []
        for em in self.out(owner, "email"):
            names = {"profile": "public profile", "gpg_key": "GPG key", "commit": "commits"}
            origin = sorted({names[s.kind] for s in em.sources if s.kind in names})
            note = " · noreply" if em.attrs.get("noreply") else ""
            lines.append(f"- {self.link(em)} — {', '.join(origin)}{note}")
        return lines

    def person_note(self, p: Entity) -> str:
        a = p.attrs
        login = a.get("login")
        title = login or self.label(p)
        props = {"type": "github-user" if login else "person", "login": login,
                 "name": a.get("name") or ", ".join(a.get("names") or []) or None,
                 "url": a.get("url") or (f"https://github.com/{login}" if login else None),
                 "company": a.get("company"), "location": a.get("location"),
                 "blog": a.get("blog"), "twitter": a.get("twitter"),
                 "created": (a.get("created_at") or "")[:10], "followers": a.get("followers"),
                 "following": a.get("following"), "avatar": a.get("avatar_url")}
        lines = self.frontmatter(props, ["gitint", "gitint/user" if login else "gitint/person"])
        lines += [f"# {title}", ""]
        if login:
            lines += [f"[GitHub profile](https://github.com/{login})"
                      + (f" · {_text(a['name'])}" if a.get("name") else ""), ""]
        if a.get("bio"):
            lines += [f"> {_text(a['bio'])}", ""]
        for heading, body in (
            ("Emails", self._emails(p)),
            ("Organizations", [f"- {self.link(o)}" for o in self.out(p, "member_of")]),
            ("Contributes to", self._contributes(p)),
            ("Repositories", self._repo_lines(self.out(p, "owns"))),
        ):
            if body:
                lines += [f"## {heading}", "", *body, ""]
        for rel, heading, total in (("followed_by", "Followers", a.get("followers")),
                                    ("follows", "Following", a.get("following"))):
            people = self.out(p, rel)
            if people:
                more = f" (first {len(people)} of {total:,})" if total and total > len(people) else ""
                lines += [f"## {heading}{more}", "",
                          ", ".join(self.account_link(u.value) for u in people), ""]
        keys = self.out(p, "ssh_key")
        if keys or self.out(p, "gpg_key"):
            lines += ["## Keys", "", f"- GPG: {'yes' if self.out(p, 'gpg_key') else 'none'}",
                      f"- SSH: {len(keys) or 'none'}"]
            lines += [f"  - `{k.attrs.get('key') or k.value}`" for k in keys]
            lines.append("")
        handle = self.g.entities.get(f"username:{(login or '').lower()}")
        lines += self._accounts(self.out(p, "email") + ([handle] if handle else []))
        return "\n".join(lines)

    def org_note(self, o: Entity) -> str:
        a = o.attrs
        props = {"type": "github-org", "login": o.value, "name": a.get("name"),
                 "url": a.get("url"), "location": a.get("location"), "blog": a.get("blog"),
                 "email": a.get("public_email"), "twitter": a.get("twitter"),
                 "created": (a.get("created_at") or "")[:10], "followers": a.get("followers"),
                 "verified": a.get("verified"), "avatar": a.get("avatar_url")}
        lines = self.frontmatter(props, ["gitint", "gitint/org"])
        lines += [f"# {o.value}", "", f"[GitHub organization]({a.get('url')})"
                  + (f" · {_text(a['name'])}" if a.get("name") else ""), ""]
        if a.get("description"):
            lines += [f"> {_text(a['description'])}", ""]
        members = self.out(o, "member")
        users = self.into(o, "member_of")
        for heading, body in (
            ("Emails", self._emails(o)),
            ("Public members", [", ".join(self.account_link(m.value) for m in members)]
             if members else []),
            ("Known members", [f"- {self.link(u)}" for u in users]),
            ("Repositories", self._repo_lines(self.out(o, "owns"))),
        ):
            if body:
                lines += [f"## {heading}", "", *body, ""]
        handle = self.g.entities.get(f"username:{o.value.lower()}")
        lines += self._accounts(self.out(o, "email") + ([handle] if handle else []))
        return "\n".join(lines)

    def repo_note(self, r: Entity) -> str:
        a = r.attrs
        owner = a.get("owner") or r.value.split("/")[0]
        props = {"type": "github-repo", "repo": r.value, "url": a.get("url"), "owner": owner,
                 "language": a.get("language"), "stars": a.get("stars"),
                 "created": (a.get("created_at") or "")[:10],
                 "pushed": (a.get("pushed_at") or "")[:10], "fork": a.get("fork")}
        lines = self.frontmatter(props, ["gitint", "gitint/repo"])
        lines += [f"# {r.value}", "",
                  f"[On GitHub]({a.get('url') or 'https://github.com/' + r.value})"
                  f" · owner {self.account_link(owner, a.get('owner_type') == 'Organization')}", ""]
        if a.get("description"):
            lines += [f"> {_text(a['description'])}", ""]
        rows = [c for c in self.contrib if c["repo"].lower() == r.value.lower()]
        if rows:
            lines += ["## Contributors", ""]
            for c in sorted(rows, key=lambda c: ("owner" not in c["roles"],
                                                 "first commit" not in c["roles"],
                                                 -(c["commits"] or 0))):
                person = self.g.entities.get(c["person"])
                if person is None:
                    continue
                roles = "".join(f" ({x})" for x in c["roles"])
                emails = ", ".join(self.link(em) for em in self.out(person, "email"))
                tz = ", ".join(f"{utc(k)} ({v})" for k, v in c["timezones"].items())
                lines.append(f"- {self.link(person)}{roles} — {c['commits']} commit"
                             f"{'s' if c['commits'] != 1 else ''}"
                             f"{' · ' + tz if tz else ''}{' · ' + emails if emails else ''}")
            lines.append("")
        secrets = self.out(r, "secret") + self.out(r, "match")
        if secrets:
            lines += ["## Secrets and matches", ""]
            groups = group_findings(secrets)
            lines += [f"{len(groups)} distinct, {len(secrets)} findings.", ""]
            for g in groups:
                def uniq(*keys):
                    vals = []
                    for f in g:
                        v = next((f.attrs.get(k) for k in keys if f.attrs.get(k)), None)
                        if v and str(v) not in vals:
                            vals.append(str(v))
                    return vals
                shown = (uniq("secret_prefix") or uniq("match") or [""])[0].replace("`", "")
                places = sorted({(f.attrs.get("file") or "") + (f":{f.attrs['line']}"
                                 if f.attrs.get("line") else "") for f in g})
                sources = [f.attrs["url"] for f in g if f.attrs.get("url")]
                lines.append(f"- `{shown}` — {_text(', '.join(uniq('detector', 'rule', 'pattern')))}"
                             f" — found by {', '.join(uniq('engine', 'kind'))}")
                lines += [f"  - `{place}`" for place in places]
                if sources:
                    lines.append(f"  - [source]({sources[0]})")
            lines.append("")
        return "\n".join(lines)

    def email_note(self, em: Entity) -> str:
        a = em.attrs
        props = {"type": "email", "email": em.value, "noreply": bool(a.get("noreply"))}
        lines = self.frontmatter(props, ["gitint", "gitint/email"])
        lines += [f"# {em.value}", ""]
        owners = self.into(em, "email")
        if owners:
            lines += ["## Used by", "", *[f"- {self.link(o)}" for o in owners], ""]
        seen = sorted({s.ref for s in em.sources if s.kind == "commit" and s.ref})
        if seen:
            lines += ["## Seen in commits of", "",
                      *[f"- {self.link(self.g.entities[f'repo:{x.lower()}'])}"
                        if f"repo:{x.lower()}" in self.g.entities else f"- {x}" for x in seen], ""]
        if a.get("noreply"):
            lines += ["GitHub's private address: it hides the real email but names the "
                      "account.", ""]
        lines += self._accounts([em])
        return "\n".join(lines)


def _cell(value) -> str:
    return str(value or "").replace("|", "/").replace("\n", " ")


def _is_profile(url: str) -> bool:
    from urllib.parse import urlparse
    parsed = urlparse(url)
    path = parsed.path.strip("/").lower()
    return bool(path or parsed.query) and path not in (
        "login", "signin", "sign-in", "signup", "register", "account", "accounts")


def export_session(session: Session, dest: Path) -> dict:
    """Write one note per user, org, repo, contributor and email, an index, and
    graph.json. Returns counts per note type."""
    graph = session.merged()
    notes = _Notes(graph, session.contributions())
    dest.mkdir(parents=True, exist_ok=True)
    counts: dict[str, int] = {}
    for eid, rel in notes.paths.items():
        path = dest / f"{rel}.md"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(notes.note(graph.entities[eid]) + "\n", encoding="utf-8")
        folder = rel.split("/")[0]
        counts[folder] = counts.get(folder, 0) + 1

    stamp = session.started.strftime("%Y-%m-%d %H:%M")
    index = notes.frontmatter({"type": "gitint-export", "date": stamp},
                              ["gitint", "gitint/export"])
    index += ["# GitInt export", "", f"Exploration of {stamp}, in the order pages were visited:", ""]
    for kind, name, _ in session.pages:
        entity = graph.entities.get(f"{ {'user': 'person', 'org': 'org', 'repo': 'repo'}[kind]}"
                                    f":{name.lower()}")
        index.append(f"- {kind}: {notes.link(entity, name) if entity is not None else name}")
    index += ["", "## Notes", ""]
    index += [f"- {folder}: {n}" for folder, n in sorted(counts.items())]
    index += ["", "`graph.json` holds the raw graph: every entity, every link between them, "
                  "and where each fact came from.", ""]
    (dest / "GitInt export.md").write_text("\n".join(index), encoding="utf-8")

    data = graph.to_dict()
    data.update({"generator": "gitint", "exported_at": datetime.now().isoformat(timespec="seconds"),
                 "pages": [{"kind": k, "name": n} for k, n, _ in session.pages],
                 "contributions": session.contributions(),
                 "notes": {eid: f"{rel}.md" for eid, rel in notes.paths.items()}})
    (dest / "graph.json").write_text(json.dumps(data, indent=2, ensure_ascii=False),
                                     encoding="utf-8")
    return counts
