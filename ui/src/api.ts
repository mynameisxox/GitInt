export interface Source {
  kind: string
  ref: string
  detail: string
}

export interface Entity {
  id: string
  type: "repo" | "person" | "email" | "username" | "org" | "ssh_key" | "secret" | "account" | "gist"
  value: string
  attrs: Record<string, any>
  sources: Source[]
}

export interface GraphEdge {
  src: string
  dst: string
  rel: string
}

export interface Page {
  kind: "repo" | "user" | "org"
  name: string
  parent: string | null
  id: string
  meta: {
    commits_scanned?: number
    contributors?: number
    clone_light?: boolean
    secrets_scanned?: boolean
    /** Why the secret scan did not run: "--no-secrets", "light clone"… */
    secrets_skipped?: string
    secret_tools?: string
    /** How far the analysis dug. */
    depth?: AnalysisDepth
    /** What its caps left out: the page is not exhaustive. */
    limits?: string[]
  }
}

export interface Job {
  target: string
  deep: boolean
  state: "running" | "done" | "failed"
  found: number
  error: string
}

export interface Analysis {
  kind: "account" | "repo"
  target: string
  parent: string | null
  state: "running" | "done" | "failed"
  error: string
}

export interface Contribution {
  repo: string
  person: string
  commits: number | null
  timezones: Record<string, number>
  roles: string[]
  first_commit: string | null
  /** Commits by weekday (Monday first) and hour, in the author's local time. */
  activity?: number[][] | null
  last_commit: string | null
}

export interface SessionState {
  pages: Page[]
  entities: Entity[]
  edges: GraphEdge[]
  contributions: Contribution[]
  jobs: Record<string, Job>
  /** GitHub commit searches started from this page, by lowercased address. */
  searches?: Record<string, Job>
  /** Starred repos listed from this page, by lowercased login. */
  starred?: Record<string, Job>
  /** Analyses started from this page, by "account:login" or "repo:owner/name". */
  analyses: Record<string, Analysis>
  busy: string | null
  consensus: boolean
  /** Analyses can be started from this page. */
  analyze: boolean
  /** The depth analyses use unless this page picks another (`--depth`, config). */
  depth: AnalysisDepth | null
  /** The save this session was last written to or opened from, if any. */
  save: SaveStatus
}

export interface SaveStatus {
  name: string | null
  at: string | null
  /** Something changed since it was saved (or it never was). */
  unsaved: boolean
  /** The name offered for a first save. */
  suggested: string
}

/** The per-launch token travels in the URL fragment GitInt prints. */
export const token = decodeURIComponent(location.hash.replace(/^#/, ""))

let etag: string | null = null

/** The session, or null when it has not changed since the last call. */
export async function fetchState(): Promise<SessionState | null> {
  const res = await fetch("/api/state", {
    headers: { "X-GitInt-Token": token, ...(etag ? { "If-None-Match": etag } : {}) },
    cache: "no-store",
  })
  if (res.status === 304) return null
  if (res.status === 401) throw new AuthError()
  if (!res.ok) throw new Error(`GitInt answered ${res.status}`)
  etag = res.headers.get("ETag")
  return res.json()
}

export class AuthError extends Error {}

/** Fast: the 300 most common sites, about 20 s. Deep: every check, about 6 minutes. */
export type SearchDepth = "fast" | "deep"

export async function startConsensus(target: string, mode: SearchDepth): Promise<Job> {
  const res = await fetch("/api/consensus", {
    method: "POST",
    headers: { "X-GitInt-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify({ target, mode }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? `GitInt answered ${res.status}`)
  return data
}

/** Searches GitHub for the commits `target` (an email of an analyzed account) authored. */
export async function startGitHubSearch(target: string, depth: AnalysisDepth): Promise<Job> {
  const res = await fetch("/api/github-search", {
    method: "POST",
    headers: { "X-GitInt-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify({ target, depth }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? `GitInt answered ${res.status}`)
  return data
}

/** Lists the repos `target` (a user opened as a page) starred, as many as `depth` reads. */
export async function startStarred(target: string, depth: AnalysisDepth): Promise<Job> {
  const res = await fetch("/api/starred", {
    method: "POST",
    headers: { "X-GitInt-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify({ target, depth }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? `GitInt answered ${res.status}`)
  return data
}

/** How far an analysis digs: the lists read and lookups made (see depth.py). */
export type AnalysisDepth = "fast" | "standard" | "deep"

export async function startAnalysis(
  kind: Analysis["kind"],
  target: string,
  parent: string | null,
  grep: string | null = null,
  depth: AnalysisDepth | null = null,
): Promise<Analysis> {
  const res = await fetch("/api/analyze", {
    method: "POST",
    headers: { "X-GitInt-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify({ kind, target, parent, grep, depth }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? `GitInt answered ${res.status}`)
  return data
}

/** Whether GitInt can use `pattern` as a grep regex (Python's re, as the grep itself). */
export async function checkGrep(pattern: string): Promise<{ ok: boolean; error: string }> {
  const res = await fetch("/api/grep", {
    method: "POST",
    headers: { "X-GitInt-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify({ pattern }),
  })
  return res.ok ? res.json() : { ok: false, error: `GitInt answered ${res.status}` }
}

/** The graph view's layout as GitInt keeps it (for a reload, or a save): empty at first. */
export async function fetchLayout(): Promise<Record<string, unknown>> {
  const res = await fetch("/api/layout", { headers: { "X-GitInt-Token": token }, cache: "no-store" })
  if (res.status === 401) throw new AuthError()
  if (!res.ok) throw new Error(`GitInt answered ${res.status}`)
  return res.json()
}

export async function postLayout(layout: unknown): Promise<void> {
  const res = await fetch("/api/layout", {
    method: "POST",
    headers: { "X-GitInt-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify(layout),
  })
  if (!res.ok) throw new Error(`GitInt answered ${res.status}`)
}

export class SaveExists extends Error {}

/** Writes the session to a save; without a name, to the one it was saved to. */
export async function saveSession(name: string | null, replace = false): Promise<{ name: string; size: number }> {
  const res = await fetch("/api/save", {
    method: "POST",
    headers: { "X-GitInt-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify({ name, replace }),
  })
  const data = await res.json().catch(() => ({}))
  if (res.status === 409 && data.exists) throw new SaveExists(data.error)
  if (!res.ok) throw new Error(data.error ?? `GitInt answered ${res.status}`)
  return data
}
