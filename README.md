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
    <img alt="The graph view: an account and its commit hours, what Consensus found for its username, its repo and the repo's contributors" src="docs/media/graph-light.png">
  </picture>
</p>

<p align="center">
  <img alt="gitint user octocat in the terminal: profile, emails, keys, followers, repos, and the other repos its email committed to" src="docs/media/cli.png" width="820">
</p>

> Built for security researchers and OSINT investigators. **Only use it on targets you are authorized to investigate.**

## Install

Requires Python 3.11+ and git.

```sh
pipx install git+https://github.com/mynameisxox/GitInt.git
```

A GitHub token is optional but recommended (60 requests per hour without one): GitInt uses `GITHUB_TOKEN` if set, otherwise your `gh` login. Results stay public even when that token can read private repos: commit searches leave them out.

## Usage

```sh
gitint repo owner/repo     # contributors, their emails and signing keys, leaked secrets
gitint user some-login     # emails, linked accounts, repos their emails touched, gists, commit hours
gitint org some-org        # profile, linked accounts, public members and repos
```

Any github.com link works too.

### Repos

- **Every contributor**, from every branch, tag and pull request: names, emails, commit timezones, who owns the repo and who made the first commit. Those who only merged, and those a commit names (co-authors, sign-offs, reviewers, testers, reporters), too.
- **Their GitHub accounts**, asked of GitHub for each address, the busiest first.
- **Signing keys** (GPG and SSH) read straight from the commits: the names and addresses one person signs with become a single contributor.
- **Two GitHub accounts, one key**: flagged in red on both cards and linked in red, most likely the same person behind both.
- **Keys across the session**: the same key signing in two repos you analyzed links the two identities; a key listed on an account you analyzed (signing or SSH key) marks whoever signs with it, *Signs with @login's profile key*.
- **Renamed accounts** found again under their current login, their old login kept as a username to pivot on. Deleted accounts are marked.
- **Leaked secrets** anywhere in the history, with TruffleHog and Gitleaks: grouped by key, each linked to the exact line on GitHub. `--verify` checks whether they still work.
- **Your own regex** over the whole history with `--grep`.

### Accounts

- **Emails from everywhere**: public profile, GPG keys, commits in their repos, profile README and gists.
- **Every repo their emails committed to**: GitHub's commit search on each address finds where it was used beyond their own repos, copies of a project folded together.
- **Their other accounts**: X, LinkedIn, Bluesky, Mastodon, YouTube, Reddit, Hack The Box, Keybase and more, declared on GitHub or linked from their bio and profile README.
- **Gists** listed and cloned: their commit emails join the others, and they are scanned for secrets. A forked gist says whose it was; its revisions by that account don't give the owner their addresses.
- **When they commit**: a heatmap of weekdays and hours in their own local time, to read their timezone and habits.
- **Former logins**, recovered from their old noreply addresses.
- **Profile and network**: SSH and GPG keys, organizations, followers and following, repos.
- **Starred repos**, on demand from a user's card in the graph view (*Explore starred repositories*): the latest starred first, with when, each one ready to analyze.
- **Organizations**: public members, repos, linked accounts, emails from the organization's profile README.

### Pivot

- Each run ends with a menu: analyze a contributor, the owner, a follower, a member or a repo, or scan a user's repos for secrets.
- Look up emails and usernames with [Consensus](https://github.com/OSINT-Experts-Society/Consensus-OSINT): **fast** (300 sites, ~20 s) or **deep** (~9,400 checks, ~6 min).
- `Ctrl+C` goes back one level, then quits. `gitint -h <command>` lists every option.

### Depth

`--depth fast|standard|deep` (or *Analyze* in the graph view's Search tools) sets how far an analysis digs. When a limit cuts a list short, the page says so under *Not exhaustive*.

| | fast | standard | deep |
|---|---|---|---|
| A user's or org's repos | 30 | 100 | 300 |
| Their commits read in each of their repos, for emails | 100 | 300 | 1,000 |
| Gists listed / cloned and scanned | 100 / 10 | 300 / 50 | 1,000 / 300 |
| Addresses run through GitHub's commit search × commits each | 2 × 300 | 4 × 500 | 10 × 1,000 |
| Commits behind the commit-hours heatmap | 100 | 300 | 1,000 |
| Followers, following, org members in the graph | 50 | 50 | 100 |
| Starred repos, when asked from the graph view | 100 | 300 | 1,000 |
| A repo's addresses whose GitHub account is looked up | 300 | 3,000 | 30,000 |
| Renamed accounts followed / profile keys compared | 30 / 10 | 300 / 30 | 1,000 / 100 |

Measured with a token (time · API requests). For repos: after the clone, without the secret scan (about 4 s on Flask).

| | fast | standard | deep |
|---|---|---|---|
| Repo, 850 contributors ([pallets/flask](https://github.com/pallets/flask)) | 6 s · 57 | 8 s · 69 | 8 s · 69 |
| Repo, 3,400 contributors ([django/django](https://github.com/django/django), `--light`) | 6 s · 47 | 22 s · 204 | 23 s · 205 |
| Account with 107 repos and 274 gists ([defunkt](https://github.com/defunkt)), gists scanned | 19 s · 44 | 1 min · 115 | 3.5 min · 151 |
| Organization with 16 repos ([pallets](https://github.com/pallets)) | 1 s · 5 | 1 s · 5 | 1 s · 5 |

What more depth finds there: GitHub accounts for 665, 2,813, then 2,836 of Django's contributors' addresses (365, then 708 for Flask); for defunkt, 9, 14, then 45 emails and 69, 176, then 280 repos.

Rate limits are kept in check: requests stay under GitHub's 900 a minute, searches wait for their window (30 a minute) instead of failing, and lookups stop while less than a tenth of the hourly quota is left, so the rest of the session still works. Without a token (60 requests an hour), lookups stay few whatever the depth.

## Graph view

While GitInt runs, a local page draws everything you explore and follows you from page to page. Its link is printed at the top of every page and menu: Cmd/Ctrl+click it.

- **Analyze** an account or a repo straight from the graph: its page grows out of the card it came from.

<img alt="Analyzing a repo from a user's list" src="docs/media/analyze.gif" width="820">

- **Consensus** on an email or username: what it finds gets a card of its own.
- **Commits** of an email the analysis didn't search (it searches the first few, by [depth](#depth)): the GitHub button on its row, or *Search the commits of the N not searched* under the emails. The repos found join the account's *Repositories* card.

<img alt="A Consensus lookup on a username" src="docs/media/consensus.gif" width="820">

- **Starred repos** of a user: *Explore starred repositories*, at the bottom of its card, lists them in a *Starred* card, the latest starred first. Each one can be analyzed from there.

<img alt="Listing the repos octocat starred, then its Starred card" src="docs/media/starred.gif" width="820">

- **Contributors** sit in a paged grid you can filter: **pull a card out** and it stays where you drop it.

<img alt="Pulling a contributor out of the grid" src="docs/media/drag.gif" width="660">

- **Zones** group cards: pick *Zone* or a color at the bottom and draw one. Its cards move with it; give it a title, a color, any size. It keeps that size: drag an edge to make room.
- **Save** (top right, or Cmd/Ctrl+S) keeps the whole session, layout included. `gitint saves` reopens one exactly as you left it.
- **Search tools** (bottom right): the depth of analyses started from the page, your own grep regex and the Consensus depth. A light theme too.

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
| `--max-repos N` | how many of their repos to list (default: set by the depth) |

All commands: `--depth fast|standard|deep` (see [Depth](#depth)); `--live` shows Consensus output live; `--no-ui` doesn't serve the graph view.

`~/.config/gitint/config.toml`: `depth` (`standard`), `large_repo_mb` (500), `cache_dir`, and `consensus_requests` (20): Consensus requests at a time. Higher makes most home DNS resolvers give up, and checks then fail silently.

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

Contributions are welcome, see [CONTRIBUTING.md](CONTRIBUTING.md). Security problems: [SECURITY.md](SECURITY.md).
