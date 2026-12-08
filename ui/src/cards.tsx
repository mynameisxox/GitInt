import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { Handle, Position, useUpdateNodeInternals, type NodeProps, type Node } from "@xyflow/react"
import {
  ArrowUpRight,
  BookMarked,
  Building2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileCode,
  GitCommitHorizontal,
  Info,
  KeyRound,
  Layers,
  LoaderCircle,
  RotateCw,
  ScanSearch,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Star,
  UserRound,
  UserRoundCheck,
  Users,
  X,
} from "lucide-react"
import type {
  Account,
  Activity,
  Card,
  ConsensusCard,
  FrameCard,
  Ident,
  ListCard,
  ListItem,
  OrgCard,
  PersonCard,
  ProfileLink,
  RepoCard,
  SearchSection,
  SignKey,
  SecretsCard,
  StarredState,
  Target,
  Work,
} from "./model"
import { CARD_WIDTH, FRAME_HEADER, wideHead } from "./layout"
import { fmt } from "./model"
import { outline, register, unregister } from "./membrane"
import { ConsensusMark, ForkMark, GitHubMark } from "./icons"
import type { SearchDepth } from "./api"

export interface CardActions {
  /** Looks an email or username up; `mode` overrides the depth picked in Search tools. */
  consensus: (target: string, mode?: SearchDepth) => void
  consensusReady: boolean
  /** Searches GitHub for the commits each of these emails authored. */
  githubSearch: (targets: string[]) => void
  /** Lists the repos an analyzed user starred: they show in a Starred card under it. */
  starred: (login: string) => void
  /** Starts GitInt's analysis of an account or repo; its page hangs from `from`. */
  analyze: (target: Target, from: string | null) => void
  analyzeReady: boolean
  /** Brings a card into view. */
  focus: (ids: string[]) => void
  setPage: (frame: string, page: number) => void
  setFilter: (frame: string, query: string) => void
}

export type CardNode = Node<{ card: Card; actions: CardActions }>

const Handles = () => (
  <>
    <Handle type="target" position={Position.Left} isConnectable={false} />
    <Handle type="source" position={Position.Right} isConnectable={false} />
  </>
)

function Shell({ children, tone = "default", analyzed }: { children: ReactNode; tone?: "default" | "danger" | "consensus"; analyzed?: boolean }) {
  return (
    <div
      style={{ width: CARD_WIDTH }}
      className={`card relative rounded-[14px] bg-raised text-ui shadow-raised ${
        tone === "danger" ? "ring-1 ring-danger/35" : tone === "consensus" ? "ring-1 ring-orange/30" : analyzed ? "ring-1 ring-fg/25" : ""
      }`}
    >
      <Handles />
      {children}
    </div>
  )
}

function Avatar({ src, square, fallback }: { src: string | null; square?: boolean; fallback: ReactNode }) {
  const [broken, setBroken] = useState(false)
  const shape = square ? "rounded-[9px]" : "rounded-full"
  if (!src || broken)
    return <div className={`grid size-9 shrink-0 place-items-center ${shape} bg-surface text-fg-subtle`}>{fallback}</div>
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      onError={() => setBroken(true)}
      className={`size-9 shrink-0 ${shape} bg-surface object-cover outline outline-1 -outline-offset-1 outline-ink/10`}
    />
  )
}

function ExternalLink({ href, label }: { href: string | null; label: string }) {
  if (!href) return null
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      aria-label={label}
      title={label}
      className="press nodrag -m-1 grid size-7 shrink-0 place-items-center rounded-lg text-fg-subtle hover:bg-hover hover:text-fg"
    >
      <ArrowUpRight aria-hidden="true" className="size-4" strokeWidth={1.75} />
    </a>
  )
}

function Header({
  avatar,
  title,
  sub,
  url,
  badge,
  action,
}: {
  avatar: ReactNode
  title: string
  sub?: ReactNode
  url: string | null
  badge?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="flex items-start gap-3 px-3.5 pt-3.5 pb-3">
      {avatar}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-body font-semibold text-fg" title={title}>
            {title}
          </span>
          {badge}
        </div>
        {sub ? <div className="truncate text-caption text-fg-subtle">{sub}</div> : null}
      </div>
      {action}
      <ExternalLink href={url} label="Open on GitHub" />
    </div>
  )
}

function Chip({ children, tone = "default", title }: { children: ReactNode; tone?: "default" | "strong" | "danger"; title?: string }) {
  const tones = {
    default: "bg-ink/[0.06] text-fg-muted",
    strong: "bg-ink/[0.12] text-fg",
    danger: "bg-danger-soft text-danger",
  }
  return (
    <span title={title} className={`inline-flex h-5 items-center gap-1 rounded-md px-1.5 text-caption font-medium whitespace-nowrap ${tones[tone]}`}>
      {children}
    </span>
  )
}

function Section({ label, children, count }: { label: string; children: ReactNode; count?: number }) {
  return (
    <div className="border-t border-line px-3.5 py-2.5">
      <div className="mb-1.5 flex items-center gap-1.5 text-caption font-medium tracking-wide text-fg-subtle uppercase">
        {label}
        {count != null ? <span className="tabular text-fg-subtle/80">{count}</span> : null}
      </div>
      {children}
    </div>
  )
}

/** Clamped on an inner element: padding on a clamped box shows a cut extra line. */
function Blurb({ text }: { text: string }) {
  return (
    <div className="-mt-1 px-3.5 pb-3">
      <p className="line-clamp-3 text-caption text-pretty text-fg-muted" title={text}>
        {text}
      </p>
    </div>
  )
}

function Facts({ facts }: { facts: [string, string][] }) {
  if (!facts.length) return null
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 px-3.5 pb-3 text-caption">
      {facts.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-fg-subtle">{k}</dt>
          <dd className="truncate text-fg-muted" title={v}>
            {v}
          </dd>
        </div>
      ))}
    </dl>
  )
}

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
const LEVELS = ["bg-ink/[0.05]", "bg-fg/[0.18]", "bg-fg/[0.36]", "bg-fg/[0.56]", "bg-fg/[0.76]", "bg-fg/[0.95]"]

/** When it commits: a week of hours, darker for more commits, in its own local time. */
function Heatmap({ activity }: { activity: Activity }) {
  const max = Math.max(1, ...activity.grid.flat())
  // Square root: a few busy hours don't wash the rest out.
  const level = (n: number) => (n ? 1 + Math.min(4, Math.floor(Math.sqrt(n / max) * 4.999)) : 0)
  const what =
    activity.from === "account"
      ? "their latest public commits, in each commit's local time"
      : "their commits in the repos analyzed, in each commit's local time"
  return (
    <div className="border-t border-line px-3.5 py-2.5">
      <div
        className="mb-1.5 w-fit text-caption font-medium tracking-wide text-fg-subtle uppercase"
        title={`Commits by weekday and hour: ${fmt(activity.commits)} of ${what}`}
      >
        Activity
      </div>
      <div className="grid grid-cols-[auto_1fr] items-center gap-x-1.5" role="img" aria-label={`Commit hours: ${what}`}>
        {activity.grid.map((hours, d) => (
          <div key={d} className="contents">
            <span className="text-[0.6rem] leading-none text-fg-subtle" aria-hidden="true">
              {DAYS[d][0]}
            </span>
            <div className="grid grid-cols-24 gap-[1.5px] py-[0.75px]">
              {hours.map((n, h) => (
                <span
                  key={h}
                  title={`${DAYS[d]} ${String(h).padStart(2, "0")}:00 · ${n} commit${n === 1 ? "" : "s"}`}
                  className={`aspect-square rounded-[2px] ${LEVELS[level(n)]}`}
                />
              ))}
            </div>
          </div>
        ))}
        <span />
        <div className="mt-1 grid grid-cols-4 text-[0.6rem] leading-none text-fg-subtle tabular" aria-hidden="true">
          {[0, 6, 12, 18].map((h) => (
            <span key={h}>{String(h).padStart(2, "0")}h</span>
          ))}
        </div>
      </div>
    </div>
  )
}

const ORIGIN: Record<string, string> = {
  profile: "listed on their GitHub profile",
  bio: "linked from their bio",
  README: "linked from their profile README",
}

/** Their other accounts, each opening in a new tab; where it was found, when not on the profile itself. */
function Links({ links }: { links: ProfileLink[] }) {
  if (!links.length) return null
  return (
    <Section label="Links" count={links.length}>
      <ul className="-mx-1.5">
        {links.map((l) => {
          const where = l.from.map((f) => ORIGIN[f] ?? f).join(", ")
          return (
            <li key={l.url}>
              <a
                href={l.url}
                target="_blank"
                rel="noreferrer noopener"
                title={`${l.url} — ${where}`}
                className="group/link press nodrag flex h-7 items-center gap-2 rounded-lg px-1.5 hover:bg-hover"
              >
                <span className="shrink-0 font-medium text-fg">{l.site}</span>
                <span className="min-w-0 truncate text-caption text-fg-subtle">{l.handle}</span>
                {l.from.includes("profile") ? null : <Chip>{l.from.includes("README") ? "README" : l.from[0]}</Chip>}
                <ArrowUpRight aria-hidden="true" className="ml-auto size-3.5 shrink-0 text-fg-subtle group-hover/link:text-fg" strokeWidth={1.75} />
              </a>
            </li>
          )
        })}
      </ul>
    </Section>
  )
}

// ---- GitInt's own analysis, started from a card ----

function AnalyzeButton({ target, from, work, actions }: { target: Target; from: string | null; work: Work | null; actions: CardActions }) {
  if (work?.state === "running")
    return (
      <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-caption font-medium text-fg-muted" role="status">
        <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin-slow" />
        Analyzing…
      </span>
    )
  if (!actions.analyzeReady) return null
  const failed = work?.state === "failed"
  const what = target.kind === "repo" ? "repo" : "account"
  return (
    <button
      type="button"
      onClick={() => actions.analyze(target, from)}
      title={failed ? `Analysis failed: ${work.error}` : `Analyze this ${what} with GitInt: its page opens in the graph`}
      className="press nodrag inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md bg-ink/[0.08] px-2 text-caption font-medium text-fg hover:bg-ink/[0.14]"
    >
      {failed ? <RotateCw aria-hidden="true" className="size-3.5" strokeWidth={2} /> : <ScanSearch aria-hidden="true" className="size-3.5" strokeWidth={2} />}
      {failed ? "Retry" : "Analyze"}
    </button>
  )
}

function Failed({ work }: { work: Work | null }) {
  if (work?.state !== "failed") return null
  return (
    <p className="-mt-1 line-clamp-2 px-3.5 pb-3 text-caption text-danger" title={work.error}>
      Analysis failed{work.error ? `: ${work.error}` : ""}
    </p>
  )
}

// ---- emails and usernames, each with its Consensus button ----

function ConsensusButton({ ident, actions }: { ident: Ident; actions: CardActions }) {
  const running = ident.running
  const failed = !running && ident.job?.state === "failed"
  const done = !running && (ident.ran || ident.job?.state === "done")
  if (running)
    return (
      <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-caption font-medium text-fg-muted" role="status">
        <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin-slow" />
        Searching…
      </span>
    )
  const label = failed ? "Retry" : done ? "Again" : "Consensus"
  const Icon = failed || done ? RotateCw : ConsensusMark
  return (
    <button
      type="button"
      disabled={!actions.consensusReady}
      onClick={() => actions.consensus(ident.value)}
      title={
        !actions.consensusReady
          ? "Consensus is not installed: pick Consensus lookup once in the terminal menu"
          : failed
            ? ident.job?.error || "Consensus failed"
            : `Look up ${ident.value} with Consensus`
      }
      className={`press nodrag inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-caption font-medium disabled:opacity-40 ${
        done || failed
          ? "text-fg-subtle hover:bg-hover hover:text-fg"
          : "bg-ink/[0.08] text-fg hover:bg-ink/[0.14]"
      }`}
    >
      {/* Consensus's mark: in the text color, orange in the light theme. */}
      <Icon aria-hidden="true" className={`size-3.5 ${done || failed ? "" : "text-consensus"}`} strokeWidth={2} />
      {label}
    </button>
  )
}

/**
 * GitHub's commit search on an email its account's analysis left out (it only
 * searches the first few). Next to the Consensus button its mark alone, named
 * on hover; alone (a noreply address), with its name. Gone once it has run:
 * its results are in the Repositories card.
 */
function GitHubSearchButton({ ident, actions, compact }: { ident: Ident; actions: CardActions; compact: boolean }) {
  const failed = !ident.searching && ident.searchJob?.state === "failed"
  const label = ident.searching
    ? `Searching GitHub for commits by ${ident.value}…`
    : failed
      ? `GitHub search failed: ${ident.searchJob?.error || "unknown error"}. Click to try again.`
      : `Not searched with the analysis: search GitHub for the commits by ${ident.value}, the repos it was used in and its accounts`
  return (
    <button
      type="button"
      disabled={ident.searching}
      onClick={() => actions.githubSearch([ident.value])}
      aria-label={label}
      title={label}
      className={`press nodrag inline-flex h-6 shrink-0 items-center justify-center gap-1.5 rounded-md text-caption font-medium disabled:cursor-default ${
        compact ? "w-6" : "px-2"
      } ${failed || ident.searching ? "text-fg-subtle hover:bg-hover hover:text-fg" : "bg-ink/[0.08] text-fg hover:bg-ink/[0.14]"}`}
    >
      {ident.searching ? (
        <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin-slow" strokeWidth={2} />
      ) : failed ? (
        <RotateCw aria-hidden="true" className="size-3.5 text-danger" strokeWidth={2} />
      ) : (
        <GitHubMark className="size-3.5" />
      )}
      {compact ? null : ident.searching ? "Searching…" : "Commits"}
    </button>
  )
}

function IdentRow({ ident, actions }: { ident: Ident; actions: CardActions }) {
  const shown = ident.kind === "username" ? `@${ident.value}` : ident.value
  const found = ident.accounts.length
  const consensus = ident.running ? null : found ? `${found} found` : ident.job?.state === "failed" ? "Consensus failed" : ident.ran || ident.job ? "nothing found" : null
  const status = [ident.former ? "former login" : null, consensus].filter(Boolean).join(" · ") || null
  return (
    <li className="relative py-1">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div
            className={`nodrag w-fit max-w-full cursor-text truncate font-mono text-[0.78rem] select-text ${ident.pivotable ? "text-fg" : "text-fg-subtle"}`}
            title={ident.value}
          >
            {shown}
          </div>
          {status ? (
            <div
              className={`truncate text-caption ${found ? "text-fg-muted" : "text-fg-subtle"}`}
              title={ident.former ? `A login this account had before: its own noreply address still says @${ident.value}` : undefined}
            >
              {status}
            </div>
          ) : null}
        </div>
        {ident.searchable ? <GitHubSearchButton ident={ident} actions={actions} compact={ident.pivotable} /> : null}
        {ident.pivotable ? <ConsensusButton ident={ident} actions={actions} /> : null}
      </div>
      {/* Where the link to this row's Consensus card starts: on the card's edge. */}
      <Handle type="source" id={`ident:${ident.id}`} position={Position.Right} isConnectable={false} style={{ right: -14 }} />
    </li>
  )
}

/** Under the emails: GitHub's commit search on all those not searched yet, at once. */
function SearchOthers({ emails, actions }: { emails: Ident[]; actions: CardActions }) {
  const left = emails.filter((i) => i.searchable && !i.searching)
  if (left.length < 2) return null
  return (
    <button
      type="button"
      onClick={() => actions.githubSearch(left.map((i) => i.value))}
      title={`Search GitHub for the commits of ${left.map((i) => i.value).join(", ")}. GitHub allows 30 searches a minute: past that, they wait.`}
      className="press nodrag mt-1 inline-flex h-6 items-center gap-1.5 rounded-md px-1.5 text-caption text-fg-muted hover:bg-hover hover:text-fg"
    >
      <GitHubMark className="size-3.5" />
      Search the commits of the {left.length} not searched
    </button>
  )
}

function Idents({ usernames, emails, actions }: { usernames: Ident[]; emails: Ident[]; actions: CardActions }) {
  return (
    <>
      {usernames.length ? (
        <Section label={usernames.length > 1 ? "Usernames" : "Username"}>
          <ul>
            {usernames.map((i) => (
              <IdentRow key={i.id} ident={i} actions={actions} />
            ))}
          </ul>
        </Section>
      ) : null}
      {emails.length ? (
        <Section label="Emails" count={emails.length}>
          <ul>
            {emails.map((i) => (
              <IdentRow key={i.id} ident={i} actions={actions} />
            ))}
          </ul>
          <SearchOthers emails={emails} actions={actions} />
        </Section>
      ) : null}
    </>
  )
}

// ---- cards ----

function Person({ card, actions }: { card: PersonCard; actions: CardActions }) {
  const c = card.contributions[0]
  const roles = [...new Set(card.contributions.flatMap((x) => x.roles))]
  return (
    <Shell analyzed={card.analyzed}>
      <Header
        avatar={<Avatar src={card.avatar} fallback={<UserRound aria-hidden="true" className="size-4" />} />}
        title={card.title}
        sub={card.subtitle.join(" · ") || (card.bot ? "no GitHub account linked" : null)}
        url={card.url}
        badge={card.analyzed ? <AnalyzedMark /> : null}
        action={
          card.login && !card.analyzed && !card.gone ? (
            <AnalyzeButton target={{ kind: "account", value: card.login }} from={card.from} work={card.analysis} actions={actions} />
          ) : null
        }
      />
      <Failed work={card.analysis} />
      {card.sameKeyAs.length ? <SameKey others={card.sameKeyAs} actions={actions} /> : null}
      {card.keyOf.length ? <KeyOf accounts={card.keyOf} actions={actions} /> : null}
      {card.bio ? <Blurb text={card.bio} /> : null}
      {roles.length || c ? (
        <div className="flex flex-wrap gap-1 px-3.5 pb-3">
          {roles.map((r) => (
            <Chip key={r} tone="strong">
              {r}
            </Chip>
          ))}
          {/* "merges only" or "named in commits" says it already: no "0 commits". */}
          {card.contributions.filter((x) => x.commits || !x.roles.length).map((x) => (
            <Chip key={x.repo} title={`${x.repo}: ${x.first?.slice(0, 10) ?? "?"} → ${x.last?.slice(0, 10) ?? "?"}`}>
              <span className="tabular">{fmt(x.commits)}</span> commit{x.commits === 1 ? "" : "s"}
              {card.contributions.length > 1 ? <span className="text-fg-subtle">· {x.repo.split("/")[1]}</span> : null}
            </Chip>
          ))}
          {c?.timezone ? <Chip title="Commit timezone (share of commits)">{c.timezone}</Chip> : null}
          {card.keys.slice(0, 2).map((k) => (
            <Chip key={k.id} tone={k.onProfile ? "strong" : "default"} title={keyTitle(k, card.login)}>
              <KeyRound aria-hidden="true" className="size-3" strokeWidth={2} />
              <span className="font-mono text-[0.68rem]">{k.short}</span>
            </Chip>
          ))}
          {card.keys.length > 2 ? (
            <Chip title={card.keys.slice(2).map((k) => keyTitle(k, card.login)).join("\n")}>+{card.keys.length - 2}</Chip>
          ) : null}
        </div>
      ) : null}
      <Facts facts={card.facts} />
      {card.activity ? <Heatmap activity={card.activity} /> : null}
      <Links links={card.links} />
      {card.orgs.length ? (
        <Section label="Organizations" count={card.orgs.length}>
          <ul className="-mx-1.5">
            {card.orgs.map((o) => (
              <RepoRow key={o.key} item={o} from={card.login ?? card.from} actions={actions} />
            ))}
          </ul>
        </Section>
      ) : null}
      <Idents usernames={card.usernames} emails={card.emails} actions={actions} />
      {card.starred && card.login ? <StarredFooter id={card.id} login={card.login} starred={card.starred} actions={actions} /> : null}
    </Shell>
  )
}

/**
 * At the bottom of an analyzed user's card: list the repos it starred (public,
 * like its followers). Once listed, they are in its Starred card: this brings
 * it into view.
 */
function StarredFooter({ id, login, starred, actions }: { id: string; login: string; starred: StarredState; actions: CardActions }) {
  const base = "flex h-8 w-full items-center justify-center gap-1.5 border-t border-line text-caption font-medium"
  if (starred.state === "running")
    return (
      <div className={`${base} text-fg-muted`} role="status">
        <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin-slow" />
        Listing starred repositories…
      </div>
    )
  if (starred.state === "done" && !starred.found)
    return (
      <div className={`${base} text-fg-subtle`}>
        <Star aria-hidden="true" className="size-3.5" strokeWidth={2} />
        No starred repositories
      </div>
    )
  const failed = starred.state === "failed"
  const done = starred.state === "done"
  return (
    <button
      type="button"
      onClick={() => (done ? actions.focus([`list:${id}:starred`]) : actions.starred(login))}
      title={
        failed
          ? `Listing failed: ${starred.error || "unknown error"}. Click to try again.`
          : done
            ? "Show its Starred card"
            : `List the public repos ${login} starred, the latest first: what it works on, uses and follows`
      }
      className={`press nodrag ${base} hover:bg-hover ${failed ? "text-danger" : "text-fg-muted hover:text-fg"}`}
    >
      {failed ? (
        <RotateCw aria-hidden="true" className="size-3.5" strokeWidth={2} />
      ) : (
        <Star aria-hidden="true" className="size-3.5 fill-star text-star" strokeWidth={2} />
      )}
      {failed ? "Retry starred repositories" : done ? `Show starred · ${fmt(starred.found)}` : "Explore starred repositories"}
    </button>
  )
}

/** Other GitHub accounts signing with one of its keys: most likely one person behind both. */
function SameKey({ others, actions }: { others: PersonCard["sameKeyAs"]; actions: CardActions }) {
  return (
    <div className="mx-3.5 mb-3 flex gap-2 rounded-lg bg-danger-soft px-2.5 py-2 text-caption text-danger" role="note">
      <KeyRound aria-hidden="true" className="mt-px size-3.5 shrink-0" strokeWidth={2} />
      <div className="min-w-0 flex-1">
        {others.map((o) => (
          <div
            key={o.label}
            className="truncate"
            title={`Same signing key (${o.key}) as ${o.login ? `@${o.login}` : o.label}: most likely the same person behind both accounts`}
          >
            Same signing key as{" "}
            <button
              type="button"
              onClick={() => actions.focus([`person:${o.label.toLowerCase()}`])}
              className="nodrag font-semibold underline-offset-2 hover:underline"
            >
              {o.login ? `@${o.login}` : o.label}
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}

/** An identity with no account signing with a key an analyzed account lists: most likely theirs. */
function KeyOf({ accounts, actions }: { accounts: PersonCard["keyOf"]; actions: CardActions }) {
  return (
    <div className="mx-3.5 mb-3 flex gap-2 rounded-lg bg-ink/[0.05] px-2.5 py-2 text-caption text-fg-muted" role="note">
      <KeyRound aria-hidden="true" className="mt-px size-3.5 shrink-0" strokeWidth={2} />
      <div className="min-w-0 flex-1">
        {accounts.map((o) => (
          <div key={o.login} className="truncate" title={`Signs with key ${o.key}, listed on @${o.login}'s GitHub profile: most likely @${o.login}`}>
            Signs with{" "}
            <button
              type="button"
              onClick={() => actions.focus([`person:${o.login.toLowerCase()}`])}
              className="nodrag font-semibold text-fg underline-offset-2 hover:underline"
            >
              @{o.login}
            </button>
            's profile key
          </div>
        ))}
      </div>
    </div>
  )
}

function keyTitle(k: SignKey, login: string | null): string {
  const what = `${fmt(k.commits)} commit${k.commits === 1 ? "" : "s"} signed with ${k.kind === "gpg" ? "GPG key" : "SSH key"} ${k.id}`
  if (!k.onProfile) return what
  return `${what}, listed on ${k.onProfile.toLowerCase() === (login ?? "").toLowerCase() ? "their" : `@${k.onProfile}'s`} GitHub profile`
}

function AnalyzedMark() {
  return (
    <span title="Analyzed in this session" className="text-fg-muted">
      <UserRoundCheck aria-label="Analyzed" className="size-3.5" strokeWidth={2} />
    </span>
  )
}

function Org({ card, actions }: { card: OrgCard; actions: CardActions }) {
  return (
    <Shell analyzed={card.analyzed}>
      <Header
        avatar={<Avatar src={card.avatar} square fallback={<Building2 aria-hidden="true" className="size-4" />} />}
        title={card.title}
        sub={[card.name, "organization"].filter(Boolean).join(" · ")}
        url={card.url}
        badge={card.analyzed ? <AnalyzedMark /> : null}
        action={
          !card.analyzed ? (
            <AnalyzeButton target={{ kind: "account", value: card.title }} from={card.from} work={card.analysis} actions={actions} />
          ) : null
        }
      />
      <Failed work={card.analysis} />
      {card.description ? <Blurb text={card.description} /> : null}
      <Facts facts={card.facts} />
      <Links links={card.links} />
      <Idents usernames={card.usernames} emails={card.emails} actions={actions} />
    </Shell>
  )
}

function Repo({ card, actions }: { card: RepoCard; actions: CardActions }) {
  return (
    <Shell analyzed={!card.analysis}>
      <Header
        avatar={
          <div className="grid size-9 shrink-0 place-items-center rounded-[9px] bg-surface text-fg-muted">
            <BookMarked aria-hidden="true" className="size-4" strokeWidth={1.75} />
          </div>
        }
        title={card.title}
        sub="repository"
        url={card.url}
        badge={
          card.secrets ? (
            <Chip tone="danger">
              <ShieldAlert aria-hidden="true" className="size-3" /> {card.secrets}
            </Chip>
          ) : null
        }
        action={
          card.analysis ? (
            <AnalyzeButton target={{ kind: "repo", value: card.title }} from={card.from} work={card.analysis} actions={actions} />
          ) : null
        }
      />
      <Failed work={card.analysis} />
      {card.description ? <Blurb text={card.description} /> : null}
      <Facts facts={card.facts} />
      {card.analysis ? null : <ScanSection scan={card.scan} />}
    </Shell>
  )
}

const SCAN_ICONS = { found: ShieldAlert, none: ShieldCheck, skipped: ShieldOff }

function ScanSection({ scan }: { scan: RepoCard["scan"] }) {
  const Icon = SCAN_ICONS[scan.state]
  return (
    <Section label="Secrets">
      <div className="flex items-start gap-2">
        <Icon
          aria-hidden="true"
          className={`mt-px size-4 shrink-0 ${scan.state === "found" ? "text-danger" : "text-fg-muted"}`}
          strokeWidth={1.75}
        />
        <div className="min-w-0">
          <div className={scan.state === "found" ? "font-medium text-danger" : "text-fg"}>{scan.title}</div>
          {scan.detail ? <div className="text-caption text-pretty text-fg-subtle">{scan.detail}</div> : null}
        </div>
      </div>
    </Section>
  )
}

const LIST_ICONS = { followers: Users, following: Users, members: Users, repos: BookMarked, gists: FileCode, starred: Star }

function List({ card, actions }: { card: ListCard; actions: CardActions }) {
  const [open, setOpen] = useState(false)
  // Clicking an item picks it: what can be done with it shows at the bottom.
  const [picked, setPicked] = useState<string | null>(null)
  const Icon = LIST_ICONS[card.icon]
  const rows = card.icon === "repos" || card.icon === "starred"
  const limit = rows || card.icon === "gists" ? 8 : 12
  const items = open ? card.items : card.items.slice(0, limit)
  const chosen = card.items.find((i) => i.key === picked) ?? null
  const pick = (key: string) => setPicked((k) => (k === key ? null : key))
  return (
    <Shell>
      <div className="flex items-center gap-2 px-3.5 pt-3 pb-2">
        <Icon
          aria-hidden="true"
          className={`size-4 ${card.icon === "starred" ? "fill-star text-star" : "text-fg-subtle"}`}
          strokeWidth={1.75}
        />
        <span className="font-semibold text-fg">{card.title}</span>
        <span className="tabular text-fg-subtle">{fmt(card.total)}</span>
        {card.note ? <span className="ml-auto text-caption text-fg-subtle">{card.note}</span> : null}
      </div>
      {card.icon === "gists" ? (
        <ul className="px-2 pb-2">
          {items.map((i) => (
            <GistRow key={i.key} item={i} />
          ))}
        </ul>
      ) : rows ? (
        items.length ? (
          <ul className="px-2 pb-2">
            {items.map((i) => (
              <RepoRow key={i.key} item={i} from={card.from} actions={actions} />
            ))}
          </ul>
        ) : null
      ) : (
        <div className="flex flex-wrap gap-1 px-3.5 pb-3">
          {items.map((i) => (
            <button
              key={i.key}
              type="button"
              aria-pressed={picked === i.key}
              onClick={() => pick(i.key)}
              title={i.opened ? `${i.label} — analyzed in this session` : i.label}
              className={`press nodrag inline-flex h-6 max-w-full items-center gap-1.5 rounded-full py-0.5 pr-2 pl-0.5 text-caption font-medium hover:bg-ink/[0.12] ${
                picked === i.key
                  ? "bg-ink/[0.16] text-fg ring-1 ring-fg/40"
                  : i.opened
                    ? "bg-ink/[0.12] text-fg"
                    : "bg-ink/[0.05] text-fg-muted"
              }`}
            >
              {i.avatar ? <img src={i.avatar} alt="" loading="lazy" className="size-5 rounded-full bg-surface" /> : null}
              <span className="truncate">{i.label}</span>
              <ItemState item={i} />
            </button>
          ))}
        </div>
      )}
      {card.items.length > limit ? <MoreButton open={open} hidden={card.items.length - limit} onClick={() => setOpen((v) => !v)} /> : null}
      {(card.sections ?? []).map((s) => (
        <SearchSectionView key={s.key} section={s} from={card.from} actions={actions} />
      ))}
      {chosen ? <ItemBar item={chosen} from={card.from} actions={actions} /> : null}
    </Shell>
  )
}

/** A gist: its description (or first file), last update, secrets found in it; opens on GitHub. */
function GistRow({ item }: { item: ListItem }) {
  return (
    <li>
      <a
        href={item.url ?? undefined}
        target="_blank"
        rel="noreferrer noopener"
        title={[item.label, item.detail].filter(Boolean).join("\n")}
        className="group/link press nodrag flex h-8 items-center gap-2 rounded-lg px-1.5 hover:bg-hover"
      >
        <span className="min-w-0 truncate text-fg-muted group-hover/link:text-fg">{item.label}</span>
        {item.tag ? (
          <Chip tone="danger" title={item.tag.title}>
            {item.tag.label}
          </Chip>
        ) : null}
        <span className="tabular ml-auto shrink-0 text-caption text-fg-subtle group-hover/link:hidden">{item.pushed}</span>
        <ArrowUpRight aria-hidden="true" className="ml-auto hidden size-3.5 shrink-0 text-fg group-hover/link:block" strokeWidth={1.75} />
      </a>
    </li>
  )
}

/** What GitHub's commit search found for one of the owner's emails: the repos it committed to beyond their own. */
function SearchSectionView({ section: s, from, actions }: { section: SearchSection; from: string; actions: CardActions }) {
  const [open, setOpen] = useState(false)
  const limit = 6
  const repos = open ? s.repos : s.repos.slice(0, limit)
  const empty = !s.repos.length && !s.accounts.length
  const info = [
    "From GitHub's commit search on this address.",
    s.own ? `${s.own} of their own repos above carry its commit count.` : null,
    s.note ? `${s.note}.` : null,
  ]
    .filter(Boolean)
    .join(" ")
  return (
    <div className="border-t border-line">
      <div className="px-3.5 pt-2.5 pb-1.5">
        <div className="flex items-center gap-1.5 text-caption">
          <GitHubMark className="size-3.5 shrink-0 text-fg-subtle" />
          <span className="shrink-0 text-fg-subtle">Commits by</span>
          <span className="nodrag min-w-0 cursor-text truncate font-mono text-[0.74rem] text-fg-muted select-text" title={s.email}>
            {s.email}
          </span>
          <span
            className="ml-auto grid size-5 shrink-0 place-items-center rounded-full text-fg-subtle hover:text-fg"
            title={info}
            aria-label={info}
            role="img"
          >
            <Info aria-hidden="true" className="size-3.5" strokeWidth={2} />
          </span>
        </div>
        {empty ? <div className="mt-0.5 text-caption text-fg-subtle">{s.own ? "Only in their repos above" : "No commit found"}</div> : null}
      </div>
      {s.accounts.length ? (
        <ul className="px-2 pb-1">
          {s.accounts.map((a) => (
            <RepoRow key={a.key} item={a} from={from || null} actions={actions} />
          ))}
        </ul>
      ) : null}
      {repos.length ? (
        <ul className="px-2 pb-2">
          {repos.map((r) => (
            <RepoRow key={r.key} item={r} from={from || null} actions={actions} />
          ))}
        </ul>
      ) : (
        <div className="pb-1" />
      )}
      {s.repos.length > limit ? <MoreButton open={open} hidden={s.repos.length - limit} onClick={() => setOpen((v) => !v)} /> : null}
    </div>
  )
}

/**
 * A repo of a list, or an organization of a user. What it shows gives way, on
 * hover or keyboard focus, to what can be done with it: analyze it (or show its
 * card), open it on GitHub.
 */
function RepoRow({ item, from, actions }: { item: ListItem; from: string | null; actions: CardActions }) {
  const low = item.target.value.toLowerCase()
  const cardIds = item.target.kind === "repo" ? [`repo:${low}`] : [`org:${low}`, `person:${low}`]
  const running = item.analysis?.state === "running"
  const inGraph = item.opened || running
  return (
    <li className="group flex h-8 items-center gap-2 rounded-lg px-1.5 hover:bg-hover focus-within:bg-hover">
      {item.avatar ? <img src={item.avatar} alt="" loading="lazy" className="size-5 shrink-0 rounded-[5px] bg-surface" /> : null}
      {item.fork ? (
        <span title="Fork" className="-mr-0.5 inline-flex shrink-0">
          <ForkMark className="size-3.5 text-fg-subtle" />
        </span>
      ) : null}
      <span className={`min-w-0 truncate ${item.opened ? "text-fg" : "text-fg-muted"}`} title={item.target.value}>
        {item.label}
      </span>
      {item.pushed ? <Chip title="Last push">{item.pushed}</Chip> : null}
      {item.tag ? <Chip title={item.tag.title}>{item.tag.label}</Chip> : null}
      {item.opened ? <Chip tone="strong">analyzed</Chip> : null}
      {running ? (
        <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-caption text-fg-muted" role="status">
          <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin-slow" />
          Analyzing…
        </span>
      ) : (
        <span className="ml-auto inline-flex shrink-0 items-center gap-2 text-caption whitespace-nowrap text-fg-subtle group-focus-within:hidden group-hover:hidden">
          {item.commits ? (
            <span title={item.commits.title} className="tabular inline-flex items-center gap-0.5 text-fg-muted">
              <GitCommitHorizontal aria-hidden="true" className="size-3.5" strokeWidth={2} />
              {fmt(item.commits.n)}
            </span>
          ) : null}
          {item.detailTitle ? <span title={item.detailTitle}>{item.detail}</span> : item.detail}
        </span>
      )}
      <span className={`hidden shrink-0 items-center gap-1 group-focus-within:flex group-hover:flex ${running ? "" : "ml-auto"}`}>
        {inGraph ? (
          <button
            type="button"
            onClick={() => actions.focus(cardIds)}
            className="press nodrag inline-flex h-6 items-center rounded-md px-2 text-caption font-medium text-fg-muted hover:bg-ink/[0.08] hover:text-fg"
          >
            Show card
          </button>
        ) : (
          <AnalyzeButton target={item.target} from={from} work={item.analysis} actions={actions} />
        )}
        <ExternalLink href={item.url} label="Open on GitHub" />
      </span>
    </li>
  )
}

/** A dot for an item opened in this session, a spinner while it is analyzed. */
function ItemState({ item }: { item: ListItem }) {
  if (item.analysis?.state === "running")
    return <LoaderCircle aria-label="Analyzing" className="size-3 shrink-0 animate-spin-slow text-fg-muted" />
  if (item.analysis?.state === "failed") return <span title="Analysis failed" className="size-1.5 shrink-0 rounded-full bg-danger" />
  if (item.opened) return <span title="Analyzed in this session" className="size-1.5 shrink-0 rounded-full bg-fg" />
  return null
}

/** What can be done with the picked item: analyze it (or show its card), or open it on GitHub. */
function ItemBar({ item, from, actions }: { item: ListItem; from: string; actions: CardActions }) {
  const low = item.target.value.toLowerCase()
  const ids = item.target.kind === "repo" ? [`repo:${low}`] : [`person:${low}`, `org:${low}`]
  return (
    <div className="rise flex items-center gap-2 border-t border-line px-3.5 py-2">
      <span className="min-w-0 flex-1 truncate font-medium text-fg" title={item.target.value}>
        {item.target.value}
      </span>
      {item.opened || item.analysis?.state === "running" ? (
        <button
          type="button"
          onClick={() => actions.focus(ids)}
          className="press nodrag inline-flex h-6 shrink-0 items-center rounded-md px-2 text-caption font-medium text-fg-muted hover:bg-hover hover:text-fg"
        >
          Show card
        </button>
      ) : (
        <AnalyzeButton target={item.target} from={from} work={item.analysis} actions={actions} />
      )}
      <ExternalLink href={item.url} label="Open on GitHub" />
    </div>
  )
}

function MoreButton({ open, hidden, onClick }: { open: boolean; hidden: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="press nodrag flex h-8 w-full items-center justify-center gap-1 border-t border-line text-caption font-medium text-fg-subtle hover:bg-hover hover:text-fg"
    >
      {open ? "Show less" : `Show ${fmt(hidden)} more`}
      <ChevronDown aria-hidden="true" className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
    </button>
  )
}

function Secrets({ card }: { card: SecretsCard }) {
  const [open, setOpen] = useState(false)
  const limit = 6
  const groups = open ? card.groups : card.groups.slice(0, limit)
  return (
    <Shell tone="danger">
      <div className="flex items-center gap-2 px-3.5 pt-3 pb-2">
        <KeyRound aria-hidden="true" className="size-4 text-danger" strokeWidth={1.75} />
        <span className="font-semibold text-fg">{card.title}</span>
        <span className="tabular text-fg-subtle">
          {card.groups.length} distinct · {fmt(card.findings)} finding{card.findings === 1 ? "" : "s"}
        </span>
      </div>
      <ul className="px-2 pb-2">
        {groups.map((g) => (
          <li key={g.key} className="flex h-8 items-center gap-2 rounded-lg px-1.5" title={`Found by ${g.engines} in ${g.where}`}>
            <span className="nodrag min-w-0 shrink cursor-text truncate font-mono text-[0.78rem] text-fg select-text">{g.shown}</span>
            {/* The type gives way first, cut with an ellipsis, never clipped mid-letter. */}
            {g.type ? (
              <span className="flex max-w-[45%] min-w-0 shrink-0">
                <span
                  title={g.type}
                  className="h-5 min-w-0 truncate rounded-md bg-ink/[0.06] px-1.5 text-caption leading-5 font-medium text-fg-muted"
                >
                  {g.type}
                </span>
              </span>
            ) : null}
            {g.verified ? <Chip tone="danger">live</Chip> : null}
            <span className="ml-auto shrink-0" />
            <ExternalLink href={g.url} label="Open the source on GitHub" />
          </li>
        ))}
      </ul>
      {card.groups.length > limit ? <MoreButton open={open} hidden={card.groups.length - limit} onClick={() => setOpen((v) => !v)} /> : null}
    </Shell>
  )
}

function Frame({ card, actions, width, height }: { card: FrameCard; actions: CardActions; width: number; height: number }) {
  const path = useRef<SVGPathElement>(null)
  useLayoutEffect(() => {
    const el = path.current
    if (el && width && height) register(card.id, el, width, height)
  }, [card.id, width, height])
  useEffect(() => {
    const el = path.current
    return () => {
      if (el) unregister(card.id, el)
    }
  }, [card.id])
  return (
    <div style={{ width, height }} className="frame rounded-[18px]">
      {/* The outline gives when a card leaves: see membrane.ts. */}
      <svg aria-hidden="true" className="membrane pointer-events-none absolute inset-0 -z-10 overflow-visible" width={width} height={height}>
        <path ref={path} d={outline(width, height, null)} />
      </svg>
      <Handles />
      <div style={{ height: FRAME_HEADER }} className="flex items-center gap-2 pr-2.5 pl-4">
        <FrameHeader card={card} actions={actions} />
      </div>
      {card.matches === 0 ? (
        <p className="px-4 text-caption text-fg-subtle">No contributor matches “{card.query.trim()}”.</p>
      ) : null}
    </div>
  )
}

/** A grid's title and count, its filter past six cards, its pages when it has more than one. */
function FrameHeader({ card, actions }: { card: FrameCard; actions: CardActions }) {
  const paged = card.pages > 1
  const filtered = card.query.trim() !== ""
  return (
    <div className="flex w-full items-center gap-2">
      <Users aria-hidden="true" className="size-4 shrink-0 text-fg-subtle" strokeWidth={1.75} />
      <span className="font-semibold text-fg">{card.title}</span>
      <span className="tabular text-fg-subtle">{filtered ? `${fmt(card.matches)} of ${fmt(card.total)}` : fmt(card.total)}</span>
      {wideHead(card.total) ? (
        <label
          className="nodrag ml-auto flex h-7 w-48 items-center gap-1.5 rounded-lg bg-ink/[0.05] px-2 text-fg-subtle focus-within:bg-ink/[0.08] focus-within:text-fg-muted"
        >
          <Search aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2} />
          <input
            type="text"
            value={card.query}
            onKeyDown={(e) => e.key === "Escape" && actions.setFilter(card.id, "")}
            onChange={(e) => actions.setFilter(card.id, e.target.value)}
            placeholder="Filter by name or email"
            aria-label="Filter contributors"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-caption text-fg outline-none placeholder:text-fg-subtle"
          />
          {card.query ? (
            <button
              type="button"
              aria-label="Clear the filter"
              title="Clear the filter"
              onClick={() => actions.setFilter(card.id, "")}
              className="press -mr-1 grid size-5 shrink-0 place-items-center rounded-md text-fg-subtle hover:bg-hover hover:text-fg"
            >
              <X aria-hidden="true" className="size-3.5" strokeWidth={2} />
            </button>
          ) : null}
        </label>
      ) : null}
      {paged ? (
        <nav aria-label="Contributor pages" className="nodrag flex items-center gap-0.5">
          <PageButton label="Previous page" disabled={card.page === 0} onClick={() => actions.setPage(card.id, card.page - 1)}>
            <ChevronLeft aria-hidden="true" className="size-4" />
          </PageButton>
          <span className="tabular min-w-[3.5rem] text-center text-caption text-fg-muted" aria-live="polite">
            {card.page + 1} / {card.pages}
          </span>
          <PageButton label="Next page" disabled={card.page >= card.pages - 1} onClick={() => actions.setPage(card.id, card.page + 1)}>
            <ChevronRight aria-hidden="true" className="size-4" />
          </PageButton>
        </nav>
      ) : null}
    </div>
  )
}

function PageButton({ label, disabled, onClick, children }: { label: string; disabled: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="press grid size-7 place-items-center rounded-lg text-fg-muted hover:bg-hover hover:text-fg disabled:opacity-30 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  )
}

// ---- what Consensus found for one email or username ----

function Consensus({ card, actions }: { card: ConsensusCard; actions: CardActions }) {
  const i = card.ident
  const profiles = i.accounts.filter((a) => a.profile)
  const bare = i.accounts.filter((a) => !a.profile)
  const failed = !i.running && i.job?.state === "failed"
  // Only a username search takes longer when deep.
  const deep = i.job?.deep && i.kind === "username" ? " deep, about 6 min" : ""
  const sub = i.running
    ? i.accounts.length
      ? `Searching again${deep ? ` (${deep.trim()})` : ""}…`
      : `Searching${deep ? ` (${deep.trim()})` : ""}…`
    : failed
      ? "Consensus failed"
      : i.accounts.length
        ? [plural(profiles.length, "profile"), bare.length ? `${bare.length} other account${bare.length === 1 ? "" : "s"}` : null]
            .filter(Boolean)
            .join(" · ")
        : "No account found"
  return (
    <Shell tone="consensus">
      {/* Consensus's color: GitHub's orange, washing down from the top. */}
      <div className="flex items-start gap-3 rounded-t-[14px] bg-gradient-to-b from-orange/[0.09] to-transparent px-3.5 pt-3.5 pb-3">
        <div className="grid size-9 shrink-0 place-items-center rounded-[9px] bg-orange/[0.14] text-orange">
          {i.running ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin-slow" /> : <ConsensusMark className="size-4" />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="nodrag w-fit max-w-full cursor-text truncate font-mono text-[0.8rem] font-medium text-fg select-text" title={i.value}>
            {i.kind === "username" ? `@${i.value}` : i.value}
          </div>
          <div className={`truncate text-caption ${failed ? "text-danger" : "text-fg-subtle"}`} role={i.running ? "status" : undefined}>
            <span className="font-medium text-orange">Consensus</span> · {sub}
          </div>
        </div>
        {/* Usernames only: an email search checks the same sites either way. */}
        {i.kind === "username" && !i.running && !failed && !i.deep && (i.ran || i.job?.state === "done") ? <DeepButton ident={i} actions={actions} /> : null}
      </div>
      {failed && i.job?.error ? <p className="-mt-1 line-clamp-3 px-3.5 pb-3 text-caption text-fg-subtle">{i.job.error}</p> : null}
      {profiles.length ? <Profiles accounts={profiles} /> : null}
      {bare.length ? (
        <Section label="Account exists" count={bare.length}>
          <div className="flex flex-wrap gap-1">
            {bare.map((a, n) => (
              <a
                key={a.url}
                href={a.url}
                target="_blank"
                rel="noreferrer noopener"
                style={{ animationDelay: `${Math.min(n, 20) * 25}ms` }}
                title={`${a.url} — account confirmed, no public profile page`}
                className="rise press nodrag inline-flex h-5 items-center rounded-md bg-orange/[0.08] px-1.5 text-caption font-medium text-fg-muted hover:bg-orange/[0.16] hover:text-orange"
              >
                {a.site}
              </a>
            ))}
          </div>
        </Section>
      ) : null}
    </Shell>
  )
}

/** After a fast search: the same lookup, on every site Consensus knows. */
function DeepButton({ ident, actions }: { ident: Ident; actions: CardActions }) {
  return (
    <button
      type="button"
      disabled={!actions.consensusReady}
      onClick={() => actions.consensus(ident.value, "deep")}
      title={
        actions.consensusReady
          ? `Search ${ident.value} again, deep: about 9,400 checks, about 6 min. This search was fast, 300 sites.`
          : "Consensus is not installed: pick Consensus lookup once in the terminal menu"
      }
      className="press nodrag inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md bg-orange/[0.12] px-2 text-caption font-medium text-fg hover:bg-orange/[0.2] disabled:opacity-40"
    >
      <Layers aria-hidden="true" className="size-3.5 text-orange" strokeWidth={2} />
      Deep search
    </button>
  )
}

function Profiles({ accounts }: { accounts: Account[] }) {
  const [open, setOpen] = useState(false)
  const limit = 8
  const shown = open ? accounts : accounts.slice(0, limit)
  return (
    <div className="border-t border-line">
      <ul className="px-2 py-1.5">
        {shown.map((a, n) => (
          <li key={a.url} className="rise" style={{ animationDelay: `${Math.min(n, 12) * 35}ms` }}>
            <a
              href={a.url}
              target="_blank"
              rel="noreferrer noopener"
              title={`${a.url}${a.confidence != null ? ` · ${Math.round(a.confidence * 100)}% confidence` : ""}`}
              className="group/link press nodrag flex h-7 items-center gap-2 rounded-lg px-1.5 hover:bg-orange/[0.08]"
            >
              <span className="shrink-0 font-medium text-fg">{a.site}</span>
              <span className="truncate text-caption text-fg-subtle">{pathOf(a.url)}</span>
              <ArrowUpRight aria-hidden="true" className="ml-auto size-3.5 shrink-0 text-fg-subtle group-hover/link:text-orange" strokeWidth={1.75} />
            </a>
          </li>
        ))}
      </ul>
      {accounts.length > limit ? <MoreButton open={open} hidden={accounts.length - limit} onClick={() => setOpen((v) => !v)} /> : null}
    </div>
  )
}

function pathOf(url: string): string {
  try {
    const u = new URL(url)
    return (u.pathname.replace(/\/+$/, "") + u.search) || u.hostname
  } catch {
    return url
  }
}

function plural(n: number, word: string) {
  return `${fmt(n)} ${word}${n === 1 ? "" : "s"}`
}

export const CardView = memo(function CardView({ id, data, width, height }: NodeProps<CardNode>) {
  const { card, actions } = data
  // Rows gain and lose their "found" line: measure the handles again.
  const update = useUpdateNodeInternals()
  const rows =
    card.kind === "person" || card.kind === "org" ? [...card.usernames, ...card.emails].map((i) => `${i.id}:${i.active}:${i.accounts.length}`).join() : ""
  useEffect(() => {
    if (rows) update(id)
  }, [id, rows, update])
  switch (card.kind) {
    case "person":
      return <Person card={card} actions={actions} />
    case "org":
      return <Org card={card} actions={actions} />
    case "repo":
      return <Repo card={card} actions={actions} />
    case "list":
      return <List card={card} actions={actions} />
    case "secrets":
      return <Secrets card={card} />
    case "frame":
      return <Frame card={card} actions={actions} width={width ?? 0} height={height ?? 0} />
    case "consensus":
      return <Consensus card={card} actions={actions} />
  }
})
