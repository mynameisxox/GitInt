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

Results are shown in the terminal; nothing is kept once GitInt exits unless you pick *Export session (Obsidian folder)* in a menu.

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

- analyze one of the contributors (as with `user`), or the repo's owner (user or organization);
- run [Consensus](https://github.com/OSINT-Experts-Society/Consensus-OSINT) on the emails and usernames found — pick them from a checklist (`space` selects, `a` all, `i` invert, `enter` runs); GitInt asks how many to run at once (3 by default).

After `user` or `org`:

- list all their followers or following, or an organization's public members, 100 per page (the profile shows the first 50), and analyze one of those accounts — pick it from the list, or type to filter;
- analyze one of a user's organizations;
- list all their repos (the profile shows the latest 25), run the full repo analysis on one of them, or scan their own repos for secrets (cloned one by one, latest pushed first; you choose how many);
- run Consensus on their emails and username.

At the very bottom of every menu, **Export session (Obsidian folder)** writes everything explored so far (all the pages you visited, merged) to a folder you choose:

- one Markdown note per user, organization, repo, contributor and email, linked with `[[wikilinks]]` and with YAML properties — open the folder as an Obsidian vault (its graph view shows the links);
- `GitInt export.md`, an index of the pages in the order you visited them;
- `graph.json`, the raw graph: every entity, every link, and where each fact came from.

Nothing else is ever written to disk. GitHub accounts you did not explore stay as links to notes that don't exist yet.

Consensus comes last among the actions, then *Go back* / *Quit*, then *Export session (Obsidian folder)*. When there is only one thing to do and no page to go back to, it opens directly. `Ctrl+C` goes back one level, then quits.

### `repo` options

| Option | Effect |
|---|---|
| `--no-secrets` | skip secret scanning (much faster) |
| `--verify` | check whether found keys are still live (see below) |
| `--grep 'regex'` | also search the repo for your own pattern (repeatable) |
| `--full` / `--light` | full history, or metadata only (no file contents, no secret scan) |
| `--keep-cache` | keep the cloned repo after the run |
| `--live` | show Consensus output live, one target at a time |

Repos over 500 MB ask whether to do a full or a light clone, unless you pass `--full` or `--light`.

Clones are deleted when the run ends. With `--keep-cache` they stay in `~/.cache/gitint/repos`; `gitint clean` deletes them.

### `user` and `org` options

| Option | Effect |
|---|---|
| `--max-repos N` | how many of their repos to list (default 100) |
| `--live` | show Consensus output live, one target at a time |

### Secret scanning

Secrets are detected with [trufflehog](https://github.com/trufflesecurity/trufflehog) and [gitleaks](https://github.com/gitleaks/gitleaks). Pass `--verify` to check whether a found key is still live.

Findings are grouped: one row per distinct key, whichever of trufflehog, gitleaks or `--grep` found it and wherever it appears (same key, or the exact same line). The table shows the start of the key — the type for private keys, the masked form for URLs with credentials — and links to its source on GitHub.

> `--verify` sends each key to its provider to test it. Only do this within an authorized engagement — testing credentials that are not yours may be unlawful.

## External tools

GitInt calls trufflehog, gitleaks and Consensus as subprocesses, using your own install if one is on your `PATH`. Otherwise it offers to install them itself, without any package manager, on macOS, Linux and Windows:

- trufflehog and gitleaks: the latest official release binary, checksum verified;
- Consensus: its pip package, in its own Python environment.

They go to `~/.local/share/gitint/tools` (override with `GITINT_TOOLS_DIR`). Nothing is bundled or redistributed.

## License

MIT — see [LICENSE](LICENSE).
