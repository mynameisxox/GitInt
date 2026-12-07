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

Nothing is saved: results live in the terminal and the graph view while GitInt
runs. To revisit later: an opt-in way to keep a session and reopen it in the graph view.

## More sources / pivots

- GitLab and Codeberg collectors (same entity model, as plugins).
- More pivot tools beyond Consensus (holehe, maigret, sherlock...).
- Gravatar hash → avatar/profile lookup per email.

## Following a session over time

Reopen a save and see what changed since: new repos, emails, members, secrets.
Held back: on a big investigation, querying everything again is heavy on time
and on the API. If it comes back, only what the page shows (no clones), and
started by hand, page by page.

## Signing keys

Identities merged on a shared key can't be pulled apart from the graph yet:
pulling one out of the card, as a contributor out of a grid, would undo it.

## Pivoting

- Group / filter non-human commit identities (AI agents like
  `noreply@anthropic.com`, `agent@warp.dev`, CI, `*.localdomain`) the way bots
  are already flagged.

## Graph view

Cards, Consensus and Analyze from the cards, the exploration tree. Next:

- a secret scan of a user's or organization's repos from its card;
- report what the web view started in the terminal too (its back navigation only knows the pages opened there);
- a side panel with every fact and where it came from;
- reverse image search on avatars, reusing Third Eye's providers;
- search / filter (hide noreply, bots), and cross-links between pages drawn more clearly.

## SSH keys

Today `user` only lists them. Their OSINT value is correlation: a public key is unique, so the same key on another account links the two. Idea: compare the user's keys with the ones published under the same login on GitLab (`gitlab.com/<login>.keys`) and Codeberg (`codeberg.org/<login>.keys`), and flag matches. Passive (public pages only). If it doesn't land, drop the keys from the output.

## Secret scanning

- Merge trufflehog + gitleaks results, dedup by (commit, file, secret).
- Keep gitleaks mainly for its entropy-based `generic-api-key` rule (unknown-format secrets).
