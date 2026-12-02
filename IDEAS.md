# Ideas / backlog

Things discussed but deliberately left out of V1, to revisit later.

## Key-material extraction from commits

Beyond emails and secrets, extract and surface:

- **IPs** — validate with `ipaddress`; drop documentation ranges, `0.0.0.0`, broadcast; flag private ranges (`10.x`, `192.168.x`) as internal infra; skip lockfiles, `vendor/`, minified files.
- **Domains** — only in context (inside a URL, after `@`, `host=`, `server:`, `curl ...`); drop well-known public domains; validate the TLD against the Public Suffix List.
- **Internal hostnames** — suffixes `.internal`, `.corp`, `.lan`, `.intranet`, `.home.arpa`, plus subdomains of the target org's domain.
- **URLs** — surface ones with embedded credentials (`user:pass@`), an IP host, an unusual port, an internal hostname, or a token in the query.

Gate all of the above behind an `--infra` flag — mostly useful when the target is an organization, and the main source of false positives.

## Confidence scoring

Three levels (high / medium / low) per finding, with the reasons shown. Simple rules, no ML: a base level per type, adjusted by signals (org domain ↑, also a commit author ↑, in `tests/`/`docs/` ↓, generic local-part ↓, seen in hundreds of repos ↓). Default view shows high+medium; `--all` shows everything.

## Saving results

Removed for now: results only live in the terminal. To revisit later:

- an opt-in way to keep a run (graph of entities + edges, Consensus results);
- a human-readable report (Markdown, possibly HTML);
- reopening a saved run, and a web UI that can load it.

## More sources / pivots

- GitLab and Codeberg collectors (same entity model, as plugins).
- More pivot tools beyond Consensus (holehe, maigret, sherlock...).
- Gravatar hash → avatar/profile lookup per email.

## Pivoting

- Group / filter non-human commit identities (AI agents like
  `noreply@anthropic.com`, `agent@warp.dev`, CI, `*.localdomain`) the way bots
  are already flagged.

## Web UI

See `docs/WEB.md` for the full spec (Third Eye look, clickable contributor
bubbles, side panel, reverse-image-search on avatars, local server security).

## SSH keys

Today `user` only lists them. Their OSINT value is correlation: a public key is unique, so the same key on another account links the two. Idea: compare the user's keys with the ones published under the same login on GitLab (`gitlab.com/<login>.keys`) and Codeberg (`codeberg.org/<login>.keys`), and flag matches. Passive (public pages only). If it doesn't land, drop the keys from the output.

## Secret scanning

- Merge trufflehog + gitleaks results, dedup by (commit, file, secret).
- Keep gitleaks mainly for its entropy-based `generic-api-key` rule (unknown-format secrets).
