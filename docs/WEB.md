# GitInt — Web UI spec (next milestone)

This document captures everything agreed for the local web interface so a fresh
session can build it without re-deriving the decisions. The UI is **not built
yet**. The CLI already builds everything it needs in memory during a session:
a graph of entities + edges with provenance (`gitint.models.Run`). Nothing is
saved to disk for now (see IDEAS.md).

## Goal

When you run GitInt on a repo, a user or an organization, a local web page can
show the run as an interactive graph. You click a node to see more about it and to launch
the next lookup (analyze a contributor, analyze one of their repos, run a
Consensus pivot) — without leaving the page. There is no global depth: the user
drives the exploration node by node.

Launch behavior (decided): **never open the browser automatically.** The
terminal results come first; reading them is how the user decides whether to
explore further. When a run finishes, GitInt starts the local server in the
background and prints its URL (with the per-launch token) next to the terminal
menu, which keeps working as usual. Quitting GitInt stops the server. `--no-ui`
skips starting it. (Not wired yet — today the CLI is terminal-only.)

## Look & feel — match Third Eye

Reuse Third Eye's visual language so the two apps feel like one toolkit:

- **Stack:** React 19, Tailwind 4, Vite. Icons from `lucide-react`. Animations
  with `motion`. Fonts: Geist Variable (sans) and Geist Mono Variable.
- **Design tokens:** copy them from Third Eye's `src/renderer/src/styles.css`:
  the single untinted oklch gray ramp (`--color-canvas` `0.145`, `surface`
  `0.178`, `raised` `0.215`, `fg` `0.94`, `fg-muted` `0.76`, `fg-subtle`
  `0.66`, `line` `white/0.08`…), the `--color-danger`, the text sizes
  (`caption` .75rem, `ui` .8125rem, `body` .875rem), the `--shadow-raised` /
  `--shadow-overlay`, `--ease-out-soft`, and the `.press` active-scale 0.96
  interaction. Dark theme, `color-scheme: dark`.
- Third Eye is the sibling project (same author): read its `src/renderer/src/styles.css`
  and its components (`Dock`, `CommandPalette`, `Settings`…) for the
  exact values and the component patterns.

## Graph

- Node types mirror `EntityType`: `repo`, `person`, `email`, `username`, `org`,
  `gpg_key`, `ssh_key`, `secret`. Edges carry `rel` (`contributor`, `email`,
  `username`, `owns`, `member_of`, `secret`, `match`…).
- Library: **React Flow** (`@xyflow/react`) styled with the tokens above, or
  Cytoscape.js if node counts get large (a big repo yields hundreds of people).
- Each node is clickable (a "bubble"). Selecting one opens a side panel.

## Contributor side panel (the key feature the user asked for)

Clicking a **person** bubble opens a panel with everything known about them:

- avatar, name, login, bio, company, location, timezones, account age;
- all their emails (flagged: noreply / bot / example / pivotable);
- their GPG/SSH keys, organizations, and repos;
- provenance for each fact (which commit / API call / key it came from).

Pivot actions, as buttons in the panel (each adds results to the same graph):

- **Run Consensus** on an email or the username;
- **Analyze this user** (`user` collector) to expand profile/keys/repos;
- **Analyze a repo** of theirs (`repo` collector) — which brings in its own
  contributors, so exploration continues from there.

### Reverse image search on the avatar

On the avatar, offer reverse-image-search pivots. **Reuse Third Eye's existing
reverse-image-search mechanism** (its browser pivots — Google Images, Yandex,
etc.). TODO for the implementer: open Third Eye and find exactly how those
pivots are built (search its code for the image-search / pivot providers) and
reuse that provider list and URL-building so the two stay consistent, rather
than reinventing it. The GitHub avatar URL comes from the user profile.

## Server & packaging

- `src/gitint/web/server.py` — FastAPI (optional `[web]` extra: fastapi +
  uvicorn). Serves the built static UI and a small API over the in-memory run
  graph (read the graph; trigger a collector or a pivot; stream progress via SSE
  so long Consensus runs don't block the page).
- `ui/` — the React project. Dev with Node/Vite; `build` emits static files that
  ship **inside** the Python package, so end users only need `pip install
  gitint` (no Node at runtime). Node is a dev-only dependency.

## Security rules (must-haves — the server runs tools locally)

A local server that launches tools is an attack surface: any website open in the
browser can try to reach `localhost` (CSRF / DNS rebinding). So:

- bind to `127.0.0.1` only;
- generate a random token per launch, put it in the opened URL, require it on
  every request;
- verify the `Host` header;
- never build a shell command from a string — fixed argv, user-controlled values
  (target, login) passed as separate arguments. This mirrors how the CLI already
  calls git / trufflehog / gitleaks / consensus.

## Progress

Long operations (Consensus, secret scans) report progress rather than freezing:
in the CLI via a spinner + per-step text and a per-target counter; in the UI via
SSE updates on the relevant node. Consensus output goes to a temporary folder
that is deleted afterwards (CLI `--live` streams it instead); several targets
can run at once (the CLI asks how many, 3 by default).

## Build order

1. `server.py` serving the run graph read-only + the static shell.
2. The graph view with clickable nodes and the contributor side panel.
3. Pivot/collector actions with SSE progress.
4. Reverse-image-search buttons (after porting Third Eye's providers).
