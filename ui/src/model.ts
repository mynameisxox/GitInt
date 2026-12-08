/**
 * Turns the session graph into cards and an exploration tree.
 *
 * Not every entity gets a card: a GitHub account (user, contributor, org) or an
 * analyzed repo does. Emails and usernames live inside their owner's card, next
 * to their Consensus button; followers, members and repos are lists; secrets are
 * one card per repo. The tree follows the order of exploration: each page hangs
 * from the page it was opened from, and the contributors of a repo sit in a grid.
 */
import type { Analysis, Contribution, Entity, Job, Page, SessionState } from "./api"

/** An analysis started from the page, while it runs or once it failed. */
export interface Work {
  state: "running" | "failed"
  error: string
}

/** What can be analyzed from a card: an account (user or organization) or a repo. */
export interface Target {
  kind: Analysis["kind"]
  value: string
}

export interface Account {
  site: string
  url: string
  category: string | null
  confidence: number | null
  profile: boolean
}

export interface Ident {
  id: string
  kind: "email" | "username"
  value: string
  /** Consensus can look it up (not a noreply, bot or example address). */
  pivotable: boolean
  flag: string | null
  origin: string
  accounts: Account[]
  /** Consensus already ran on it, in the terminal or here. */
  ran: boolean
  job: Job | null
  /** Consensus is looking it up (or was just asked to). */
  running: boolean
  /** Has a Consensus card of its own: running, ran, or found something. */
  active: boolean
  /** A deep search has run on it: a fast one only checks the most common sites. */
  deep: boolean
  /** What GitHub's commit search found for it, when its account was analyzed. */
  search: GitHubSearch | null
  /** An email of an analyzed account its analysis didn't search GitHub for:
   * a search can be started from its row. */
  searchable: boolean
  searchJob: Job | null
  /** GitHub's commit search on it is running (or was just asked for). */
  searching: boolean
  /** A login the account had before (from its own noreply address). */
  former: boolean
}

/** Every public commit an email authored, from GitHub's commit search. */
export interface GitHubSearch {
  /** Commits GitHub counts for the address, and how many of them were read. */
  total: number
  fetched: number
  /** Distinct commits among those read. */
  commits: number
  /** The GitHub accounts the commits are tied to. */
  accounts: ListItem[]
  /** The repos they are in, the most commits first; copies of a repo folded into it. */
  repos: ListItem[]
}

/** Another account of theirs: declared on GitHub, or linked from their bio or profile README. */
export interface ProfileLink {
  site: string
  handle: string
  url: string
  /** Where it was found: "profile" (declared on GitHub), "bio", "README". */
  from: string[]
}

export interface SignKey {
  kind: "gpg" | "ssh"
  id: string
  short: string
  commits: number
  /** The account whose GitHub profile lists it. */
  onProfile: string | null
}

export interface Activity {
  grid: number[][]
  commits: number
  /** "account": its latest public commits anywhere; "repos": its commits in the repos analyzed. */
  from: "account" | "repos"
}

export interface ContributionInfo {
  repo: string
  commits: number
  roles: string[]
  first: string | null
  last: string | null
  timezone: string | null
}

export interface PersonCard {
  kind: "person"
  id: string
  title: string
  login: string | null
  subtitle: string[]
  avatar: string | null
  url: string | null
  bio: string | null
  analyzed: boolean
  bot: boolean
  /** Logins the account had before: read from its old noreply addresses. */
  former: string[]
  /** GitHub no longer has the account its noreply address points to. */
  gone: boolean
  /** When it commits: weekday (Monday first) by hour, in its local time. */
  activity: Activity | null
  /** Keys its commits are signed with, the most used first. */
  keys: SignKey[]
  /** Other identities (names, addresses) merged into it: they sign with one of its keys. */
  merged: { label: string; commits: number; key: string }[]
  /** Other GitHub accounts signing with one of its keys: most likely the same person. */
  sameKeyAs: { label: string; login: string | null; key: string }[]
  /** Accounts analyzed in the session whose profile lists the key this identity signs with. */
  keyOf: { login: string; key: string }[]
  contributions: ContributionInfo[]
  facts: [string, string][]
  links: ProfileLink[]
  /** Its organizations, as rows: analyze one, open it on GitHub. */
  orgs: ListItem[]
  usernames: Ident[]
  emails: Ident[]
  /** Its analysis started from the page, if any. */
  analysis: Work | null
  /** An analyzed user only: the repos it starred, listed on demand (null otherwise). */
  starred: StarredState | null
  /** The page it was found on: where its own page will hang. */
  from: string | null
}

/** Listing the repos a user starred: not asked yet, running, failed, or done (its card shows them). */
export interface StarredState {
  state: "idle" | "running" | "failed" | "done"
  error: string
  found: number
}

export interface OrgCard {
  kind: "org"
  id: string
  title: string
  name: string | null
  avatar: string | null
  url: string | null
  description: string | null
  analyzed: boolean
  facts: [string, string][]
  links: ProfileLink[]
  usernames: Ident[]
  emails: Ident[]
  analysis: Work | null
  from: string | null
}

export interface RepoCard {
  kind: "repo"
  id: string
  title: string
  url: string | null
  description: string | null
  facts: [string, string][]
  secrets: number
  /** Being analyzed from the page: its card shows before its page exists. */
  analysis: Work | null
  from: string | null
  /** Its Secrets section, always shown, "none found" included. */
  scan: { state: "found" | "none" | "skipped"; title: string; detail: string }
}

export interface ListItem {
  key: string
  label: string
  url: string | null
  avatar: string | null
  detail: string | null
  /** More about the detail, on hover. */
  detailTitle?: string
  /** A repo forked from another: GitHub's fork icon before its name. */
  fork: boolean
  /** A repo's last push, as a badge after its name. */
  pushed: string | null
  /** A badge after its name, with what it means on hover: "+2 copies". */
  tag?: { label: string; title: string } | null
  /** Commits a searched email made in it, at the row's end with a commit icon. */
  commits?: { n: number; title: string } | null
  /** Opened as a page of its own in this session. */
  opened: boolean
  target: Target
  analysis: Work | null
}

/** A GitHub commit search on one of the owner's emails, in its Repositories card. */
export interface SearchSection {
  key: string
  email: string
  /** "Latest 300 of 22,526 commits" when GitHub had more than were read. */
  note: string | null
  /** Accounts the commits are tied to, other than the card's owner. */
  accounts: ListItem[]
  /** Repos it committed to that are not the owner's own. */
  repos: ListItem[]
  /** Of them, the owner's own: their rows above carry the commit count. */
  own: number
}

export interface ListCard {
  kind: "list"
  id: string
  title: string
  icon: "followers" | "following" | "members" | "repos" | "gists" | "starred"
  total: number
  note: string | null
  items: ListItem[]
  /** Repositories only: what GitHub's commit search found for the owner's emails. */
  sections?: SearchSection[]
  /** The page it belongs to: where the pages opened from it hang. */
  from: string
}

export interface SecretGroup {
  key: string
  shown: string
  type: string
  engines: string
  where: string
  url: string | null
  verified: boolean | null
}

export interface SecretsCard {
  kind: "secrets"
  id: string
  title: string
  findings: number
  groups: SecretGroup[]
}

export interface FrameCard {
  kind: "frame"
  id: string
  title: string
  /** Contributors left in the grid (explored and pulled-out ones are not). */
  total: number
  /** Those matching the filter. */
  matches: number
  page: number
  pages: number
  query: string
}

/** What Consensus found for one email or username, hanging from its row. */
export interface ConsensusCard {
  kind: "consensus"
  id: string
  ident: Ident
}

export type Card = PersonCard | OrgCard | RepoCard | ListCard | SecretsCard | FrameCard | ConsensusCard

export interface TreeNode {
  id: string
  /** Label of the edge from the parent. */
  rel?: string
  /** The parent's handle the edge starts from (an email or username row). */
  handle?: string
  children: TreeNode[]
  /** Frames only: the cards laid out in a grid inside, and the grid's width. */
  grid?: string[]
  columns?: number
  /** Frames only: how many cards the grid has to show over all its pages, and how many before a filter. */
  gridCount?: number
  gridTotal?: number
  /** Pulled out of a grid by hand: placed where it was dropped, not in the column. */
  free?: boolean
}

/** What the page decides, not GitInt: frame pages and filters, cards pulled out. */
export interface ViewOptions {
  pages: Map<string, number>
  filters: Map<string, string>
  /** Consensus targets clicked but not reported by GitInt yet. */
  pending: Set<string>
  /** Contributors dragged out of their repo's grid, left where they were dropped. */
  detached: Set<string>
  /** Contributors out of their grid since the layout was reset: laid out with the repo's other cards, tidily. */
  pulled: Set<string>
  /** Analyses clicked but not reported by GitInt yet, by "account:login" or "repo:owner/name". */
  analyzing: Map<string, { kind: Analysis["kind"]; target: string; parent: string | null }>
}

export interface View {
  cards: Map<string, Card>
  roots: TreeNode[]
  /** Links that don't fit the tree: drawn dashed. */
  /** Links between branches; "danger": two accounts signing with the same key. */
  cross: { src: string; dst: string; rel: string; tone?: "danger" }[]
}

/** Contributors per page of a repo's grid: three columns of four. */
export const PAGE_SIZE = 12

const REL_LABEL: Record<string, string> = {
  contributor: "contributor",
  member_of: "member of",
  member: "member",
  follows: "follows",
  followed_by: "follower",
  owns: "owns",
  starred: "starred",
}

export function buildView(state: SessionState, opts: ViewOptions): View {
  const entities = new Map(state.entities.map((e) => [e.id, e]))
  const out = new Map<string, { dst: string; rel: string }[]>()
  for (const e of state.edges) {
    if (!out.has(e.src)) out.set(e.src, [])
    out.get(e.src)!.push({ dst: e.dst, rel: e.rel })
  }
  const linked = (id: string, rel: string): Entity[] =>
    (out.get(id) ?? []).filter((e) => e.rel === rel).map((e) => entities.get(e.dst)!).filter(Boolean)
  const relBetween = (src: string, dst: string) => (out.get(src) ?? []).find((e) => e.dst === dst)?.rel

  const pageIds = new Set(state.pages.map((p) => p.id))
  const pageById = new Map(state.pages.map((p) => [p.id, p]))
  /** A page's depth, and what its caps left out (the full list on hover). */
  const depthFact = (page: Page | undefined): [string, string][] => {
    const m = page?.meta
    if (!m?.depth) return []
    const limits = m.limits ?? []
    return [["Depth", limits.length ? `${m.depth} · not exhaustive: ${limits.join(" · ")}` : m.depth]]
  }
  const openedLogins = new Set(
    state.pages.filter((p) => p.kind !== "repo").map((p) => p.name.toLowerCase()),
  )
  const openedRepos = new Set(state.pages.filter((p) => p.kind === "repo").map((p) => p.name.toLowerCase()))
  const contributions = new Map<string, Contribution[]>()
  for (const c of state.contributions) {
    if (!contributions.has(c.person)) contributions.set(c.person, [])
    contributions.get(c.person)!.push(c)
  }

  const ident = (e: Entity): Ident => {
    const accounts = linked(e.id, "account").map((a) => ({
      site: String(a.attrs.site ?? hostOf(a.value)),
      url: a.value,
      category: a.attrs.category ?? null,
      confidence: typeof a.attrs.confidence === "number" ? a.attrs.confidence : null,
      profile: isProfileUrl(a.value),
    }))
    accounts.sort((a, b) => Number(b.profile) - Number(a.profile) || (b.confidence ?? 0) - (a.confidence ?? 0))
    const isEmail = e.type === "email"
    const a = e.attrs
    const job = state.jobs[e.value.toLowerCase()] ?? null
    const ran = e.sources.some((s) => s.kind === "pivot" && s.ref === "consensus")
    const running = job?.state === "running" || (!job && opts.pending.has(e.value.toLowerCase()))
    const deep = e.sources.some((s) => s.kind === "pivot" && s.ref === "consensus" && s.detail === "deep") || (job?.deep === true && job.state === "done")
    const search = isEmail ? searchOf(a.github_search) : null
    const searchJob = isEmail ? (state.searches?.[e.value.toLowerCase()] ?? null) : null
    const searching = searchJob?.state === "running" || (!searchJob && opts.pending.has(`github:${e.value.toLowerCase()}`))
    return {
      id: e.id,
      kind: isEmail ? "email" : "username",
      value: e.value,
      pivotable: isEmail ? Boolean(a.pivotable) : true,
      flag: a.noreply ? "noreply" : a.bot ? "bot" : a.example ? "example" : null,
      origin: isEmail ? emailOrigin(e) : "",
      accounts,
      ran,
      job,
      running,
      active: running || ran || Boolean(job) || accounts.length > 0,
      deep,
      search,
      searchable: false,
      searchJob,
      searching,
      former: false,
    }
  }

  /** A search's accounts and repos as rows: analyze one, or show its card once it is. */
  const searchOf = (raw: any): GitHubSearch | null => {
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.repos)) return null
    const plural = (n: number, w: string) => `${fmt(n)} ${w}${n === 1 ? "" : "s"}`
    return {
      total: Number(raw.total) || 0,
      fetched: Number(raw.fetched) || 0,
      commits: Number(raw.commits) || 0,
      accounts: (Array.isArray(raw.accounts) ? raw.accounts : []).map((u: any) => ({
        key: `account:${u.login}`,
        label: String(u.login),
        url: `https://github.com/${u.login}`,
        avatar: u.id ? `https://avatars.githubusercontent.com/u/${u.id}?s=48` : avatarOf(String(u.login), 48),
        detail: null,
        commits: { n: Number(u.commits) || 0, title: `${plural(Number(u.commits) || 0, "commit")} tied to this account` },
        fork: false,
        pushed: null,
        opened: openedLogins.has(String(u.login).toLowerCase()),
        target: { kind: "account" as const, value: String(u.login) },
        analysis: analysisOf("account", String(u.login)),
      })),
      repos: raw.repos.map((r: any) => {
        const copies: string[] = Array.isArray(r.copies) ? r.copies.map(String) : []
        return {
          key: `repo:${r.repo}`,
          label: String(r.repo),
          url: `https://github.com/${r.repo}`,
          avatar: null,
          detail: null,
          commits: { n: Number(r.commits) || 0, title: plural(Number(r.commits) || 0, "commit") + (r.last ? `, the last on ${String(r.last).slice(0, 10)}` : "") },
          fork: Boolean(r.fork),
          pushed: null,
          tag: copies.length
            ? { label: `+${copies.length} cop${copies.length === 1 ? "y" : "ies"}`, title: `Same commits also in: ${copies.join(", ")}` }
            : null,
          opened: openedRepos.has(String(r.repo).toLowerCase()),
          target: { kind: "repo" as const, value: String(r.repo) },
          analysis: analysisOf("repo", String(r.repo)),
        }
      }),
    }
  }
  const idents = (owner: string) => ({
    usernames: [
      ...linked(owner, "username").map(ident),
      ...linked(owner, "former_login").map((e) => ({ ...ident(e), former: true })),
    ],
    emails: linked(owner, "email")
      .map(ident)
      // Only on an analyzed account's card: its Repositories card shows the results.
      .map((i) => ({ ...i, searchable: pageIds.has(owner) && !i.search && i.flag !== "bot" && i.flag !== "example" }))
      .sort((a, b) => Number(b.pivotable) - Number(a.pivotable) || a.value.localeCompare(b.value)),
  })

  const analyses = state.analyses ?? {}
  const analysisOf = (kind: Analysis["kind"], value: string): Work | null => {
    const key = `${kind}:${value.toLowerCase()}`
    const job = analyses[key]
    if (job?.state === "running" || (!job && opts.analyzing.has(key))) return { state: "running", error: "" }
    if (job?.state === "failed") return { state: "failed", error: job.error }
    return null
  }

  const starredOf = (login: string, raw: any): StarredState => {
    const low = login.toLowerCase()
    const job = state.starred?.[low] ?? null
    const found = Array.isArray(raw?.repos) ? raw.repos.length : 0
    if (job?.state === "running" || (!job && opts.pending.has(`starred:${low}`))) return { state: "running", error: "", found }
    if (job?.state === "failed") return { state: "failed", error: job.error, found }
    return { state: raw ? "done" : "idle", error: "", found }
  }

  const cards = new Map<string, Card>()

  function personCard(e: Entity): PersonCard {
    const a = e.attrs
    const login: string | null = a.login ?? null
    const contribs = (contributions.get(e.id) ?? []).map((c) => ({
      repo: c.repo,
      commits: c.commits ?? 0,
      roles: c.roles,
      first: c.first_commit,
      last: c.last_commit,
      timezone: mainTimezone(c.timezones),
    }))
    const names: string[] = [a.name, ...(a.names ?? []), ...(a.commit_names ?? [])].filter(Boolean)
    const subtitle = [...new Set(names)].filter((n) => n !== login).slice(0, 2)
    const facts: [string, string][] = []
    if (a.company) facts.push(["Company", a.company])
    if (a.location) facts.push(["Location", a.location])
    if (a.blog) facts.push(["Blog", a.blog])
    if (a.twitter && !a.links) facts.push(["X", `@${a.twitter}`])
    if (a.created_at) facts.push(["Joined", String(a.created_at).slice(0, 10)])
    if (a.followers != null) facts.push(["Network", `${fmt(a.followers)} followers · ${fmt(a.following ?? 0)} following`])
    const ssh = linked(e.id, "ssh_key").length
    const gpg = (out.get(e.id) ?? []).some((x) => x.rel === "gpg_key")
    if (ssh || gpg) facts.push(["Keys", [gpg && "GPG", ssh && `${ssh} SSH`].filter(Boolean).join(" · ")])
    facts.push(...depthFact(pageById.get(e.id)))
    const former: string[] = Array.isArray(a.former_logins) ? a.former_logins.map(String) : []
    const gone = a.account_gone === true
    if (gone) facts.push(["Account", "deleted from GitHub"])
    const { usernames, emails } = idents(e.id)
    const activity = activityOf(a.activity, "account") ?? activityOf(sumGrids((contributions.get(e.id) ?? []).map((c) => c.activity)), "repos")
    const keys: SignKey[] = (Array.isArray(a.signing_keys) ? a.signing_keys : []).map((k: any) => ({
      kind: k.kind === "ssh" ? "ssh" : "gpg",
      id: String(k.id),
      short: String(k.short ?? k.id),
      commits: Number(k.commits) || 0,
      onProfile: k.on_profile ?? null,
    }))
    const merged = (Array.isArray(a.merged_identities) ? a.merged_identities : []).map((m: any) => ({
      label: [m.names?.[0], m.emails?.[0] && `<${m.emails[0]}>`].filter(Boolean).join(" ") || String(m.login ?? "?"),
      commits: Number(m.commits) || 0,
      key: String(m.key ?? ""),
    }))
    const sameKeyAs = (Array.isArray(a.same_key_as) ? a.same_key_as : []).map((o: any) => ({
      label: String(o.label ?? "?"),
      login: o.login ? String(o.login) : null,
      key: String(o.key ?? ""),
    }))
    const keyOf = (Array.isArray(a.key_of) ? a.key_of : [])
      .filter((o: any) => o?.login)
      .map((o: any) => ({ login: String(o.login), key: String(o.key ?? "") }))
    if (merged.length)
      facts.push(["Merged", `${merged.length + 1} identities · same signing key ${[...new Set(merged.map((m: { key: string }) => m.key))].join(", ")}`])
    return {
      kind: "person",
      id: e.id,
      title: login ?? names[0] ?? e.value,
      login,
      subtitle,
      avatar: a.avatar_url ?? (gone ? null : a.account_id ? `https://avatars.githubusercontent.com/u/${a.account_id}?s=96` : login ? avatarOf(login) : null),
      url: a.url ?? (login && !gone ? `https://github.com/${login}` : null),
      bio: a.bio ?? null,
      analyzed: pageIds.has(e.id),
      starred: pageById.get(e.id)?.kind === "user" && login ? starredOf(login, a.starred) : null,
      bot: !login && emails.length > 0 && emails.every((m) => !m.pivotable),
      former,
      gone,
      activity,
      keys,
      merged,
      sameKeyAs,
      keyOf,
      contributions: contribs,
      facts,
      links: linksOf(a.links),
      orgs: linked(e.id, "member_of").map((o) => ({
        key: o.id,
        label: o.value,
        url: o.attrs.url ?? `https://github.com/${o.value}`,
        avatar: o.attrs.avatar_url ?? avatarOf(o.value, 40),
        detail: null,
        fork: false,
        pushed: null,
        opened: openedLogins.has(o.value.toLowerCase()),
        target: { kind: "account" as const, value: o.value },
        analysis: analysisOf("account", o.value),
      })),
      usernames,
      emails,
      analysis: login && !gone && !pageIds.has(e.id) ? analysisOf("account", login) : null,
      from: null,
    }
  }

  function orgCard(e: Entity): OrgCard {
    const a = e.attrs
    const facts: [string, string][] = []
    if (a.location) facts.push(["Location", a.location])
    if (a.blog) facts.push(["Blog", a.blog])
    if (a.twitter && !a.links) facts.push(["X", `@${a.twitter}`])
    if (a.created_at) facts.push(["Created", String(a.created_at).slice(0, 10)])
    if (a.verified) facts.push(["Verified", "domain verified by GitHub"])
    if (a.followers != null) facts.push(["Network", `${fmt(a.followers)} followers`])
    facts.push(...depthFact(pageById.get(e.id)))
    return {
      kind: "org",
      id: e.id,
      title: e.value,
      name: a.name ?? null,
      avatar: a.avatar_url ?? avatarOf(e.value),
      url: a.url ?? `https://github.com/${e.value}`,
      description: a.description ?? null,
      analyzed: pageIds.has(e.id),
      facts,
      links: linksOf(a.links),
      ...idents(e.id),
      analysis: pageIds.has(e.id) ? null : analysisOf("account", e.value),
      from: null,
    }
  }

  function repoCard(e: Entity, page: Page | undefined): RepoCard {
    const a = e.attrs
    const facts: [string, string][] = []
    const meta = page?.meta
    if (a.language) facts.push(["Language", a.language])
    if (a.created_at) facts.push(["Created", String(a.created_at).slice(0, 10)])
    if (a.pushed_at) facts.push(["Last push", String(a.pushed_at).slice(0, 10)])
    if (meta?.commits_scanned != null)
      facts.push(["Scanned", `${fmt(meta.commits_scanned)} commits${meta.clone_light ? " · light clone, no secret scan" : ""}`])
    if (a.homepage) facts.push(["Homepage", a.homepage])
    facts.push(...depthFact(page))
    return {
      kind: "repo",
      id: e.id,
      title: e.value,
      url: a.url ?? `https://github.com/${e.value}`,
      description: a.description ?? null,
      facts,
      // Distinct secrets, as in its Secrets section, not raw findings.
      secrets: new Set(linked(e.id, "secret").map((x) => x.attrs.fingerprint ?? x.value)).size,
      analysis: page ? null : analysisOf("repo", e.value),
      from: null,
      scan: secretScan(page, linked(e.id, "secret")),
    }
  }

  function card(e: Entity, page?: Page): Card | null {
    if (cards.has(e.id)) return cards.get(e.id)!
    const c =
      e.type === "person" ? personCard(e) : e.type === "org" ? orgCard(e) : e.type === "repo" ? repoCard(e, page) : null
    if (c) cards.set(c.id, c)
    return c
  }

  // ---- the exploration tree ----

  const nodes = new Map<string, TreeNode>()
  const parents = new Map<string, string>()
  const roots: TreeNode[] = []
  const cross: View["cross"] = []
  const place = (id: string, parent: TreeNode | null, rel?: string): TreeNode => {
    const node: TreeNode = { id, rel, children: [] }
    nodes.set(id, node)
    if (parent) parents.set(id, parent.id)
    if (parent) parent.children.push(node)
    else roots.push(node)
    return node
  }

  const isAncestor = (maybe: string, of: string) => {
    for (let id = parents.get(of); id; id = parents.get(id)) if (id === maybe) return true
    return maybe === of
  }

  const accountList = (owner: Entity, from: string, rel: string, icon: ListCard["icon"], title: string, total: number) => {
    const items = linked(owner.id, rel)
    if (!items.length) return null
    const id = `list:${owner.id}:${rel}`
    cards.set(id, {
      kind: "list",
      id,
      title,
      icon,
      total: Math.max(total, items.length),
      note: total > items.length ? `first ${items.length} shown` : null,
      items: items.map((u) => ({
        key: u.id,
        label: u.value,
        url: u.attrs.profile ?? `https://github.com/${u.value}`,
        avatar: avatarOf(u.value, 48),
        detail: null,
        fork: false,
        pushed: null,
        opened: openedLogins.has(u.value.toLowerCase()),
        target: { kind: "account", value: u.value },
        analysis: analysisOf("account", u.value),
      })),
      from,
    })
    return id
  }

  const repoList = (owner: Entity, from: string | null, searched: Ident[] = [], login: string | null = null) => {
    const repos = linked(owner.id, "owns")
    if (!repos.length && !searched.length) return null
    repos.sort((a, b) => String(b.attrs.pushed_at ?? "").localeCompare(String(a.attrs.pushed_at ?? "")))
    const forks = repos.filter((r) => r.attrs.fork).length
    const owned = new Set(repos.map((r) => r.value.toLowerCase()))
    // Commits each searched email has in a repo, by repo.
    const commitsIn = new Map<string, { n: number; emails: string[] }>()
    const sections: SearchSection[] = searched.map((i) => {
      const found = i.search
      for (const r of found?.repos ?? []) {
        const k = r.target.value.toLowerCase()
        const c = commitsIn.get(k) ?? { n: 0, emails: [] }
        c.n += r.commits?.n ?? 0
        c.emails.push(i.value)
        commitsIn.set(k, c)
      }
      return {
        key: i.id,
        email: i.value,
        note: found && found.total > found.fetched ? `Latest ${fmt(found.fetched)} of ${fmt(found.total)} commits read: GitHub's search gives the most recent ones` : null,
        accounts: (found?.accounts ?? []).filter((a) => a.target.value.toLowerCase() !== (login ?? "").toLowerCase()),
        repos: (found?.repos ?? []).filter((r) => !owned.has(r.target.value.toLowerCase())),
        own: (found?.repos ?? []).filter((r) => owned.has(r.target.value.toLowerCase())).length,
      }
    })
    const others = new Set(sections.flatMap((x) => x.repos.map((r) => r.target.value.toLowerCase())))
    const id = `list:${owner.id}:owns`
    cards.set(id, {
      kind: "list",
      id,
      title: "Repositories",
      icon: "repos",
      total: repos.length + others.size,
      note: forks ? `${forks} fork${forks > 1 ? "s" : ""}` : null,
      sections,
      items: repos.map((r) => ({
        key: r.id,
        label: r.value.split("/").slice(1).join("/") || r.value,
        url: r.attrs.url ?? `https://github.com/${r.value}`,
        avatar: null,
        detail: r.attrs.stars ? `★ ${fmt(r.attrs.stars)}` : null,
        fork: Boolean(r.attrs.fork),
        pushed: r.attrs.pushed_at ? String(r.attrs.pushed_at).slice(0, 10) : null,
        commits: commitTag(commitsIn.get(r.value.toLowerCase())),
        opened: openedRepos.has(r.value.toLowerCase()),
        target: { kind: "repo", value: r.value },
        analysis: analysisOf("repo", r.value),
      })),
      from: from ?? "",
    })
    return id
  }

  /** Their public gists, the latest updated first: each opens on GitHub. */
  const gistList = (owner: Entity, from: string) => {
    const gists = linked(owner.id, "gist")
    if (!gists.length) return null
    gists.sort((a, b) => String(b.attrs.updated_at ?? "").localeCompare(String(a.attrs.updated_at ?? "")))
    const id = `list:${owner.id}:gists`
    cards.set(id, {
      kind: "list",
      id,
      title: "Gists",
      icon: "gists",
      total: gists.length,
      note: null,
      items: gists.map((x) => {
        const files: string[] = Array.isArray(x.attrs.files) ? x.attrs.files.map(String) : []
        const secrets = new Set(linked(x.id, "secret").map((s) => s.attrs.fingerprint ?? s.value)).size
        return {
          key: x.id,
          label: String(x.attrs.description || files[0] || x.value),
          url: x.attrs.url ?? null,
          avatar: null,
          // A fork: its earlier revisions, and their addresses, are another account's.
          detail: [x.attrs.fork_of ? `fork of ${x.attrs.fork_of}` : null, x.attrs.description ? files.join(", ") : files.slice(1).join(", "), x.attrs.languages?.join(", ")].filter(Boolean).join(" · ") || null,
          fork: Boolean(x.attrs.fork_of),
          pushed: x.attrs.updated_at ? String(x.attrs.updated_at).slice(0, 10) : null,
          tag: secrets ? { label: `${secrets} secret${secrets === 1 ? "" : "s"}`, title: "Secrets found in this gist's history" } : null,
          opened: false,
          target: { kind: "repo" as const, value: x.value },
          analysis: null,
        }
      }),
      from,
    })
    return id
  }

  /** The repos a user starred, the latest starred first, when it was asked for. */
  const starredList = (owner: Entity, from: string) => {
    const raw = owner.attrs.starred
    if (!raw || !Array.isArray(raw.repos)) return null
    const id = `list:${owner.id}:starred`
    const items: ListItem[] = raw.repos.flatMap((s: any) => {
      const r = entities.get(`repo:${String(s.repo).toLowerCase()}`)
      if (!r) return []
      const at = s.at ? String(s.at).slice(0, 10) : null
      return [{
        key: r.id,
        label: r.value,
        url: r.attrs.url ?? `https://github.com/${r.value}`,
        avatar: avatarOf(r.value.split("/")[0], 40),
        // The full name takes the room: when it was starred at the end, the rest on hover.
        detail: at,
        detailTitle: [
          [at ? `Starred on ${at}` : null, r.attrs.stars != null ? `★ ${fmt(r.attrs.stars)}` : null, r.attrs.language].filter(Boolean).join(" · "),
          r.attrs.description,
        ].filter(Boolean).join("\n"),
        fork: Boolean(r.attrs.fork),
        pushed: null,
        opened: openedRepos.has(r.value.toLowerCase()),
        target: { kind: "repo" as const, value: r.value },
        analysis: analysisOf("repo", r.value),
      }]
    })
    cards.set(id, {
      kind: "list",
      id,
      title: "Starred",
      icon: "starred",
      total: items.length,
      note: raw.more ? `latest ${fmt(items.length)} read` : null,
      items,
      from,
    })
    return id
  }

  const secretsCard = (repo: Entity, under: TreeNode) => {
    const secrets = linked(repo.id, "secret")
    if (!secrets.length) return
    const id = `secrets:${repo.id}`
    cards.set(id, secretsOf(id, secrets))
    place(id, under)
  }

  for (const page of state.pages) {
    const main = entities.get(page.id)
    if (!main) continue
    card(main, page)
    let node = nodes.get(page.id)
    if (!node) {
      const parentPage = page.parent
        ? [...state.pages].reverse().find((p) => p.name.toLowerCase() === page.parent!.toLowerCase())
        : undefined
      const parentNode = parentPage ? nodes.get(parentPage.id) : undefined
      let rel: string | undefined
      if (parentPage) {
        const login = page.name.toLowerCase()
        rel =
          relBetween(parentPage.id, page.id) ??
          relBetween(parentPage.id, `username:${login}`) ??
          (relBetween(page.id, parentPage.id) === "owns" ? "owner" : undefined)
        if (!rel && parentPage.kind === "repo" && entities.get(parentPage.id)?.attrs.owner?.toLowerCase() === login)
          rel = "owner"
      }
      node = place(page.id, parentNode ?? null, rel ? (REL_LABEL[rel] ?? rel) : undefined)
    }

    if (page.kind === "repo") {
      const people = linked(main.id, "contributor").sort(byContribution(state.contributions, page.name))
      const loose: Entity[] = []
      for (const p of people) {
        const c = card(p)
        if (c?.kind === "person" && !c.from) c.from = page.name
        if (nodes.has(p.id)) {
          // Drawn only when it adds something: not back to the page this repo was opened from.
          if (!isAncestor(p.id, main.id)) cross.push({ src: main.id, dst: p.id, rel: "contributor" })
        } else if (opts.detached.has(p.id) && !pageIds.has(p.id) && !explored(c)) {
          // Once explored it is laid out with the repo's other cards, where its own results have room.
          place(p.id, node, "contributor").free = true
        } else if (pageIds.has(p.id) || explored(c) || opts.pulled.has(p.id)) place(p.id, node, "contributor")
        else loose.push(p)
      }
      if (loose.length) {
        const frameId = `frame:${main.id}:contributors`
        const query = fold((opts.filters.get(frameId) ?? "").trim())
        const matching = query ? loose.filter((p) => matches(cards.get(p.id), query)) : loose
        const pages = Math.max(1, Math.ceil(matching.length / PAGE_SIZE))
        const at = Math.min(Math.max(0, opts.pages.get(frameId) ?? 0), pages - 1)
        const shown = matching.slice(at * PAGE_SIZE, (at + 1) * PAGE_SIZE).map((p) => p.id)
        cards.set(frameId, {
          kind: "frame",
          id: frameId,
          title: "Contributors",
          total: loose.length,
          matches: matching.length,
          page: at,
          pages,
          query: opts.filters.get(frameId) ?? "",
        })
        const frame = place(frameId, node)
        frame.grid = shown
        frame.columns = columnsFor(Math.min(loose.length, PAGE_SIZE))
        frame.gridCount = matching.length
        frame.gridTotal = loose.length
        for (const id of shown) {
          nodes.set(id, { id, children: [] })
          parents.set(id, frameId)
          // A grid keeps its cards short: the hours show once one is out of it.
          const c = cards.get(id)
          if (c?.kind === "person" && c.activity?.from === "repos") c.activity = null
        }
      }
      secretsCard(main, node)
    } else {
      const a = main.attrs
      if (page.kind === "user") {
        const f = accountList(main, page.name, "followed_by", "followers", "Followers", a.followers ?? 0)
        const g = accountList(main, page.name, "follows", "following", "Following", a.following ?? 0)
        for (const id of [f, g]) if (id) place(id, node)
      } else {
        const m = accountList(main, page.name, "member", "members", "Public members", a.members_first_page ?? 0)
        if (m) place(m, node)
      }
      const own = cards.get(main.id)
      const searched = own && (own.kind === "person" || own.kind === "org") ? own.emails.filter((i) => i.search) : []
      const r = repoList(main, page.name, searched, page.name)
      if (r) place(r, node)
      const g = gistList(main, page.name)
      if (g) place(g, node)
      const s = page.kind === "user" ? starredList(main, page.name) : null
      if (s) place(s, node)
      const leaked = linked(main.id, "gist").flatMap((x) => linked(x.id, "secret"))
      if (leaked.length) {
        const id = `secrets:${main.id}:gists`
        cards.set(id, { ...secretsOf(id, leaked), title: "Secrets in gists" })
        place(id, node)
      }
      for (const repo of linked(main.id, "owns")) {
        if (!openedRepos.has(repo.value.toLowerCase())) secretsCard(repo, node)
      }
    }
  }

  // An analysis started from the page shows its card at once, under the page it
  // was started from; its page takes over the same card when it is done.
  const started = [
    ...Object.values(analyses).filter((a) => a.state !== "done"),
    ...[...opts.analyzing].filter(([k]) => !analyses[k]).map(([, a]) => a),
  ]
  for (const a of started) {
    const parentPage = a.parent ? [...state.pages].reverse().find((p) => p.name.toLowerCase() === a.parent!.toLowerCase()) : undefined
    const under = parentPage ? nodes.get(parentPage.id) : undefined
    if (!under || !parentPage) continue
    const low = a.target.toLowerCase()
    if (a.kind === "repo") {
      const e = entities.get(`repo:${low}`)
      if (!e || nodes.has(e.id)) continue
      const c = card(e)
      if (c?.kind === "repo") c.from = parentPage.name
      place(e.id, under, REL_LABEL[relBetween(parentPage.id, e.id) ?? ""] ?? undefined)
      continue
    }
    if (nodes.has(`person:${low}`) || nodes.has(`org:${low}`)) continue
    const e = entities.get(`person:${low}`) ?? entities.get(`org:${low}`)
    const id = e?.id ?? `person:${low}`
    if (e) card(e)
    else cards.set(id, pendingAccount(id, a.target, analysisOf("account", a.target)))
    const c = cards.get(id)
    if (c && (c.kind === "person" || c.kind === "org") && !c.from) c.from = parentPage.name
    const rel = relBetween(parentPage.id, `username:${low}`) ?? relBetween(parentPage.id, id)
    place(id, under, rel ? (REL_LABEL[rel] ?? rel) : undefined)
  }

  // Each email or username Consensus looked up gets a card of its own, linked
  // from its row in the owner's card.
  for (const n of [...nodes.values()]) {
    const c = cards.get(n.id)
    if (!c || (c.kind !== "person" && c.kind !== "org") || parents.get(n.id)?.startsWith("frame:")) continue
    for (const i of [...c.usernames, ...c.emails]) {
      if (i.active) {
        const id = `consensus:${i.id}`
        cards.set(id, { kind: "consensus", id, ident: i })
        place(id, n).handle = `ident:${i.id}`
      }
    }
  }

  // The same signing key under two cards kept apart. Two GitHub accounts: most
  // likely one person behind both, in red. An agent or a bot signing with
  // someone's key: who used it.
  for (const e of state.edges) {
    if (e.src >= e.dst || !nodes.has(e.src) || !nodes.has(e.dst)) continue
    if (e.rel === "same_key") cross.push({ src: e.src, dst: e.dst, rel: "same signing key", tone: "danger" })
    else if (e.rel === "shares_key") cross.push({ src: e.src, dst: e.dst, rel: "signed with the same key" })
  }

  // Analyzed pages hang under their parent; move them before the lists so the
  // trail of exploration reads first.
  for (const n of nodes.values()) {
    n.children.sort((a, b) => rank(cards.get(a.id)) - rank(cards.get(b.id)))
  }

  return { cards, roots, cross }
}

function isGrid(g: unknown): g is number[][] {
  return Array.isArray(g) && g.length === 7 && g.every((row) => Array.isArray(row) && row.length === 24)
}

function sumGrids(grids: unknown[]): number[][] | null {
  const valid = grids.filter(isGrid)
  if (!valid.length) return null
  return valid.reduce((sum, g) => sum.map((row, d) => row.map((n, h) => n + (Number(g[d][h]) || 0))), Array.from({ length: 7 }, () => new Array(24).fill(0)))
}

function activityOf(grid: unknown, from: Activity["from"]): Activity | null {
  if (!isGrid(grid)) return null
  const commits = grid.reduce((n, row) => n + row.reduce((m, x) => m + (Number(x) || 0), 0), 0)
  // A handful of commits draws no pattern.
  return commits >= 10 ? { grid, commits, from } : null
}

/** An own repo a searched email committed to: how many commits, on hover by which address. */
function commitTag(c: { n: number; emails: string[] } | undefined): ListItem["commits"] {
  if (!c) return null
  return { n: c.n, title: `${fmt(c.n)} commit${c.n === 1 ? "" : "s"} by ${c.emails.join(", ")}, from GitHub's commit search` }
}

/** Explored from this page: being analyzed, Consensus ran on one of its emails or usernames. */
function explored(c: Card | null): boolean {
  return Boolean(
    c && (c.kind === "person" || c.kind === "org") && (c.analysis || [...c.usernames, ...c.emails].some((i) => i.active)),
  )
}

/** The card of an account known only by its login, while its analysis runs. */
function pendingAccount(id: string, login: string, analysis: Work | null): PersonCard {
  return {
    kind: "person",
    id,
    title: login,
    login,
    subtitle: [],
    avatar: avatarOf(login),
    url: `https://github.com/${login}`,
    bio: null,
    analyzed: false,
    bot: false,
    former: [],
    gone: false,
    activity: null,
    keys: [],
    merged: [],
    sameKeyAs: [],
    keyOf: [],
    contributions: [],
    facts: [],
    links: [],
    orgs: [],
    usernames: [],
    emails: [],
    analysis,
    starred: null,
    from: null,
  }
}

function matches(c: Card | undefined, query: string): boolean {
  if (!c || c.kind !== "person") return false
  const text = [c.title, c.login, ...c.subtitle, ...c.former, ...c.usernames.map((i) => i.value), ...c.emails.map((i) => i.value)]
  return text.some((t) => t && fold(t).includes(query))
}

/** Case and accents aside: "ramirez" finds "Ramírez". */
function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase()
}

export function columnsFor(n: number): number {
  return n <= 2 ? Math.max(1, n) : n <= 6 ? 2 : 3
}

function rank(c: Card | undefined): number {
  if (!c) return 9
  if (c.kind === "consensus") return -1
  if (c.kind === "person" || c.kind === "org" || c.kind === "repo") return 0
  if (c.kind === "secrets") return 1
  if (c.kind === "frame") return 2
  return 3
}

function byContribution(all: Contribution[], repo: string) {
  const of = new Map(all.filter((c) => c.repo === repo).map((c) => [c.person, c]))
  return (a: Entity, b: Entity) => {
    const ca = of.get(a.id)
    const cb = of.get(b.id)
    const score = (e: Entity, c?: Contribution) => {
      const roles = c?.roles ?? []
      const noise = !e.attrs.login && !(e.attrs.names ?? []).length ? 1 : 0
      return [roles.includes("owner") ? 0 : 1, roles.includes("first commit") ? 0 : 1, e.attrs.login ? 0 : 1, noise]
    }
    const sa = score(a, ca)
    const sb = score(b, cb)
    for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return sa[i] - sb[i]
    return (cb?.commits ?? 0) - (ca?.commits ?? 0)
  }
}

function secretsOf(id: string, secrets: Entity[]): SecretsCard {
  const groups = new Map<string, Entity[]>()
  for (const s of secrets) {
    const key = s.attrs.fingerprint ?? s.value
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(s)
  }
  const uniq = (list: Entity[], ...keys: string[]) => [
    ...new Set(list.map((s) => keys.map((k) => s.attrs[k]).find(Boolean)).filter(Boolean).map(String)),
  ]
  const out: SecretGroup[] = [...groups.entries()].map(([key, list]) => {
    const files = uniq(list, "file")
    const first = list.find((s) => s.attrs.url)?.attrs ?? list[0].attrs
    const verified = list.some((s) => s.attrs.verified === true) ? true : list.some((s) => s.attrs.verified === false) ? false : null
    return {
      key,
      shown: uniq(list, "secret_prefix", "match")[0] ?? "—",
      type: uniq(list, "detector", "rule", "pattern").join(", "),
      engines: uniq(list, "engine", "kind").join(" + "),
      where: (files[0] ?? "—") + (files.length > 1 ? ` +${files.length - 1}` : ""),
      url: first.url ?? null,
      verified,
    }
  })
  out.sort((a, b) => Number(b.verified === true) - Number(a.verified === true) || b.engines.length - a.engines.length)
  return { kind: "secrets", id, title: "Secrets", findings: secrets.length, groups: out }
}

/** The repo card's Secrets section: what was found, or why nothing was. */
function secretScan(page: Page | undefined, secrets: Entity[]): RepoCard["scan"] {
  const m = page?.meta ?? {}
  if (secrets.length) {
    const distinct = new Set(secrets.map((s) => s.attrs.fingerprint ?? s.value)).size
    const live = secrets.some((s) => s.attrs.verified === true)
    return {
      state: "found",
      title: `${fmt(distinct)} found${live ? " · some live" : ""}`,
      detail: "",
    }
  }
  const skipped = m.secrets_skipped ?? (m.clone_light ? "light clone" : null)
  if (skipped || (!m.secrets_scanned && page)) return { state: "skipped", title: "Not scanned", detail: "" }
  return { state: "none", title: "None found", detail: "" }
}

function linksOf(raw: unknown): ProfileLink[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((l) => l && typeof l.url === "string" && /^https?:\/\//i.test(l.url))
    .map((l) => ({ site: String(l.site ?? ""), handle: String(l.handle ?? ""), url: l.url, from: Array.isArray(l.from) ? l.from.map(String) : [] }))
}

function emailOrigin(e: Entity): string {
  const kinds = e.sources.map((s) => s.kind)
  const named = [...new Set(kinds.filter((k) => k !== "commit" && k !== "pivot"))].map(
    (k) => ({ profile: "public profile", gpg_key: "GPG key", readme: "profile README" })[k] ?? k,
  )
  const commits = kinds.filter((k) => k === "commit").length
  if (commits) named.push(`${commits} commit${commits > 1 ? "s" : ""}`)
  return named.join(" · ")
}

function mainTimezone(tz: Record<string, number>): string | null {
  const entries = Object.entries(tz ?? {})
  if (!entries.length) return null
  const total = entries.reduce((n, [, c]) => n + c, 0)
  entries.sort((a, b) => b[1] - a[1])
  const [offset, count] = entries[0]
  const share = Math.round((count / total) * 100)
  return `${utc(offset)}${entries.length > 1 ? ` · ${share}%` : ""}`
}

export function utc(offset: string): string {
  const sign = offset[0]
  const hours = parseInt(offset.slice(1, 3), 10)
  const minutes = offset.slice(4, 6)
  if (hours === 0 && minutes === "00") return "UTC"
  return `UTC${sign}${hours}${minutes !== "00" ? `:${minutes}` : ""}`
}

export function fmt(n: number): string {
  return new Intl.NumberFormat("en-US").format(n)
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "")
  } catch {
    return url
  }
}

/** A page of its own, not just the site's home or login page. */
export function isProfileUrl(url: string): boolean {
  try {
    const u = new URL(url)
    const path = u.pathname.replace(/^\/+|\/+$/g, "").toLowerCase()
    return Boolean(path || u.search) && !["login", "signin", "sign-in", "signup", "register", "account", "accounts"].includes(path)
  } catch {
    return false
  }
}

/** Straight to GitHub's avatar host: github.com/<login>.png redirects there. */
function avatarOf(login: string, size = 96): string {
  return `https://avatars.githubusercontent.com/${encodeURIComponent(login)}?s=${size}`
}
