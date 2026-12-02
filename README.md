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

Results are shown in the terminal only; nothing is kept once GitInt exits.

## Usage

```sh
gitint repo https://github.com/owner/repo
gitint user https://github.com/some-login
```

Every command has its own help: `gitint -h repo`, `gitint -h user`, `gitint -h clean`.

Any github.com link works (a file, an issue, a profile tab…), as do `owner/repo`, `login` and `@login`.

By default GitInt opens a local web UI to browse the graph and launch pivots. Use `--no-ui` to stay in the terminal.

### Pivoting

After a `repo` run, a menu lets you:

- run [Consensus](https://github.com/OSINT-Experts-Society/Consensus-OSINT) on the emails and usernames found — pick them from a checklist (`space` toggles, `a` selects all, `i` inverts, `enter` runs); GitInt asks how many to run at once (3 by default);
- run the user analysis on one of the contributors.

After a `user` run, a menu lets you:

- run Consensus on their emails and username, the same way;
- list all their repos (the profile shows the latest 25), or all their followers or following, 100 per page (the profile shows the first 50);
- analyze one of those accounts the same way — pick it from the list, or type to filter;
- run the full repo analysis on one of their repos.

The menu comes back after each action, with *Go back* when you came from another screen. When there is only one thing to do (say, `repo` on a repo whose contributors have no GitHub login), it opens directly. `Ctrl+C` goes back one level, then quits.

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

### `user` options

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
