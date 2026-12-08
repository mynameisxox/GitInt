"""Local web view of the session: a graph of everything explored so far.

Security: the server runs tools on this machine, and any website open in the
browser can send requests to localhost. So it binds to 127.0.0.1 only, checks
the Host header (DNS rebinding), and the API needs the per-launch token, which
only travels in the URL fragment GitInt prints (never sent to the server by the
browser, never in logs). Consensus only runs on emails and usernames already in
the session, with a fixed argv; GitHub's commit search only on the emails of
its accounts; the starred repos only of the users opened as pages; analyses
only on accounts and repos already in it.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import mimetypes
import secrets
import threading
from dataclasses import asdict
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .. import saves
from ..models import EntityType
from ..session import Session, grep_problem, page_entity_id
from ..tools import external

STATIC = Path(__file__).parent / "static"
PORTS = range(7878, 7888)
_DROPPED_ATTRS = {"armored", "repo_activity"}  # GPG key blocks (large, not shown); per repo, in contributions
_MAX_BODY = 4096
_MAX_LAYOUT = 4 * 1024 * 1024  # the graph view's layout: every card moved, every zone
_CSP = ("default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; "
        "font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'")


def state(session: Session) -> dict:
    graph = session.merged()
    # Plain dicts, as asdict() would give, without its deep copy of every
    # entity: this runs on each poll of the page.
    entities = [{"id": e.id, "type": e.type, "value": e.value,
                 "attrs": {k: v for k, v in e.attrs.items() if k not in _DROPPED_ATTRS},
                 "sources": [{"kind": s.kind, "ref": s.ref, "detail": s.detail}
                             for s in e.sources]}
                for e in graph.entities.values() if e.type is not EntityType.GPG_KEY]
    with session.lock:
        jobs = {k: asdict(j) for k, j in session.jobs.items()}
        searches = {k: asdict(j) for k, j in session.searches.items()}
        starred = {k: asdict(j) for k, j in session.starred.items()}
        analyses = {k: asdict(a) for k, a in session.analyses.items()}
    return {
        "pages": [{"kind": p.kind, "name": p.name, "parent": p.parent,
                   "id": page_entity_id(p), "meta": _page_meta(p.run.meta)}
                  for p in list(session.pages)],
        "entities": entities,
        "edges": [{"src": e.src, "dst": e.dst, "rel": e.rel} for e in graph.edges],
        "contributions": session.contributions(),
        "jobs": jobs,
        "searches": searches,
        "starred": starred,
        "analyses": analyses,
        "analyze": session.config is not None,
        "depth": session.config.depth if session.config else None,
        "busy": session.busy,
        "consensus": bool(external.TOOLS["consensus"].path()),
        "save": {"name": session.save_name, "at": session.saved_at,
                 "unsaved": session.unsaved,
                 "suggested": session.save_name or saves.default_name(session)},
    }


def _page_meta(meta: dict) -> dict:
    keys = ("commits_scanned", "contributors", "clone_light", "secrets_scanned", "secrets_skipped",
            "secret_tools", "grep_matches", "depth", "limits")
    return {k: meta[k] for k in keys if k in meta}


class _Handler(BaseHTTPRequestHandler):
    server: "_Server"
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):  # keep the terminal clean
        pass

    # ---- helpers ----

    def _send(self, status: int, body: bytes = b"", ctype: str = "application/json",
              headers: dict | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", _CSP)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, status: int, data) -> None:
        self._send(status, json.dumps(data).encode(), headers={"Cache-Control": "no-store"})

    def _host_ok(self) -> bool:
        port = self.server.server_address[1]
        return self.headers.get("Host", "") in (f"127.0.0.1:{port}", f"localhost:{port}")

    def _token_ok(self) -> bool:
        return hmac.compare_digest(self.headers.get("X-GitInt-Token", ""), self.server.token)

    # ---- routes ----

    def do_GET(self):
        if not self._host_ok():
            return self._send(HTTPStatus.FORBIDDEN, b"bad host", "text/plain")
        path = self.path.split("?", 1)[0]
        if path == "/api/layout":
            if not self._token_ok():
                return self._json(HTTPStatus.UNAUTHORIZED, {"error": "bad token"})
            return self._json(HTTPStatus.OK, self.server.session.ui or {})
        if path == "/api/state":
            if not self._token_ok():
                return self._json(HTTPStatus.UNAUTHORIZED, {"error": "bad token"})
            body = json.dumps(state(self.server.session)).encode()
            etag = '"' + hashlib.sha1(body).hexdigest() + '"'
            if self.headers.get("If-None-Match") == etag:
                return self._send(HTTPStatus.NOT_MODIFIED, headers={"ETag": etag})
            return self._send(HTTPStatus.OK, body,
                              headers={"ETag": etag, "Cache-Control": "no-cache"})
        return self._static(path)

    do_HEAD = do_GET

    def do_POST(self):
        if not self._host_ok():
            return self._send(HTTPStatus.FORBIDDEN, b"bad host", "text/plain")
        if not self._token_ok():
            return self._json(HTTPStatus.UNAUTHORIZED, {"error": "bad token"})
        if self.path not in ("/api/consensus", "/api/github-search", "/api/starred", "/api/analyze",
                             "/api/grep", "/api/layout", "/api/save"):
            return self._json(HTTPStatus.NOT_FOUND, {"error": "not found"})
        limit = _MAX_LAYOUT if self.path == "/api/layout" else _MAX_BODY
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length > limit:
                self.close_connection = True  # its body is left unread
                return self._json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "too large"})
            body = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(body, dict):
                raise ValueError
            target = str(body.get("target") or "")
            kind = str(body.get("kind") or "")
            parent = str(body.get("parent") or "") or None
            deep = body.get("mode") == "deep"
            grep = str(body.get("grep") or "") or None
            depth = str(body.get("depth") or "") or None
        except (ValueError, AttributeError):
            return self._json(HTTPStatus.BAD_REQUEST, {"error": "bad request"})
        session = self.server.session
        if self.path == "/api/layout":  # where the cards and zones are, for a reload or a save
            session.set_ui(body)
            return self._json(HTTPStatus.OK, {"ok": True})
        if self.path == "/api/save":
            return self._save(session, str(body.get("name") or "").strip(),
                              bool(body.get("replace")))
        if self.path == "/api/grep":  # is this regex usable? nothing runs
            problem = grep_problem(str(body.get("pattern") or ""))
            return self._json(HTTPStatus.OK, {"ok": problem is None, "error": problem or ""})
        try:
            if self.path == "/api/consensus":
                job = session.start_consensus(target, deep)
            elif self.path == "/api/github-search":
                job = session.start_github_search(target, depth)
            elif self.path == "/api/starred":
                job = session.start_starred(target, depth)
            else:
                job = session.start_analysis(kind, target, parent, grep, depth)
        except LookupError as exc:
            return self._json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
        except RuntimeError as exc:
            return self._json(HTTPStatus.CONFLICT, {"error": str(exc)})
        return self._json(HTTPStatus.ACCEPTED, asdict(job))

    def _save(self, session: Session, name: str, replace: bool):
        name = name or session.save_name or saves.default_name(session)
        problem = saves.name_problem(name)
        if problem:
            return self._json(HTTPStatus.BAD_REQUEST, {"error": problem})
        if name != session.save_name and saves.path_of(name).exists() and not replace:
            return self._json(HTTPStatus.CONFLICT,
                              {"error": f"A save named {name} already exists.", "exists": True})
        try:
            path = saves.save(session, name)
        except OSError as exc:
            return self._json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
        return self._json(HTTPStatus.OK, {"name": name, "path": str(path),
                                          "size": path.stat().st_size})

    def _static(self, path: str):
        name = "index.html" if path in ("/", "/index.html") else path.lstrip("/")
        file = (STATIC / name).resolve()
        if not file.is_relative_to(STATIC.resolve()) or not file.is_file():
            return self._send(HTTPStatus.NOT_FOUND, b"not found", "text/plain")
        ctype = mimetypes.guess_type(file.name)[0] or "application/octet-stream"
        # Only the hashed build files never change under the same name.
        cache = "public, max-age=31536000, immutable" if name.startswith("assets/") else "no-cache"
        return self._send(HTTPStatus.OK, file.read_bytes(), ctype, {"Cache-Control": cache})


class _Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False

    def __init__(self, port: int, session: Session):
        super().__init__(("127.0.0.1", port), _Handler)
        self.session = session
        self.token = secrets.token_urlsafe(18)


def start(session: Session) -> str | None:
    """Serve the web view in the background; returns its URL, or None if no port
    was free or the UI is not built."""
    if not (STATIC / "index.html").is_file():
        return None
    for port in [*PORTS, 0]:
        try:
            server = _Server(port, session)
            break
        except OSError:
            continue
    else:
        return None
    threading.Thread(target=server.serve_forever, daemon=True, name="gitint-web").start()
    return f"http://127.0.0.1:{server.server_address[1]}/#{server.token}"
