# Web UI (next milestone)

Full spec: [`docs/WEB.md`](../../../docs/WEB.md). The local web UI is not built yet. It will be a React + Tailwind app in the
same visual language as Third Eye (Geist/Geist Mono, the oklch gray ramp, Lucide
icons, the `press` interaction), showing the run as a clickable graph where each
node can launch the next lookup or a Consensus pivot.

Planned shape:

- `src/gitint/web/server.py` — FastAPI, binds to `127.0.0.1` only, serves the
  built static UI and a read/pivot API over the in-memory run graph.
- `ui/` — the React project (dev with Node/Vite, built to static files that ship
  inside the Python package, so end users only need `pip install gitint`).

Security rules to carry over from the plan:

- listen on `127.0.0.1` only;
- per-launch random token, required on every request, passed in the opened URL;
- verify the `Host` header;
- never build a shell command from a string — fixed argv, target passed as one arg.

Until this lands, use the CLI. It already builds the full graph (entities +
edges + provenance) the UI will render.
