from __future__ import annotations

from dataclasses import dataclass, field, asdict
from datetime import datetime, timezone
from enum import Enum


class EntityType(str, Enum):
    REPO = "repo"
    PERSON = "person"
    EMAIL = "email"
    USERNAME = "username"
    ORG = "org"
    GPG_KEY = "gpg_key"
    SSH_KEY = "ssh_key"
    SECRET = "secret"
    ACCOUNT = "account"
    GIST = "gist"


@dataclass
class Source:
    kind: str
    ref: str = ""
    detail: str = ""


@dataclass
class Entity:
    id: str
    type: EntityType
    value: str
    attrs: dict = field(default_factory=dict)
    sources: list[Source] = field(default_factory=list)

    def add_source(self, source: Source) -> None:
        key = (source.kind, source.ref, source.detail)
        seen = _index(self, "_source_keys", self.sources,
                      lambda s: (s.kind, s.ref, s.detail))
        if key in seen:
            return
        seen.add(key)
        self.sources.append(source)


@dataclass
class Edge:
    src: str
    dst: str
    rel: str


def _index(owner, name: str, items: list, key) -> set:
    """The keys of `items`, kept beside it so a duplicate check is a set lookup,
    not a scan. Rebuilt when the list is replaced or changed from outside (its
    length no longer matches)."""
    cached = owner.__dict__.get(name)
    if cached is None or cached[0] is not items or len(cached[1]) != len(items):
        cached = (items, {key(i) for i in items})
        owner.__dict__[name] = cached
    return cached[1]


def entity_id(type: EntityType, value: str) -> str:
    return f"{type.value}:{value.lower()}"


@dataclass
class Run:
    target: str
    kind: str
    created_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    entities: dict[str, Entity] = field(default_factory=dict)
    edges: list[Edge] = field(default_factory=list)
    meta: dict = field(default_factory=dict)

    def upsert(self, type: EntityType, value: str, attrs: dict | None = None,
               source: Source | None = None) -> Entity:
        eid = entity_id(type, value)
        entity = self.entities.get(eid)
        if entity is None:
            entity = Entity(id=eid, type=type, value=value)
            self.entities[eid] = entity
        if attrs:
            entity.attrs.update({k: v for k, v in attrs.items() if v is not None})
        if source:
            entity.add_source(source)
        return entity

    def limit(self, note: str) -> None:
        """Note what a cap left out, shown with the page: the run is not exhaustive."""
        notes = self.meta.setdefault("limits", [])
        if note not in notes:
            notes.append(note)

    def link(self, src: Entity, dst: Entity, rel: str) -> None:
        key = (src.id, dst.id, rel)
        seen = _index(self, "_edge_keys", self.edges, lambda e: (e.src, e.dst, e.rel))
        if key in seen:
            return
        seen.add(key)
        self.edges.append(Edge(src=src.id, dst=dst.id, rel=rel))

    def to_dict(self) -> dict:
        return {
            "target": self.target,
            "kind": self.kind,
            "created_at": self.created_at,
            "meta": self.meta,
            "entities": [asdict(e) for e in self.entities.values()],
            "edges": [asdict(e) for e in self.edges],
        }

    @classmethod
    def from_dict(cls, data: dict) -> "Run":
        run = cls(target=data["target"], kind=data["kind"],
                  created_at=data.get("created_at", ""), meta=data.get("meta", {}))
        for e in data.get("entities", []):
            entity = Entity(
                id=e["id"], type=EntityType(e["type"]), value=e["value"],
                attrs=e.get("attrs", {}),
                sources=[Source(**s) for s in e.get("sources", [])],
            )
            run.entities[entity.id] = entity
        run.edges = [Edge(**ed) for ed in data.get("edges", [])]
        return run
