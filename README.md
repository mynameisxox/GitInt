<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/wordmark-dark.png">
    <img alt="GitInt" src="docs/media/wordmark-light.png" width="360">
  </picture>
</p>

<p align="center">by <a href="https://github.com/mynameisxox">Xox</a></p>

<p align="center">
  GitHub OSINT from the terminal: map a repo's contributors (their emails, keys and accounts),<br>
  find secrets leaked anywhere in its history, and pivot with external OSINT tools,<br>
  while a live graph of everything you explore builds up in your browser.
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/graph-dark.png">
    <img alt="The graph view: an account, what Consensus found for its username, its repo and the repo's contributors" src="docs/media/graph-light.png">
  </picture>
</p>

<p align="center">
  <img alt="gitint user octocat in the terminal: profile, emails, keys, followers, repos, and the menu to pivot from" src="docs/media/cli.png" width="820">
</p>

> Built for security researchers and OSINT investigators. **Only use it on targets you are authorized to investigate.**

## Install

Requires Python 3.11+ and git.

```sh
pipx install git+https://github.com/mynameisxox/GitInt.git
```

A GitHub token is optional but recommended (60 requests per hour without one): GitInt uses `GITHUB_TOKEN` if set, otherwise your `gh` login.

## Usage

```sh
gitint repo owner/repo     # contributors, their emails and keys, leaked secrets
gitint user some-login     # profile, links, emails, keys, orgs, followers, repos, gists
gitint org some-org        # profile, public members and repos
```

Any github.com link works too.

### What it finds

- **Every contributor**: from every branch, tag and pull request, with their names, emails, timezones and signing keys.
- **One person, one card**: identities signing with the same GPG or SSH key become one contributor, and renamed accounts are found again under their current login.
- **Two accounts, one key**: flagged in red, most likely the same person behind both.
- **Leaked secrets**: anywhere in a repo's history, and in a user's gists.
- **Where their emails show up**: every public repo each address committed to, beyond their own.
- **Their other accounts**: X, LinkedIn, Mastodon… from their profile, bio and README.
- **When they commit**: a week of hours, in their own local time.

### Pivot

- Each run ends with a menu: analyze a contributor, the owner, a follower, a member or a repo, or scan a user's repos for secrets.
- Look up emails and usernames with [Consensus](https://github.com/OSINT-Experts-Society/Consensus-OSINT): **fast** (300 sites, ~20 s) or **deep** (~9,400 checks, ~6 min).
- `Ctrl+C` goes back one level, then quits. `gitint -h <command>` lists every option.

## Graph view

While GitInt runs, a local page draws everything you explore and follows you from page to page. Its link is printed at the top of every page and menu: Cmd/Ctrl+click it.

- **Analyze** an account or a repo straight from the graph: its page grows out of the card it came from.

<img alt="Analyzing a repo from a user's list" src="docs/media/analyze.gif" width="820">

- **Consensus** on an email or username: what it finds gets a card of its own.

<img alt="A Consensus lookup on a username" src="docs/media/consensus.gif" width="820">

- **Contributors** sit in a paged grid you can filter: **pull a card out** and it stays where you drop it.

<img alt="Pulling a contributor out of the grid" src="docs/media/drag.gif" width="560">

- **Zones** group cards: pick *Zone* or a color at the bottom and draw one. Its cards move with it; give it a title, a color, any size.
- **Save** (top right, or Cmd/Ctrl+S) keeps the whole session, layout included. `gitint saves` reopens one exactly as you left it.
- **Search tools** (bottom right): your own grep regex and the Consensus depth. A light theme too.

Good to know:

- Saves are in `~/.local/share/gitint/saves`, readable only by you: they hold what was found, secrets included.
- The page only listens on `127.0.0.1`, needs the key in the printed link, and stops with GitInt. `--no-ui` turns it off.

<details>
<summary><b>Options</b></summary>

| `repo` | |
|---|---|
| `--no-secrets` | skip secret scanning (much faster) |
| `--verify` | check whether found keys are still live: this sends them to their provider, so only within an authorized engagement |
| `--grep 'regex'` | also search the history for your own pattern (repeatable) |
| `--full` / `--light` | full history, or metadata only (no file contents, no secret scan); repos over 500 MB ask |
| `--keep-cache` | keep the clone after the run (`gitint clean` deletes them) |

| `user`, `org` | |
|---|---|
| `--max-repos N` | how many of their repos to list (default 100) |

All commands: `--live` shows Consensus output live; `--no-ui` doesn't serve the graph view.

`~/.config/gitint/config.toml`: `large_repo_mb` (500), `cache_dir`, and `consensus_requests` (20): Consensus requests at a time. Higher makes most home DNS resolvers give up, and checks then fail silently.

</details>

## External tools

- **Secrets**: [TruffleHog](https://github.com/trufflesecurity/trufflehog) and [Gitleaks](https://github.com/gitleaks/gitleaks), grouped by key whichever found it, each linked to its source.
- **Pivots**: [Consensus](https://github.com/OSINT-Experts-Society/Consensus-OSINT).
- Your own installs are used if they are on your `PATH`. Otherwise GitInt offers to install them in `~/.local/share/gitint/tools`: official release binaries, checksum verified, Consensus in its own Python environment. Nothing is bundled.

## Development

The graph view is a React app in `ui/`; its build is committed to `src/gitint/web/static`, so installing GitInt needs no Node. After changing `ui/`: `cd ui && npm install && npm run build`. `GITINT_PORT=7878 npm run dev` serves it with hot reload against a running GitInt.

## License

MIT, see [LICENSE](LICENSE). The tools GitInt runs (Consensus, TruffleHog,
Gitleaks) and the code bundled in its web view keep their own licenses: see
[licenses/](licenses/).
