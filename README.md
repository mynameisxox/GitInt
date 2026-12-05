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
gitint repo owner/repo     # contributors from every branch, tag and pull request, and leaked secrets
gitint user some-login     # profile, links, emails (public, GPG keys, commits, gists), keys, orgs, followers, repos, gists
gitint org some-org        # profile, public members and repos
```

Any github.com link works too.

Contributors are matched across their names and addresses. The same signing key (GPG or SSH, read from the commits themselves) makes one contributor out of identities with no GitHub account behind them; two GitHub accounts signing with the same key stay two, linked in red: most likely one person behind both. A renamed account is found again from the id in its old `<id>+<login>@users.noreply.github.com` address, the old login listed with its usernames. A user's page also lists the repos their addresses committed to beyond their own (GitHub's commit search, run with the analysis), the accounts they link to (GitHub's social accounts, their bio and profile README), their gists (cloned: their emails join the others, TruffleHog and Gitleaks scan them when installed), and when they commit, as a week of hours in their own local time.

Each run ends with a menu to pivot: analyze a contributor or the owner, a follower, a member or a repo, scan a user's repos for secrets, or look up emails and usernames with [Consensus](https://github.com/OSINT-Experts-Society/Consensus-OSINT), in **fast** (300 sites, ~20 s) or **deep** mode (~9,400 checks, ~6 min). `Ctrl+C` goes back one level, then quits. `gitint -h <command>` lists every option.

## Graph view

While GitInt runs, a local page shows everything explored as a graph and follows you from page to page. Its link is printed at the top of every page and menu; Cmd/Ctrl+click it.

**Analyze** an account or a repo straight from the graph: its page grows out of the card it came from.

<img alt="Analyzing a repo from a user's list" src="docs/media/analyze.gif" width="820">

**Consensus** on an email or username: what it finds gets a card of its own.

Analyzing an account also searches GitHub for the commits its addresses authored (theirs first, then noreply ones, including those its commits used in the repos already analyzed): its own repos in the *Repositories* card get the commit count, the others come in a section per address, copies of a repo folded into it.

<img alt="A Consensus lookup on a username" src="docs/media/consensus.gif" width="820">

The exploration reads left to right, each page's own cards (lists, secrets, contributors) under it; a button at the bottom left switches to **rings** around the first page, where contributors spread along an arc.

Contributors sit in a paged grid you can filter; **pull a card out** and it stays where you drop it.

<img alt="Pulling a contributor out of the grid" src="docs/media/drag.gif" width="560">

**Zones** sort cards out: pick *Zone* or a color at the bottom of the page and draw one. The cards inside are pinned to it and move with it; pull one out through its edge, or drop one in. Give it a title when you draw it, or click its title later; its head also changes its color or deletes it (its cards stay where they are).

**Save** (top right, or Cmd/Ctrl+S) keeps the session: every page explored, the Consensus lookups, where the cards are and the zones. Every terminal menu offers it too, just above *Quit*.

`gitint saves` lists them with their size, then opens one or deletes some. An opened save is the graph exactly as you left it (every card where you put it, the zones, each grid's page and filter, the view), and its first page's menu.

Saves are in `~/.local/share/gitint/saves`, readable only by you: they hold what was found, secrets included.

Also: a *Secrets* section on every repo card, a grep regex and the Consensus depth in *Search tools* (bottom right), a light theme (top right). The page only listens on `127.0.0.1`, needs the key in the printed link, and stops with GitInt; `--no-ui` turns it off.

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

Secrets are found with [TruffleHog](https://github.com/trufflesecurity/trufflehog) and [Gitleaks](https://github.com/gitleaks/gitleaks), grouped by key whichever found it, each linked to its source. Pivots use [Consensus](https://github.com/OSINT-Experts-Society/Consensus-OSINT). GitInt uses your own installs if they are on your `PATH`, otherwise offers to install them in `~/.local/share/gitint/tools` (official release binaries, checksum verified; Consensus in its own Python environment). Nothing is bundled.

## Development

The graph view is a React app in `ui/`; its build is committed to `src/gitint/web/static`, so installing GitInt needs no Node. After changing `ui/`: `cd ui && npm install && npm run build`. `GITINT_PORT=7878 npm run dev` serves it with hot reload against a running GitInt.

## License

MIT, see [LICENSE](LICENSE). The tools GitInt runs (Consensus, TruffleHog,
Gitleaks) and the code bundled in its web view keep their own licenses: see
[licenses/](licenses/).
