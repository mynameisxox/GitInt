# GitInt

GitInt is an open-source GitHub OSINT tool designed to uncover valuable intelligence hidden within repositories. It maps a repo's contributors — their emails, keys and repos — finds secrets leaked in commit history, and pivots with external OSINT tools.

Built for security researchers and OSINT investigators. **Only use it on targets you are authorized to investigate.**

## Install

Requires Python 3.11+ and git.

```sh
pipx install git+https://github.com/mynameisxox/GitInt.git
```

A GitHub token is optional but recommended: without one, GitHub allows 60 requests per hour. GitInt uses `GITHUB_TOKEN` if set, otherwise your `gh` login (`gh auth login`).

## What it does

Everything starts from a repo or a user, and anything GitInt finds can become the start of the next lookup — there is no global depth, you choose what to pivot on.

- `gitint repo <url>` — contributors from the full commit history, across all branches, tags and pull requests: names, emails, GitHub logins, commit timezones and co-authors. Plus secrets leaked anywhere in that history.
- `gitint user <login>` — profile, emails (public, GPG keys, and the commits of their own repos), SSH keys, organizations, followers and following, and repos.
- `gitint org <org>` — an organization's profile, public members and repos. `gitint user` on an organization runs this too.

Results are shown in the terminal and, while GitInt runs, as a graph in your browser (see [Graph view](#graph-view)). Nothing is kept once GitInt exits.

## Usage

```sh
gitint repo https://github.com/owner/repo
gitint user https://github.com/some-login
gitint org https://github.com/some-org
```

Every command has its own help: `gitint -h repo`, `gitint -h user`, `gitint -h org`, `gitint -h clean`.

Any github.com link works (a file, an issue, a profile tab…), as do `owner/repo`, `login` and `@login`.

### Pivoting

Each run ends with a menu. Pick an action, and the menu comes back afterwards; when you return from another page (a contributor, a repo…), that page is shown again first.

After `repo`:

- analyze one of the contributors (as with `user`) — the repo's owner is in the same list, organization included;
- run [Consensus](https://github.com/OSINT-Experts-Society/Consensus-OSINT) on the emails and usernames found — pick them from a checklist (`space` selects, `a` all, `i` invert, `enter` runs); GitInt asks how many to run at once (3 by default).

After `user` or `org`:

- list all their followers or following, or an organization's public members, 100 per page (the profile shows the first 50), and analyze one of those accounts — pick it from the list, or type to filter;
- analyze one of a user's organizations;
- list all their repos (the profile shows the latest 25), run the full repo analysis on one of them, or scan their own repos for secrets (cloned one by one, latest pushed first; you choose how many);
- run Consensus on their emails and username.

Consensus comes last among the actions, then *Go back* / *Quit*. When there is only one thing to do and no page to go back to, it opens directly. `Ctrl+C` goes back one level, then quits.

### Graph view

Each run also serves a local web page that shows everything explored so far as a graph, and updates live while you go from page to page in the terminal. GitInt never opens your browser: its link is printed at the top of every page and of every menu, Cmd/Ctrl+click it.

- every GitHub account is a card: profile, commit stats and timezone for a contributor, organizations, keys;
- each email and username sits in its card with a **Consensus** button; what Consensus finds becomes a card of its own, linked from that row;
- **Analyze** runs GitInt's own analysis from the graph: on a contributor's card, or on a follower, member or repo picked in a list. It runs in the background, as `gitint user`/`org`/`repo` would (a light clone without secret scan for a repo over the size limit; the secret scan only with the tools already installed), up to 3 accounts and 1 repo at a time (the others wait their turn); the new page hangs from the one it was started from;
- a repo's contributors are a grid, 12 per page, with a filter on names, logins and emails; a contributor you explore (Consensus or Analyze) leaves the grid for the trail; followers, following, members and repos are lists; every repo card has a *Secrets* section (what was found, *None found*, or *Not scanned* and why), and leaked secrets are listed in a card of their own;
- each page you open hangs from the one you opened it from, so the graph reads as the trail of your exploration; the bar at the top jumps to any of them;
- cards can be moved, and take what hangs from them along; a contributor dragged out of its grid stays where you drop it (drop it back on the grid to put it back); the last button at the bottom left puts every card back in place.

The page only listens on `127.0.0.1` and needs the key in the printed link. Quitting GitInt stops it. `--no-ui` turns it off.

### `repo` options

| Option | Effect |
|---|---|
| `--no-secrets` | skip secret scanning (much faster) |
| `--verify` | check whether found keys are still live (see below) |
| `--grep 'regex'` | also search the repo for your own pattern (repeatable) |
| `--full` / `--light` | full history, or metadata only (no file contents, no secret scan) |
| `--keep-cache` | keep the cloned repo after the run |
| `--live` | show Consensus output live, one target at a time |
| `--no-ui` | don't serve the graph view |

Repos over 500 MB ask whether to do a full or a light clone, unless you pass `--full` or `--light`.

Clones are deleted when the run ends. With `--keep-cache` they stay in `~/.cache/gitint/repos`; `gitint clean` deletes them.

### `user` and `org` options

| Option | Effect |
|---|---|
| `--max-repos N` | how many of their repos to list (default 100) |
| `--live` | show Consensus output live, one target at a time |
| `--no-ui` | don't serve the graph view |

### Secret scanning

Secrets are detected with [trufflehog](https://github.com/trufflesecurity/trufflehog) and [gitleaks](https://github.com/gitleaks/gitleaks). Pass `--verify` to check whether a found key is still live.

Findings are grouped: one row per distinct key, whichever of trufflehog, gitleaks or `--grep` found it and wherever it appears (same key, or the exact same line). The table shows the start of the key — the type for private keys, the masked form for URLs with credentials — and links to its source on GitHub.

> `--verify` sends each key to its provider to test it. Only do this within an authorized engagement — testing credentials that are not yours may be unlawful.

## External tools

GitInt calls trufflehog, gitleaks and Consensus as subprocesses, using your own install if one is on your `PATH`. Otherwise it offers to install them itself, without any package manager, on macOS, Linux and Windows:

- trufflehog and gitleaks: the latest official release binary, checksum verified;
- Consensus: its pip package, in its own Python environment.

They go to `~/.local/share/gitint/tools` (override with `GITINT_TOOLS_DIR`). Nothing is bundled or redistributed.

## Development

The graph view is a React app in `ui/`. Its build is committed to `src/gitint/web/static`, so installing GitInt needs no Node. After changing `ui/`:

```sh
cd ui && npm install && npm run build
```

`npm run dev` serves it with hot reload against a running GitInt (`GITINT_PORT=7878 npm run dev`, then open the dev URL with the key from GitInt's link after `#`).

## License

MIT — see [LICENSE](LICENSE).
