import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import {
  Background,
  BackgroundVariant,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  type Edge,
  type OnNodeDrag,
  type Viewport,
} from "@xyflow/react"
import {
  BookMarked,
  Building2,
  Check,
  ChevronUp,
  CircleAlert,
  Info,
  Layers,
  LayoutDashboard,
  LoaderCircle,
  Maximize,
  Minus,
  Moon,
  Plus,
  Regex,
  Save,
  Sun,
  Unplug,
  UserRound,
} from "lucide-react"
import {
  AuthError,
  checkGrep,
  fetchLayout,
  fetchState,
  postLayout,
  SaveExists,
  saveSession,
  startAnalysis,
  startConsensus,
  startGitHubSearch,
  startStarred,
  token,
  type Analysis,
  type Page,
  type SaveStatus,
  type SearchDepth,
  type AnalysisDepth,
  type SessionState,
} from "./api"
import { buildView, type TreeNode, type View } from "./model"
import { CARD_WIDTH, layout, type Point, type Size } from "./layout"
import { CardView, type CardActions, type CardNode } from "./cards"
import { useMotion } from "./motion"
import { FloatingEdge } from "./edges"
import { GitHubMark } from "./icons"
import * as membrane from "./membrane"
import { DrawZone, isZoneColor, ZONE_INSET, ZONE_TOP, ZoneBar, zoneAt, ZoneLayer, type Live, type Rect, type Zone, type ZoneColor, type ZoneHandlers } from "./zones"

const nodeTypes = { card: CardView }
const edgeTypes = { float: FloatingEdge }
const POLL_MS = 1500

export function App() {
  return (
    <ReactFlowProvider>
      <Graph />
    </ReactFlowProvider>
  )
}

function useSession() {
  const [state, setState] = useState<SessionState | null>(null)
  const [error, setError] = useState<"auth" | "offline" | null>(token ? null : "auth")
  const refresh = useCallback(async () => {
    try {
      const next = await fetchState()
      if (next) setState(next)
      setError(null)
    } catch (e) {
      setError(e instanceof AuthError ? "auth" : "offline")
    }
  }, [])
  useEffect(() => {
    if (!token) return
    refresh()
    const id = setInterval(refresh, POLL_MS)
    return () => clearInterval(id)
  }, [refresh])
  return { state, error, refresh }
}

/** The tree as lookups: who hangs from whom, and which grid a card sits in. */
interface Structure {
  ids: string[]
  edges: Edge[]
  parent: Map<string, string>
  children: Map<string, string[]>
  /** Grid card → its frame. */
  frameOf: Map<string, string>
  depth: Map<string, number>
  /** Changes whenever the shape of the tree does. */
  key: string
}

function structureOf(view: View | null): Structure {
  const s: Structure = { ids: [], edges: [], parent: new Map(), children: new Map(), frameOf: new Map(), depth: new Map(), key: "" }
  if (!view) return s
  const shape: string[] = []
  const visit = (n: TreeNode, parent: TreeNode | null, depth: number) => {
    s.ids.push(n.id)
    s.depth.set(n.id, depth)
    s.children.set(n.id, [...n.children.map((c) => c.id), ...(n.grid ?? [])])
    shape.push(`${n.id}${n.free ? "*" : ""}[${n.children.map((c) => c.id).join(",")}|${(n.grid ?? []).join(",")}]`)
    for (const g of n.grid ?? []) {
      s.ids.push(g)
      s.parent.set(g, n.id)
      s.frameOf.set(g, n.id)
      s.depth.set(g, depth + 1)
    }
    if (parent) {
      s.parent.set(n.id, parent.id)
      s.edges.push({
        id: `${parent.id}->${n.id}`,
        source: parent.id,
        sourceHandle: n.handle,
        target: n.id,
        // Through whichever sides face each other: a card's own cards sit under it, its pages to its right.
        type: "float",
        label: n.rel,
        labelBgPadding: [6, 3],
        labelBgBorderRadius: 6,
        className: n.id.startsWith("consensus:") ? "consensus" : undefined,
      })
    }
    for (const c of n.children) visit(c, n, depth + 1)
  }
  for (const r of view.roots) visit(r, null, 0)
  const known = new Set(s.ids)
  for (const c of view.cross)
    if (known.has(c.src) && known.has(c.dst))
      s.edges.push({ id: `x:${c.src}->${c.dst}`, source: c.src, target: c.dst, type: "float", label: c.rel, className: c.tone ? `cross ${c.tone}` : "cross",
        // Two accounts with one key: around the cards between them, never hidden behind.
        ...(c.tone === "danger" ? { data: { around: true }, labelBgPadding: [6, 3] as [number, number], labelBgBorderRadius: 6, zIndex: 2 } : {}) })
  s.key = shape.join(";")
  return s
}

const add = (a: Point, b?: Point): Point => (b ? { x: a.x + b.x, y: a.y + b.y } : a)
const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y })

/** The placement by hand: what Tidy up forgets. */
interface Placement {
  offsets: Map<string, Point>
  detached: Map<string, Point>
  pulled: Set<string>
  viewport: Viewport
}

type SavedPlacement = { offsets: [string, Point][]; detached: [string, Point][]; pulled: string[]; viewport: Viewport }

/** The layout as GitInt keeps it, for a reload or a save. */
interface SavedLayout {
  v: 2
  placement: SavedPlacement
  zones: Zone[]
  /** Each grid's page and filter. */
  grids?: { pages: [string, number][]; filters: [string, string][] }
}

/** Before v2, a save held two layouts: stacked, and rings (gone since). Only the stacked one is read. */
interface SavedLayoutV1 {
  v: 1
  layouts?: { stack?: SavedPlacement }
  zones?: Zone[]
  grids?: SavedLayout["grids"]
}

const isPoint = (p: unknown): p is Point => !!p && typeof (p as Point).x === "number" && typeof (p as Point).y === "number"

/** A layout GitInt handed back, checked: anything odd in it is left out. */
function readLayout(
  raw: unknown,
): { placement: Placement | null; zones: Zone[]; pages: Map<string, number>; filters: Map<string, string> } | null {
  const l = raw as Partial<SavedLayout> | Partial<SavedLayoutV1> | null
  if (!l || (l.v !== 1 && l.v !== 2)) return null
  const p = l.v === 2 ? (l as Partial<SavedLayout>).placement : (l as Partial<SavedLayoutV1>).layouts?.stack
  const pairs = (xs: unknown) => (Array.isArray(xs) ? xs.filter((x): x is [string, Point] => Array.isArray(x) && typeof x[0] === "string" && isPoint(x[1])) : [])
  const v = p?.viewport
  const placement: Placement | null = p
    ? {
        offsets: new Map(pairs(p.offsets)),
        detached: new Map(pairs(p.detached)),
        pulled: new Set(Array.isArray(p.pulled) ? p.pulled.filter((x) => typeof x === "string") : []),
        viewport: v && isPoint(v) && typeof v.zoom === "number" ? v : { x: 0, y: 0, zoom: 1 },
      }
    : null
  const zones = (Array.isArray(l.zones) ? l.zones : [])
    .filter((z) => z && typeof z.id === "string" && isPoint(z) && typeof z.width === "number" && typeof z.height === "number")
    .map((z) => ({
      id: z.id,
      x: z.x,
      y: z.y,
      width: z.width,
      height: z.height,
      color: isZoneColor(z.color) ? z.color : "gray",
      title: typeof z.title === "string" ? z.title : "",
      members: Object.fromEntries(Object.entries(z.members ?? {}).filter(([, p]) => isPoint(p))),
    }))
  const entries = <T,>(xs: unknown, ok: (v: unknown) => v is T) =>
    Array.isArray(xs) ? xs.filter((x): x is [string, T] => Array.isArray(x) && typeof x[0] === "string" && ok(x[1])) : []
  return {
    placement,
    zones,
    pages: new Map(entries(l.grids?.pages, (v): v is number => typeof v === "number" && v >= 0)),
    filters: new Map(entries(l.grids?.filters, (v): v is string => typeof v === "string")),
  }
}

const without = (members: Record<string, Point>, ids: string[]) => {
  if (!ids.some((id) => id in members)) return members
  const next = { ...members }
  for (const id of ids) delete next[id]
  return next
}

function Graph() {
  const { state, error, refresh } = useSession()
  const [pages, setPages] = useState<Map<string, number>>(new Map())
  const [filters, setFilters] = useState<Map<string, string>>(new Map())
  const [pending, setPending] = useState<Set<string>>(new Set())
  const [analyzing, setAnalyzing] = useState<Map<string, { kind: Analysis["kind"]; target: string; parent: string | null }>>(new Map())
  /** Cards dragged out of a grid, at their place relative to their repo's. */
  const [detached, setDetached] = useState<Map<string, Point>>(new Map())
  /** Cards dragged out of a grid, then tidied up by a reset: they stay out, laid out with the rest. */
  const [pulled, setPulled] = useState<Set<string>>(new Set())
  // The rings layout is gone: forget it was picked.
  useEffect(() => localStorage.removeItem("gitint.arrangement"), [])
  /** The card under the pointer: its links stand out, faint cross links included. */
  const [hovered, setHovered] = useState<string | null>(null)
  const [version, setVersion] = useState(0)
  const [toast, setToast] = useState<string | null>(null)
  // How deep Consensus searches from this page: fast unless changed, remembered.
  const [depth, setDepth] = useState<SearchDepth>(() => (localStorage.getItem("gitint.depth") === "deep" ? "deep" : "fast"))
  useEffect(() => localStorage.setItem("gitint.depth", depth), [depth])
  // How far analyses started from this page dig: GitInt's own (--depth, config)
  // until one is picked here, then remembered.
  const [pickedDepth, setPickedDepth] = useState<AnalysisDepth | null>(() => {
    const saved = localStorage.getItem("gitint.analysisDepth")
    return saved === "fast" || saved === "standard" || saved === "deep" ? saved : null
  })
  const analysisDepth: AnalysisDepth = pickedDepth ?? state?.depth ?? "standard"
  const pickDepth = (d: AnalysisDepth) => {
    localStorage.setItem("gitint.analysisDepth", d)
    setPickedDepth(d)
  }
  // A regex the secret scan of repos analyzed from now on also looks for, as `--grep`.
  const [grep, setGrep] = useState<GrepSetting>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("gitint.grep") ?? "{}")
      return { on: Boolean(saved.on), pattern: String(saved.pattern ?? ""), check: { ok: false, error: "" } }
    } catch {
      return { on: false, pattern: "", check: { ok: false, error: "" } }
    }
  })
  useEffect(() => {
    localStorage.setItem("gitint.grep", JSON.stringify({ on: grep.on, pattern: grep.pattern }))
    if (!grep.pattern) return
    // Checked by GitInt, with the engine that will run it.
    const id = setTimeout(async () => {
      const check = await checkGrep(grep.pattern).catch(() => ({ ok: false, error: "GitInt can't be reached" }))
      setGrep((g) => (g.pattern === grep.pattern ? { ...g, check } : g))
    }, 300)
    return () => clearTimeout(id)
  }, [grep.on, grep.pattern])
  const activeGrep = grep.on && grep.pattern && grep.check.ok ? grep.pattern : null
  /** Zones drawn on the canvas, and the cards pinned to each. */
  const [zones, setZones] = useState<Zone[]>([])
  /** A zone being moved or resized, drawn there until let go. */
  const [live, setLive] = useState<Live | null>(null)
  const [editingZone, setEditingZone] = useState<string | null>(null)
  /** The zone a dragged card would be dropped in, and the one that just took one. */
  const [dropZone, setDropZone] = useState<string | null>(null)
  const [takenZone, setTakenZone] = useState<string | null>(null)
  const [drawing, setDrawing] = useState(false)
  const [zoneColor, setZoneColor] = useState<ZoneColor>(() => {
    const saved = localStorage.getItem("gitint.zoneColor")
    return isZoneColor(saved) ? saved : "blue"
  })
  useEffect(() => localStorage.setItem("gitint.zoneColor", zoneColor), [zoneColor])
  /** Cards pinned to a zone, where they are. */
  const pins = useMemo(() => {
    const m = new Map<string, { zone: string; at: Point }>()
    for (const z of zones) for (const [id, rel] of Object.entries(z.members)) m.set(id, { zone: z.id, at: { x: z.x + rel.x, y: z.y + rel.y } })
    return m
  }, [zones])
  const pinsKey = useMemo(() => [...pins].map(([id, p]) => `${id}@${p.at.x.toFixed(1)},${p.at.y.toFixed(1)}`).join(";"), [pins])
  const [theme, setTheme] = useState<"dark" | "light">(() => (document.documentElement.dataset.theme === "light" ? "light" : "dark"))
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem("gitint.theme", theme)
  }, [theme])
  const flow = useReactFlow()

  const view: View | null = useMemo(
    () => (state ? buildView(state, { pages, filters, pending, analyzing, detached: new Set(detached.keys()), pulled }) : null),
    [state, pages, filters, pending, analyzing, detached, pulled],
  )
  const structure = useMemo(() => structureOf(view), [view])

  // Targets clicked but not yet reported by GitInt.
  useEffect(() => {
    if (!state) return
    setPending((p) => {
      const next = new Set(
        [...p].filter((t) =>
          t.startsWith("github:") ? !state.searches?.[t.slice(7)] : t.startsWith("starred:") ? !state.starred?.[t.slice(8)] : !state.jobs[t],
        ),
      )
      return next.size === p.size ? p : next
    })
    setAnalyzing((m) => {
      const next = new Map([...m].filter(([k]) => !state.analyses?.[k]))
      return next.size === m.size ? m : next
    })
  }, [state])

  useEffect(() => {
    if (!toast) return
    const id = setTimeout(() => setToast(null), 6000)
    return () => clearTimeout(id)
  }, [toast])

  /** A card to bring into view once it has its place: candidates, the first one found wins. */
  const reveal = useRef<((view: View) => string | undefined) | null>(null)

  const [nodes, setNodes, onNodesChange] = useNodesState<CardNode>([])
  const motion = useMotion(nodes, setNodes, structure)

  const actions: CardActions = useMemo(
    () => ({
      consensusReady: state?.consensus ?? false,
      setPage: (id, page) => {
        motion.turn(id, page - (pages.get(id) ?? 0))
        setPages((m) => new Map(m).set(id, page))
      },
      setFilter: (id, query) => {
        setFilters((m) => new Map(m).set(id, query))
        setPages((m) => new Map(m).set(id, 0))
      },
      consensus: async (target, mode = depth) => {
        const key = target.toLowerCase()
        setPending((p) => new Set(p).add(key))
        try {
          await startConsensus(target, mode)
          refresh()
        } catch (e) {
          setPending((p) => {
            const next = new Set(p)
            next.delete(key)
            return next
          })
          setToast(e instanceof Error ? e.message : String(e))
        }
      },
      githubSearch: async (targets) => {
        const keys = targets.map((t) => `github:${t.toLowerCase()}`)
        setPending((p) => new Set([...p, ...keys]))
        for (const target of targets) {
          try {
            await startGitHubSearch(target, analysisDepth)
          } catch (e) {
            setPending((p) => {
              const next = new Set(p)
              next.delete(`github:${target.toLowerCase()}`)
              return next
            })
            setToast(e instanceof Error ? e.message : String(e))
            break
          }
        }
        refresh()
      },
      starred: async (login) => {
        const key = `starred:${login.toLowerCase()}`
        setPending((p) => new Set(p).add(key))
        try {
          await startStarred(login, analysisDepth)
          refresh()
        } catch (e) {
          setPending((p) => {
            const next = new Set(p)
            next.delete(key)
            return next
          })
          setToast(e instanceof Error ? e.message : String(e))
        }
      },
      analyzeReady: state?.analyze ?? false,
      analyze: async (target, from) => {
        const key = `${target.kind}:${target.value.toLowerCase()}`
        setAnalyzing((m) => new Map(m).set(key, { kind: target.kind, target: target.value, parent: from }))
        const low = target.value.toLowerCase()
        const ids = target.kind === "repo" ? [`repo:${low}`] : [`person:${low}`, `org:${low}`]
        reveal.current = (v) => ids.find((id) => v.cards.has(id))
        try {
          await startAnalysis(target.kind, target.value, from, target.kind === "repo" ? activeGrep : null, analysisDepth)
          refresh()
        } catch (e) {
          setAnalyzing((m) => {
            const next = new Map(m)
            next.delete(key)
            return next
          })
          setToast(e instanceof Error ? e.message : String(e))
        }
      },
      focus: (ids) => {
        const n = ids.map((id) => flow.getNode(id)).find(Boolean)
        if (!n) return
        const w = n.measured?.width ?? CARD_WIDTH
        const h = Math.min(n.measured?.height ?? 200, 400)
        flow.setCenter(n.position.x + w / 2, n.position.y + h / 2, { zoom: Math.max(flow.getZoom(), 0.8), duration: 500 })
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state?.consensus, state?.analyze, refresh, pages, depth, activeGrep, analysisDepth],
  )

  // ---- nodes: render first, measure, then lay out and animate ----

  /** Moves made by hand, added to the layout's place of a card and everything hanging from it. */
  const offsets = useRef(new Map<string, Point>())
  /** Where each card was last sent: grids and drops are measured against it. */
  const final = useRef(new Map<string, Point>())
  /** The layout's own place of each card, and the moves it inherits from above: to turn a pin back into a move. */
  const layoutAt = useRef(new Map<string, Point>())
  const inherited = useRef(new Map<string, Point>())

  useEffect(() => {
    if (!view) return
    motion.sync(structure.ids, (id, old) => {
      const card = view.cards.get(id)!
      return {
        ...(old ?? { position: { x: 0, y: 0 } }),
        id,
        type: "card",
        data: { card, actions },
        draggable: true,
        selectable: false,
        zIndex: card.kind === "frame" ? 0 : 1,
      } as CardNode
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, structure, actions])

  const signature = useMemo(() => {
    let ready = true
    const parts: string[] = [structure.key, String(version), pinsKey]
    const byId = new Map(nodes.map((n) => [n.id, n]))
    for (const id of structure.ids) {
      const n = byId.get(id)
      if (!n) return null
      if (n.data.card.kind === "frame") continue
      if (!n.measured?.height) ready = false
      parts.push(`${id}:${n.measured?.height ?? 0}`)
    }
    return ready && structure.ids.length ? parts.join(",") : null
  }, [nodes, structure, version, pinsKey])

  const lastPages = useRef(0)
  const fitted = useRef(false)

  useEffect(() => {
    if (!signature || !view) return
    const sizes = new Map<string, Size>()
    for (const n of nodes) if (n.measured?.width) sizes.set(n.id, { width: n.measured.width, height: n.measured.height! })
    const { positions, frames } = layout(view.roots, (id) => sizes.get(id), (id) => detached.get(id))

    // The layout's places plus the moves made by hand, inherited down the tree. A
    // card pinned to a zone is where the zone holds it, and what hangs from it follows.
    const targets = new Map<string, Point>()
    layoutAt.current = positions
    const visit = (n: TreeNode, acc: Point) => {
      inherited.current.set(n.id, acc)
      const pin = pins.get(n.id)
      const o = pin ? sub(pin.at, positions.get(n.id)!) : add(acc, offsets.current.get(n.id))
      targets.set(n.id, add(positions.get(n.id)!, o))
      for (const g of n.grid ?? []) targets.set(g, add(positions.get(g)!, o))
      for (const c of n.children) visit(c, o)
    }
    for (const r of view.roots) visit(r, { x: 0, y: 0 })
    if (fitted.current) makeRoom(targets, sizes, frames)
    final.current = targets

    const first = !fitted.current
    motion.place(targets, frames, { first, sizes })

    const pagesNow = state?.pages ?? []
    requestAnimationFrame(() => {
      if (first) {
        fitted.current = true
        lastPages.current = pagesNow.length
        // As it was left, if GitInt kept it (a reload, an opened save).
        if (savedViewport.current) flow.setViewport(savedViewport.current)
        else frameStart(flow, targets, pagesNow)
        savedViewport.current = null
        // Zones from before their cards kept clear of the head: fitted now that the cards have their size.
        setZones((zs) => {
          const fitted = zs.map((z) => fitZone(z))
          return JSON.stringify(fitted) === JSON.stringify(zs) ? zs : fitted
        })
        return
      }
      if (pagesNow.length > lastPages.current) {
        lastPages.current = pagesNow.length
        const p = targets.get(pagesNow[pagesNow.length - 1].id)
        if (p) flow.setCenter(p.x + 300, p.y + 200, { zoom: Math.max(flow.getZoom(), 0.7), duration: 600 })
        return
      }
      // A page asked for from this page: bring it into view if it is not. (Not a
      // Consensus card: it appears next to its row, the view stays where it is.)
      const want = reveal.current
      if (!want) return
      const id = want(view)
      const p = id ? targets.get(id) : undefined
      if (!id || !p) return
      reveal.current = null
      // Along with the cards, at their pace: the view does not move after they have landed.
      ensureVisible(flow, p, sizes.get(id) ?? { width: CARD_WIDTH, height: 180 }, Math.max(560, motion.remaining()))
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature])

  /** Each card's height at the last layout: one that grew may now cover another. */
  const heights = useRef(new Map<string, number>())

  /**
   * The layout keeps its own cards apart, not from the ones pinned to a zone or
   * moved by hand. A card that just came in (a Consensus card, a new page) or
   * grew, and now covers another or a zone's head, moves to the nearest free place, down first,
   * with what hangs from it; the move is kept, as if made by hand.
   */
  const makeRoom = (targets: Map<string, Point>, sizes: Map<string, Size>, frames: Map<string, Size>) => {
    const GAP = 16
    const STEP = 24
    const sizeOf = (id: string) => frames.get(id) ?? sizes.get(id)
    const before = heights.current
    heights.current = new Map([...targets.keys()].map((id) => [id, sizeOf(id)?.height ?? 0]))
    const moving = [...targets.keys()].filter((id) => {
      if (structure.frameOf.has(id) || pins.has(id)) return false
      const was = before.get(id)
      return !final.current.has(id) || (was !== undefined && (sizeOf(id)?.height ?? 0) > was + 1)
    })
    if (!moving.length) return
    // What hangs from a card moves with it: never in its own way.
    const subtree = (id: string) => {
      const out = new Set([id])
      const stack = [...(structure.children.get(id) ?? [])]
      while (stack.length) {
        const c = stack.pop()!
        if (pins.has(c) || out.has(c)) continue
        out.add(c)
        stack.push(...(structure.children.get(c) ?? []))
      }
      return out
    }
    for (const id of moving) {
      const at = targets.get(id)
      const size = sizeOf(id)
      if (!at || !size) continue
      const own = subtree(id)
      const others: { x: number; y: number; w: number; h: number }[] = []
      for (const [o, p] of targets) {
        if (own.has(o) || structure.frameOf.has(o)) continue
        const sz = sizeOf(o)
        if (sz) others.push({ x: p.x, y: p.y, w: sz.width, h: sz.height })
      }
      // Nor over a zone's head: its title, colors and bin stay in view.
      for (const z of zones) others.push({ x: z.x, y: z.y, w: z.width, h: ZONE_TOP })
      const clear = (y: number) =>
        others.every((r) => at.x + size.width + GAP <= r.x || r.x + r.w + GAP <= at.x || y + size.height + GAP <= r.y || r.y + r.h + GAP <= y)
      if (clear(at.y)) continue
      let dy = 0
      for (let k = 1; k <= 120 && !dy; k++) {
        if (clear(at.y + k * STEP)) dy = k * STEP
        else if (clear(at.y - k * STEP)) dy = -k * STEP
      }
      if (!dy) continue
      for (const c of own) {
        const p = targets.get(c)
        if (p) targets.set(c, { x: p.x, y: p.y + dy })
      }
      offsets.current.set(id, add(offsets.current.get(id) ?? { x: 0, y: 0 }, { x: 0, y: dy }))
    }
    persist()
  }

  // ---- dragging: a card takes what hangs from it along; grid cards can be pulled out ----

  const drag = useRef<{
    id: string
    start: Point
    followers: Map<string, Point>
    frame: string | null
    /** The frame a free card can be dropped back into. */
    home: string | null
    outside: boolean
    over: boolean
    /** The zone it is pinned to, and how it stands with it: inside, held by its outline, or free. */
    zone: string | null
    hold: membrane.Hold
    /** The zone it would be dropped in. */
    target: string | null
  } | null>(null)

  const frameRect = (frameId: string) => {
    const f = flow.getNode(frameId)
    return f ? { x: f.position.x, y: f.position.y, width: f.width ?? 0, height: f.height ?? 0 } : null
  }
  const centerOf = (id: string, p: Point) => {
    const n = flow.getNode(id)
    return { x: p.x + (n?.measured?.width ?? CARD_WIDTH) / 2, y: p.y + (n?.measured?.height ?? 120) / 2 }
  }
  /** Whether a point is on a grid, or this close to it. */
  const onFrame = (p: Point, frameId: string, margin = 0) => {
    const r = frameRect(frameId)
    if (!r) return false
    return p.x >= r.x - margin && p.x <= r.x + r.width + margin && p.y >= r.y - margin && p.y <= r.y + r.height + margin
  }

  /** What hangs from a card and moves with it: not the cards pinned to a zone, which stay in it. */
  const descendants = (id: string) => {
    const out: string[] = []
    const stack = [...(structure.children.get(id) ?? [])]
    while (stack.length) {
      const c = stack.pop()!
      if (pins.has(c)) continue
      out.push(c)
      stack.push(...(structure.children.get(c) ?? []))
    }
    return out
  }

  const onNodeDragStart: OnNodeDrag<CardNode> = (_, node) => {
    const followers = new Map<string, Point>()
    for (const d of descendants(node.id)) {
      const n = flow.getNode(d)
      if (n) followers.set(d, { ...n.position })
    }
    const frame = structure.frameOf.get(node.id) ?? null
    const parent = structure.parent.get(node.id)
    const home = (detached.has(node.id) || pulled.has(node.id)) && parent ? `frame:${parent}:contributors` : null
    const zone = frame ? null : (pins.get(node.id)?.zone ?? null)
    drag.current = { id: node.id, start: { ...node.position }, followers, frame, home, outside: false, over: false, zone, hold: "inside", target: null }
    motion.hold([node.id, ...followers.keys()])
    motion.lift(node.id, true)
  }

  const onNodeDrag: OnNodeDrag<CardNode> = (_, node) => {
    const d = drag.current
    if (!d || d.id !== node.id) return
    const delta = sub(node.position, d.start)
    if (d.followers.size) motion.move(new Map([...d.followers].map(([id, p]) => [id, add(p, delta)])))
    const c = centerOf(node.id, node.position)
    const f = d.frame ? frameRect(d.frame) : null
    if (d.frame && f) {
      // The grid's outline wraps the card on its way out and holds it, until the
      // card is far enough out to break free.
      const n = flow.getNode(node.id)
      const card = { ...node.position, width: n?.measured?.width ?? CARD_WIDTH, height: n?.measured?.height ?? 120 }
      const free = membrane.track(d.frame, f, card) === "free"
      d.outside = free
    }
    if (d.home) {
      const over = onFrame(c, d.home)
      if (over !== d.over) {
        d.over = over
        motion.toggle(d.home, "dropzone", over)
      }
    }
    if (d.zone) {
      // Its zone's outline holds it on its way out, as a grid's does.
      const z = zones.find((x) => x.id === d.zone)
      const n = flow.getNode(node.id)
      if (z) d.hold = membrane.track(z.id, z, { ...node.position, width: n?.measured?.width ?? CARD_WIDTH, height: n?.measured?.height ?? 120 })
    }
    // Out of its grid or its zone, over another zone: it would be dropped in it.
    const free = (!d.frame || d.outside) && (!d.zone || d.hold === "free") && !(d.home && d.over)
    const target = free ? (zoneAt(zones, c, d.zone)?.id ?? null) : null
    if (target !== d.target) {
      d.target = target
      setDropZone(target)
    }
  }

  /** Pins a card to a zone, there (out of any other). */
  const pinTo = (zone: string, id: string, at: Point) => {
    setZones((zs) => zs.map((z) => (z.id === zone ? fitZone({ ...z, members: { ...z.members, [id]: sub(at, z) } }, [id]) : { ...z, members: without(z.members, [id]) })))
  }
  /**
   * A zone is as big as it was drawn or resized, never bigger by itself. Its cards
   * stay under its head and in from its left edge, so its title, colors and bin
   * always show: a card in the way glides there. The ones just put in it (`placing`)
   * are kept in from its right and bottom edges too, as far as they fit; a card
   * that grows afterwards may stick out of it.
   */
  const fitZone = (z: Zone, placing: string[] = []): Zone => {
    const members: Record<string, Point> = {}
    for (const [id, p] of Object.entries(z.members)) {
      let { x, y } = p
      const n = placing.includes(id) ? flow.getNode(id) : undefined
      if (n) {
        x = Math.min(x, z.width - (n.measured?.width ?? n.width ?? CARD_WIDTH) - ZONE_INSET)
        y = Math.min(y, z.height - (n.measured?.height ?? n.height ?? 120) - ZONE_INSET)
      }
      members[id] = { x: Math.max(x, ZONE_INSET), y: Math.max(y, ZONE_TOP) }
    }
    return { ...z, members }
  }
  /** Unpins cards; they stay where they are, as if moved there by hand. */
  const unpin = (ids: string[], at: (id: string) => Point | undefined) => {
    for (const id of ids) {
      const p = at(id)
      const base = layoutAt.current.get(id)
      const inh = inherited.current.get(id)
      if (p && base && inh) offsets.current.set(id, sub(sub(p, base), inh))
    }
    setZones((zs) => zs.map((z) => ({ ...z, members: without(z.members, ids) })))
  }
  const takenTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const flashZone = (id: string) => {
    setTakenZone(null)
    requestAnimationFrame(() => setTakenZone(id))
    clearTimeout(takenTimer.current)
    takenTimer.current = setTimeout(() => setTakenZone(null), 700)
  }

  const onNodeDragStop: OnNodeDrag<CardNode> = (_, node) => {
    const d = drag.current
    drag.current = null
    if (!d || d.id !== node.id) return
    motion.lift(node.id, false)
    motion.release()
    const delta = sub(node.position, d.start)
    if (d.home) motion.toggle(d.home, "dropzone", false)
    setDropZone(null)
    persist()
    const moved = () => {
      for (const id of [node.id, ...d.followers.keys()]) {
        const f = final.current.get(id)
        if (f) final.current.set(id, add(f, delta))
      }
    }
    const target = d.target

    if (d.frame) {
      // Let go while still held: the outline pulls it back into the grid.
      if (!d.outside) membrane.letGo(d.frame)
      const repo = structure.parent.get(d.frame)
      const repoAt = repo ? flow.getNode(repo)?.position : undefined
      if (d.outside && repo && repoAt) {
        // Out of the grid: it stays where it was dropped, linked to its repo.
        offsets.current.delete(node.id)
        setDetached((m) => new Map(m).set(node.id, sub(node.position, repoAt)))
        // Dropped in a zone: pinned to it.
        if (target) {
          pinTo(target, node.id, node.position)
          flashZone(target)
        }
      } else {
        motion.settle(node.id, final.current.get(node.id) ?? d.start)
      }
      return
    }
    if (d.home && d.over) {
      // Dropped back on its grid: it takes its place among the others again.
      offsets.current.delete(node.id)
      if (pins.has(node.id)) setZones((zs) => zs.map((z) => ({ ...z, members: without(z.members, [node.id]) })))
      setDetached((m) => {
        const next = new Map(m)
        next.delete(node.id)
        return next
      })
      setPulled((m) => {
        const next = new Set(m)
        next.delete(node.id)
        return next
      })
      motion.flash(d.home, "taken", 600)
      return
    }
    if (d.zone && d.hold === "held") {
      // Let go while its zone still held it: back in, where it was.
      membrane.letGo(d.zone)
      for (const id of [node.id, ...d.followers.keys()]) motion.settle(id, final.current.get(id) ?? d.start)
      return
    }
    if (target) {
      // Dropped in a zone: pinned to it, there.
      pinTo(target, node.id, node.position)
      flashZone(target)
      moved()
      return
    }
    if (d.zone) {
      if (d.hold === "free") unpin([node.id], () => node.position)
      // Moved within its zone: pinned there.
      else pinTo(d.zone, node.id, node.position)
      moved()
      return
    }
    const o = offsets.current.get(node.id) ?? { x: 0, y: 0 }
    offsets.current.set(node.id, add(o, delta))
    for (const id of [node.id, ...d.followers.keys()]) {
      const f = final.current.get(id)
      if (f) final.current.set(id, add(f, delta))
    }
  }

  /** Every card to a clean place: moves by hand forgotten, cards pulled out of a grid stay out, tidied up. */
  const resetLayout = () => {
    offsets.current.clear()
    if (detached.size) setPulled((m) => new Set([...m, ...detached.keys()]))
    setDetached(new Map())
    setVersion((v) => v + 1)
    persist()
  }

  // ---- zones ----

  const createZone = (rect: Rect) => {
    const id = `zone:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    // The cards whose middle is inside: pinned to it (out of any other zone).
    const members: Record<string, Point> = {}
    for (const nid of structure.ids) {
      if (structure.frameOf.has(nid)) continue
      const n = flow.getNode(nid)
      if (!n) continue
      const at = final.current.get(nid) ?? n.position
      const w = n.measured?.width ?? n.width ?? CARD_WIDTH
      const h = n.measured?.height ?? n.height ?? 120
      const c = { x: at.x + w / 2, y: at.y + h / 2 }
      if (c.x >= rect.x && c.x <= rect.x + rect.width && c.y >= rect.y && c.y <= rect.y + rect.height) members[nid] = sub(at, rect)
    }
    const ids = Object.keys(members)
    setZones((zs) => [...zs.map((z) => ({ ...z, members: without(z.members, ids) })), fitZone({ id, ...rect, color: zoneColor, title: "", members }, ids)])
    setDrawing(false)
    setEditingZone(id)
    if (ids.length) flashZone(id)
  }

  /** The cards a zone carries along: its own, and what hangs from them. */
  const zoneDrag = useRef<Map<string, Point> | null>(null)
  const zoneOn: ZoneHandlers = {
    dragStart: (id) => {
      const z = zones.find((x) => x.id === id)
      if (!z) return
      const starts = new Map<string, Point>()
      for (const m of Object.keys(z.members))
        for (const c of [m, ...descendants(m)]) {
          const n = flow.getNode(c)
          if (n) starts.set(c, { ...n.position })
        }
      zoneDrag.current = starts
      motion.hold([...starts.keys()])
    },
    drag: (id, dx, dy) => {
      setLive({ id, dx, dy })
      const starts = zoneDrag.current
      if (starts) motion.move(new Map([...starts].map(([c, p]) => [c, { x: p.x + dx, y: p.y + dy }])))
    },
    dragEnd: (id, dx, dy) => {
      const starts = zoneDrag.current
      zoneDrag.current = null
      motion.release()
      setLive(null)
      if (!dx && !dy) return
      for (const c of starts?.keys() ?? []) {
        const f = final.current.get(c)
        if (f) final.current.set(c, { x: f.x + dx, y: f.y + dy })
      }
      setZones((zs) => zs.map((z) => (z.id === id ? fitZone({ ...z, x: z.x + dx, y: z.y + dy }) : z)))
    },
    resize: (id, rect) => setLive({ id, rect }),
    resizeEnd: (id, rect) => {
      setLive(null)
      // Its cards stay where they are: their place from its corner changes with it.
      setZones((zs) =>
        zs.map((z) =>
          z.id !== id
            ? z
            : {
                ...z,
                ...rect,
                members: Object.fromEntries(Object.entries(z.members).map(([m, p]) => [m, { x: p.x + z.x - rect.x, y: p.y + z.y - rect.y }])),
              },
        ),
      )
    },
    content: (id) => {
      const z = zones.find((x) => x.id === id)
      if (!z) return null
      let x1 = Infinity
      let y1 = Infinity
      let x2 = -Infinity
      let y2 = -Infinity
      for (const [m, p] of Object.entries(z.members)) {
        const n = flow.getNode(m)
        if (!n) continue
        const w = n.measured?.width ?? n.width ?? CARD_WIDTH
        const h = n.measured?.height ?? n.height ?? 120
        x1 = Math.min(x1, z.x + p.x)
        y1 = Math.min(y1, z.y + p.y)
        x2 = Math.max(x2, z.x + p.x + w)
        y2 = Math.max(y2, z.y + p.y + h)
      }
      return x1 === Infinity ? null : { x: x1, y: y1, width: x2 - x1, height: y2 - y1 }
    },
    title: (id, title) => setZones((zs) => zs.map((z) => (z.id === id ? { ...z, title } : z))),
    color: (id, color) => setZones((zs) => zs.map((z) => (z.id === id ? { ...z, color } : z))),
    remove: (id) => {
      const z = zones.find((x) => x.id === id)
      if (!z) return
      // Its cards stay where they are.
      unpin(Object.keys(z.members), (m) => (z.members[m] ? add(z, z.members[m]) : undefined))
      setZones((zs) => zs.filter((x) => x.id !== id))
      if (editingZone === id) setEditingZone(null)
    },
  }

  // ---- the layout, kept by GitInt: a reload finds it again, a save holds it ----

  /** Restored from GitInt before the first layout: undefined until asked. */
  const [restored, setRestored] = useState(!token)
  const savedViewport = useRef<Viewport | null>(null)
  useEffect(() => {
    if (!token) return
    let gone = false
    fetchLayout()
      .then((raw) => {
        const l = gone ? null : readLayout(raw)
        if (!l) return
        const cur = l.placement
        offsets.current = new Map(cur?.offsets ?? [])
        setDetached(new Map(cur?.detached ?? []))
        setPulled(new Set(cur?.pulled ?? []))
        savedViewport.current = cur?.viewport ?? null
        setZones(l.zones)
        setPages(l.pages)
        setFilters(l.filters)
      })
      .catch(() => {})
      .finally(() => {
        if (!gone) setRestored(true)
      })
    return () => {
      gone = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const latest = useRef({ detached, pulled, zones, pages, filters })
  latest.current = { detached, pulled, zones, pages, filters }
  const layoutNow = (): SavedLayout => {
    const { detached: det, pulled: pul, zones: zs, pages: pg, filters: fl } = latest.current
    const placement = { offsets: [...offsets.current], detached: [...det], pulled: [...pul], viewport: flow.getViewport() }
    return { v: 2, placement, zones: zs, grids: { pages: [...pg], filters: [...fl] } }
  }
  const persistTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  /** Sends the layout to GitInt a moment after the last change (once the first layout is done). */
  const persist = () => {
    if (!fitted.current) return
    clearTimeout(persistTimer.current)
    persistTimer.current = setTimeout(() => postLayout(layoutNow()).catch(() => {}), 500)
  }
  const flushLayout = async () => {
    clearTimeout(persistTimer.current)
    if (fitted.current) await postLayout(layoutNow()).catch(() => {})
  }
  useEffect(() => {
    persist()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zones, detached, pulled, pages, filters])

  const save = async (name: string | null, replace: boolean) => {
    await flushLayout()
    const saved = await saveSession(name, replace)
    refresh()
    setToast(`Saved as ${saved.name}. Open it again from: gitint saves`)
  }

  const edges = useMemo(
    () =>
      hovered
        ? motion.edges.map((e) => (e.source === hovered || e.target === hovered ? { ...e, className: `${e.className ?? ""} hot` } : e))
        : motion.edges,
    [motion.edges, hovered],
  )

  const focus = (page: Page) => {
    const n = flow.getNode(page.id)
    if (n) flow.setCenter(n.position.x + 160, n.position.y + 120, { zoom: 0.95, duration: 450 })
  }

  return (
    <div className="flex h-full flex-col">
      <TopBar
        state={state}
        error={error}
        onPage={focus}
        theme={theme}
        onTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
        onSave={save}
      />
      <main className="relative min-h-0 flex-1">
        {error === "auth" ? (
          <Empty title="Open the link printed by GitInt" body="This page needs the link with its key, shown at the top of every page in the terminal." />
        ) : !state || !restored ? (
          <Empty title="Connecting to GitInt…" />
        ) : !state.pages.length ? (
          <Empty
            title={state.busy ? `${state.busy}…` : "Nothing explored yet"}
            body="The first page appears here as soon as its analysis is done in the terminal."
            busy={Boolean(state.busy)}
          />
        ) : (
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onNodeDragStart={onNodeDragStart}
            onNodeDrag={onNodeDrag}
            onNodeDragStop={onNodeDragStop}
            onNodeMouseEnter={(_, n) => setHovered(n.id)}
            onNodeMouseLeave={() => setHovered(null)}
            onMoveEnd={() => persist()}
            nodesConnectable={false}
            elementsSelectable={false}
            nodeDragThreshold={4}
            deleteKeyCode={null}
            minZoom={0.1}
            maxZoom={1.6}
            panOnScroll
            zoomOnDoubleClick={false}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1.3} />
            <ZoneLayer zones={zones} live={live} editing={editingZone} onEditing={setEditingZone} drop={dropZone} taken={takenZone} on={zoneOn} />
            {drawing ? <DrawZone color={zoneColor} onDraw={createZone} onCancel={() => setDrawing(false)} /> : null}
            <Panel position="bottom-center">
              <ZoneBar armed={drawing} color={zoneColor} onArm={setDrawing} onColor={setZoneColor} />
            </Panel>
            <Panel position="bottom-left">
              <div role="toolbar" aria-label="View" aria-orientation="vertical" className="flex flex-col rounded-[10px] bg-raised shadow-raised">
                <MapButton title="Zoom in" body="Closer to the cards" onClick={() => flow.zoomIn({ duration: 200 })}>
                  <Plus aria-hidden="true" className="size-3.5" strokeWidth={2} />
                </MapButton>
                <MapButton title="Zoom out" body="Further back, to see more" onClick={() => flow.zoomOut({ duration: 200 })}>
                  <Minus aria-hidden="true" className="size-3.5" strokeWidth={2} />
                </MapButton>
                <MapButton title="Show everything" body="Every card in view at once" onClick={() => flow.fitView({ padding: 0.08, duration: 400 })}>
                  <Maximize aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
                </MapButton>
                <MapButton title="Tidy up" body="Every card back to a clean place. Cards in a zone stay there." onClick={resetLayout}>
                  <LayoutDashboard aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
                </MapButton>
              </div>
            </Panel>
            <MiniMap
              position="bottom-right"
              pannable
              zoomable
              style={{ width: PANEL_WIDTH, height: MINIMAP_HEIGHT }}
              bgColor={theme === "dark" ? "oklch(0.178 0 0)" : "oklch(0.99 0 0)"}
              maskColor={theme === "dark" ? "oklch(0.145 0 0 / 0.7)" : "oklch(0.975 0 0 / 0.7)"}
              nodeColor={(n) => {
                const frame = (n as CardNode).data.card.kind === "frame"
                return theme === "dark" ? (frame ? "oklch(1 0 0 / 0.04)" : "oklch(1 0 0 / 0.22)") : frame ? "oklch(0 0 0 / 0.04)" : "oklch(0 0 0 / 0.16)"
              }}
              nodeBorderRadius={6}
            />
            <Tools depth={depth} onDepth={setDepth} grep={grep} onGrep={setGrep} analysisDepth={analysisDepth} onAnalysisDepth={pickDepth} />
          </ReactFlow>
        )}
        {toast ? (
          <div role="alert" className="absolute bottom-24 left-1/2 max-w-md -translate-x-1/2 rounded-xl bg-raised px-4 py-2.5 text-ui text-fg shadow-overlay">
            {toast}
          </div>
        ) : null}
      </main>
    </div>
  )
}

/** A button of the view toolbar, its name and what it does shown beside it on hover. */
function MapButton({ title, body, onClick, children }: { title: string; body: string; onClick: () => void; children: ReactNode }) {
  return (
    <div className="group relative border-b border-line last:border-b-0">
      <button
        type="button"
        aria-label={title}
        aria-description={body}
        onClick={onClick}
        className="press grid size-[30px] place-items-center text-fg-muted group-first:rounded-t-[10px] group-last:rounded-b-[10px] hover:bg-hover hover:text-fg"
      >
        {children}
      </button>
      {/* After a short pause, so moving across the toolbar doesn't flash every tip. */}
      <span
        role="tooltip"
        className="pointer-events-none invisible absolute bottom-0 left-full z-20 ml-2 w-max max-w-60 rounded-md bg-raised px-2 py-1.5 text-caption text-fg-muted opacity-0 shadow-overlay transition-opacity duration-150 group-hover:visible group-hover:opacity-100 group-hover:delay-300 group-has-[:focus-visible]:visible group-has-[:focus-visible]:opacity-100"
      >
        <b className="block font-semibold text-fg">{title}</b>
        {body}
      </span>
    </div>
  )
}

/** The whole graph when it fits readably, otherwise its start at a readable zoom. */
function frameStart(
  flow: ReturnType<typeof useReactFlow>,
  positions: Map<string, Point>,
  pages: Page[],
) {
  const bounds = flow.getNodesBounds([...flow.getNodes()])
  const el = document.querySelector(".react-flow") as HTMLElement | null
  const w = el?.clientWidth ?? innerWidth
  const h = el?.clientHeight ?? innerHeight
  const fit = Math.min(w / (bounds.width + 120), h / (bounds.height + 120))
  if (fit >= 0.55) {
    flow.fitView({ padding: 0.08, maxZoom: 1 })
    return
  }
  const start = positions.get(pages[0]?.id ?? "") ?? { x: 0, y: 0 }
  const zoom = 0.8
  flow.setViewport({ x: 48 - start.x * zoom, y: 40 - start.y * zoom, zoom })
}

/** Pans just enough to show a card, keeping the zoom. */
function ensureVisible(flow: ReturnType<typeof useReactFlow>, p: Point, size: Size, duration = 700) {
  const el = document.querySelector(".react-flow") as HTMLElement | null
  if (!el) return
  const { x, y, zoom } = flow.getViewport()
  const left = -x / zoom
  const top = -y / zoom
  const right = left + el.clientWidth / zoom
  const bottom = top + el.clientHeight / zoom
  const margin = 40 / zoom
  if (p.x >= left + margin && p.y >= top + margin && p.x + size.width <= right - margin && p.y + Math.min(size.height, 360) <= bottom - margin) return
  flow.setCenter(p.x + size.width / 2, p.y + Math.min(size.height, 360) / 2, { zoom, duration })
}

/** The open-source tools GitInt runs, besides the GitHub API. */
const TOOLS = [
  { name: "Consensus", url: "https://github.com/OSINT-Experts-Society/Consensus-OSINT" },
  { name: "TruffleHog", url: "https://github.com/trufflesecurity/trufflehog" },
  { name: "Gitleaks", url: "https://github.com/gitleaks/gitleaks" },
]
/** The minimap's height, and the width it shares with the Tools box above it. */
const MINIMAP_HEIGHT = 150
const PANEL_WIDTH = 248

/** Above the minimap, folded by default: it opens upwards. */
interface GrepSetting {
  on: boolean
  pattern: string
  check: { ok: boolean; error: string }
}

function Tools({
  depth,
  onDepth,
  grep,
  onGrep,
  analysisDepth,
  onAnalysisDepth,
}: {
  depth: SearchDepth
  onDepth: (d: SearchDepth) => void
  grep: GrepSetting
  onGrep: (update: (g: GrepSetting) => GrepSetting) => void
  analysisDepth: AnalysisDepth
  onAnalysisDepth: (d: AnalysisDepth) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <Panel
      position="bottom-right"
      aria-label="Search tools"
      style={{ marginBottom: 15 + MINIMAP_HEIGHT + 8, width: PANEL_WIDTH }}
      className="rounded-[10px] bg-surface p-1 shadow-raised"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="press flex h-7 w-full items-center gap-1 rounded-md px-2 text-ui font-semibold text-fg hover:bg-hover"
      >
        Search tools
        <ChevronUp aria-hidden="true" className={`ml-auto size-3.5 text-fg-subtle transition-transform duration-200 ${open ? "" : "rotate-180"}`} />
      </button>
      <div hidden={!open} className="rise">
        <AnalysisDepthRow depth={analysisDepth} onDepth={onAnalysisDepth} />
        <GrepRow grep={grep} onGrep={onGrep} />
      </div>
      <ul hidden={!open} className="rise">
        {TOOLS.map((t) => (
          <li key={t.name} className="flex items-center gap-1">
            <a
              href={t.url}
              target="_blank"
              rel="noreferrer noopener"
              title={`${t.name} on GitHub`}
              className="press flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-ui text-fg-muted hover:bg-hover hover:text-fg"
            >
              <GitHubMark className="size-3.5 shrink-0" />
              {t.name}
            </a>
            {t.name === "Consensus" ? <DepthSwitch depth={depth} onDepth={onDepth} /> : null}
          </li>
        ))}
      </ul>
    </Panel>
  )
}

/** Grep in the secret scan of repos analyzed from now on: on or off, and its regex. */
function GrepRow({ grep, onGrep }: { grep: GrepSetting; onGrep: (update: (g: GrepSetting) => GrepSetting) => void }) {
  const bad = grep.on && grep.pattern && !grep.check.ok && grep.check.error
  const valid = grep.on && grep.pattern && grep.check.ok
  return (
    <div className="px-2 pb-1">
      <div className="flex h-7 items-center gap-2">
        <Regex aria-hidden="true" className="size-3.5 shrink-0 text-fg-muted" strokeWidth={2} />
        <span className="text-ui text-fg-muted">Grep</span>
        <span className="text-caption text-fg-subtle">in secret scans</span>
        <button
          type="button"
          role="switch"
          aria-checked={grep.on}
          aria-label="Grep in secret scans"
          onClick={() => onGrep((g) => ({ ...g, on: !g.on }))}
          className={`press relative ml-auto h-4 w-7 shrink-0 rounded-full transition-colors ${grep.on ? "bg-solid" : "bg-ink/[0.14]"}`}
        >
          <span
            className={`absolute top-0.5 left-0.5 size-3 rounded-full bg-raised shadow-raised transition-transform duration-200 ${
              grep.on ? "translate-x-3" : ""
            }`}
          />
        </button>
      </div>
      {grep.on ? (
        <div className="relative pb-1.5">
          <input
            type="text"
            value={grep.pattern}
            onChange={(e) => onGrep((g) => ({ ...g, pattern: e.target.value, check: { ok: false, error: "" } }))}
            placeholder="Regex, e.g. AKIA[0-9A-Z]{16}"
            aria-label="Grep regex, for repos analyzed from now on"
            aria-invalid={Boolean(bad)}
            title="Used in the secret scan of repos analyzed from now on"
            spellCheck={false}
            className={`h-7 w-full rounded-md bg-ink/[0.05] px-2 font-mono text-caption text-fg outline-none placeholder:font-sans placeholder:text-fg-subtle focus:bg-ink/[0.08] ${
              bad ? "pr-7 ring-1 ring-danger/60" : valid ? "ring-1 ring-success/70" : ""
            }`}
          />
          {bad ? <RegexError error={grep.check.error} /> : null}
        </div>
      ) : null}
    </div>
  )
}

/** A red mark at the end of an invalid regex; hovering it says what is wrong. */
function RegexError({ error }: { error: string }) {
  const [show, setShow] = useState(false)
  return (
    <span className="absolute top-0 right-0 flex h-7 items-center pr-1.5">
      <button
        type="button"
        aria-label={`Invalid regex: ${error}`}
        onMouseEnter={() => setShow(true)}
        onMouseLeave={() => setShow(false)}
        onFocus={() => setShow(true)}
        onBlur={() => setShow(false)}
        className="grid size-5 place-items-center rounded-full text-danger"
      >
        <CircleAlert aria-hidden="true" className="size-3.5" strokeWidth={2} />
      </button>
      {show ? (
        <span
          role="tooltip"
          className="absolute right-0 bottom-full z-20 mb-1 w-max max-w-[220px] rounded-md bg-raised px-2 py-1.5 text-caption text-pretty text-fg-muted shadow-overlay"
        >
          <b className="font-semibold text-danger">Invalid regex</b> {error}
        </span>
      ) : null}
    </span>
  )
}

/** How far analyses started from this page dig; the (i) says what each means. */
function AnalysisDepthRow({ depth, onDepth }: { depth: AnalysisDepth; onDepth: (d: AnalysisDepth) => void }) {
  const [info, setInfo] = useState(false)
  const show = () => setInfo(true)
  const hide = () => setInfo(false)
  return (
    <div className="flex h-7 items-center gap-1 px-2">
      <Layers aria-hidden="true" className="size-3.5 shrink-0 text-fg-muted" strokeWidth={2} />
      <span className="ml-1 text-ui text-fg-muted">Analyze</span>
      <div role="radiogroup" aria-label="Analysis depth" className="ml-auto flex rounded-md bg-ink/[0.05] p-0.5">
        {(["fast", "standard", "deep"] as const).map((d) => (
          <button
            key={d}
            type="button"
            role="radio"
            aria-checked={depth === d}
            onClick={() => onDepth(d)}
            className={`press h-5 rounded-[5px] px-1.5 text-caption font-medium ${
              depth === d ? "bg-solid text-on-solid" : "text-fg-muted hover:text-fg"
            }`}
          >
            {d === "fast" ? "Fast" : d === "standard" ? "Std" : "Deep"}
          </button>
        ))}
      </div>
      <span className="relative">
        <button
          type="button"
          aria-label="Analysis depth: what changes"
          aria-describedby="analysis-depth-info"
          onMouseEnter={show}
          onMouseLeave={hide}
          onFocus={show}
          onBlur={hide}
          className="grid size-5 place-items-center rounded-full text-fg-subtle hover:text-fg"
        >
          <Info aria-hidden="true" className="size-3.5" strokeWidth={2} />
        </button>
        <span
          id="analysis-depth-info"
          role="tooltip"
          hidden={!info}
          className="absolute right-0 bottom-full z-20 mb-1.5 rounded-md bg-raised px-2 py-1.5 text-caption whitespace-nowrap text-fg-muted shadow-overlay"
        >
          <span className="mb-1 block text-fg-subtle">Accounts and repos analyzed from here:</span>
          <b className="font-semibold text-fg">Fast</b> repo ~6 s · account ~20 s
          <br />
          <b className="font-semibold text-fg">Standard</b> repo ~8–25 s · account ~1 min
          <br />
          <b className="font-semibold text-fg">Deep</b> repo ~8–25 s · account ~3–4 min
        </span>
      </span>
    </div>
  )
}

/** Fast or deep Consensus searches from this page; the (i) says what each means. */
function DepthSwitch({ depth, onDepth }: { depth: SearchDepth; onDepth: (d: SearchDepth) => void }) {
  const [info, setInfo] = useState(false)
  const show = () => setInfo(true)
  const hide = () => setInfo(false)
  return (
    <div className="flex shrink-0 items-center gap-1 pr-1">
      <div role="radiogroup" aria-label="Consensus search" className="flex rounded-md bg-ink/[0.05] p-0.5">
        {(["fast", "deep"] as const).map((d) => (
          <button
            key={d}
            type="button"
            role="radio"
            aria-checked={depth === d}
            onClick={() => onDepth(d)}
            className={`press h-5 rounded-[5px] px-2 text-caption font-medium ${
              depth === d ? "bg-solid text-on-solid" : "text-fg-muted hover:text-fg"
            }`}
          >
            {d === "fast" ? "Fast" : "Deep"}
          </button>
        ))}
      </div>
      <span className="relative">
        <button
          type="button"
          aria-label="Fast or deep: what changes"
          aria-describedby="depth-info"
          onMouseEnter={show}
          onMouseLeave={hide}
          onFocus={show}
          onBlur={hide}
          className="grid size-5 place-items-center rounded-full text-fg-subtle hover:text-fg"
        >
          <Info aria-hidden="true" className="size-3.5" strokeWidth={2} />
        </button>
        <span
          id="depth-info"
          role="tooltip"
          hidden={!info}
          className="absolute right-0 bottom-full z-20 mb-1.5 rounded-md bg-raised px-2 py-1.5 text-caption whitespace-nowrap text-fg-muted shadow-overlay"
        >
          <span className="mb-1 block text-fg-subtle">For usernames only:</span>
          <b className="font-semibold text-fg">Fast</b> 300 sites, ~20 s
          <br />
          <b className="font-semibold text-fg">Deep</b> ~9,400 checks, ~6 min
        </span>
      </span>
    </div>
  )
}

/**
 * Saves the session: everything explored, the layout and the zones. The first
 * time it asks for a name; then it saves to that one. Cmd/Ctrl+S too.
 */
function SaveButton({ status, onSave }: { status: SaveStatus; onSave: (name: string | null, replace: boolean) => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [error, setError] = useState("")
  const [exists, setExists] = useState(false)
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  const run = async (n: string | null, replace: boolean) => {
    setBusy(true)
    setError("")
    try {
      await onSave(n, replace)
      setOpen(false)
      setExists(false)
    } catch (e) {
      if (e instanceof SaveExists) setExists(true)
      setError(e instanceof Error ? e.message : String(e))
      setOpen(true)
    } finally {
      setBusy(false)
    }
  }
  const start = () => {
    if (busy) return
    if (status.name) {
      run(null, false)
      return
    }
    setName(status.suggested)
    setError("")
    setExists(false)
    setOpen((v) => !v)
  }
  const startRef = useRef(start)
  startRef.current = start
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault()
        startRef.current()
      }
    }
    addEventListener("keydown", key)
    return () => removeEventListener("keydown", key)
  }, [])
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    addEventListener("pointerdown", away)
    return () => removeEventListener("pointerdown", away)
  }, [open])

  const saved = Boolean(status.name) && !status.unsaved
  const mac = navigator.platform.toLowerCase().includes("mac")
  const shortcut = mac ? "⌘S" : "Ctrl+S"
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={start}
        aria-expanded={status.name ? undefined : open}
        title={
          saved
            ? `Saved as ${status.name}. Open it again from: gitint saves`
            : status.name
              ? `Save to ${status.name} (${shortcut})`
              : `Save this session (${shortcut})`
        }
        className={`press flex h-7 items-center gap-1.5 rounded-lg px-2 text-ui font-medium hover:bg-hover hover:text-fg ${
          saved ? "text-fg-subtle" : "text-fg-muted"
        }`}
      >
        {busy ? (
          <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin-slow" />
        ) : saved ? (
          <Check aria-hidden="true" className="size-3.5" strokeWidth={2} />
        ) : (
          <Save aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
        )}
        {saved ? "Saved" : "Save"}
      </button>
      {open ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            run(name.trim(), exists)
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false)
          }}
          className="rise absolute top-full right-0 z-30 mt-2 w-80 rounded-xl bg-raised p-3 text-left shadow-overlay"
        >
          <p className="text-ui font-semibold text-fg">Save this session</p>
          <p className="mt-0.5 text-caption text-pretty text-fg-subtle">
            Every page explored, where the cards are and the zones. It holds what was found, secrets included.
          </p>
          <div className="mt-2.5 flex gap-1.5">
            <input
              autoFocus
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setExists(false)
                setError("")
              }}
              onFocus={(e) => e.target.select()}
              aria-label="Name of the save"
              aria-invalid={Boolean(error)}
              spellCheck={false}
              maxLength={64}
              className={`h-8 min-w-0 flex-1 rounded-lg bg-ink/[0.05] px-2.5 font-mono text-caption text-fg outline-none focus:bg-ink/[0.08] ${
                error ? "ring-1 ring-danger/60" : ""
              }`}
            />
            <button
              type="submit"
              disabled={busy || !name.trim()}
              className={`press h-8 shrink-0 rounded-lg px-3 text-ui font-medium disabled:opacity-50 ${
                exists ? "bg-danger text-white" : "bg-solid text-on-solid hover:bg-solid-hover"
              }`}
            >
              {exists ? "Replace" : "Save"}
            </button>
          </div>
          {error ? (
            <p role="alert" className="mt-1.5 text-caption text-danger">
              {error}
            </p>
          ) : (
            <p className="mt-1.5 text-caption text-fg-subtle">
              Open it again from <code className="font-mono text-fg-muted">gitint saves</code>
            </p>
          )}
        </form>
      ) : null}
    </div>
  )
}

const PAGE_ICONS = { repo: BookMarked, user: UserRound, org: Building2 }

function TopBar({
  state,
  error,
  onPage,
  theme,
  onTheme,
  onSave,
}: {
  state: SessionState | null
  error: string | null
  onPage: (p: Page) => void
  theme: "dark" | "light"
  onTheme: () => void
  onSave: (name: string | null, replace: boolean) => Promise<void>
}) {
  const start = state?.pages[0]
  const StartIcon = PAGE_ICONS[start?.kind ?? "user"]
  const running = state ? Object.values(state.jobs).filter((j) => j.state === "running").length : 0
  const analyses = state ? Object.values(state.analyses ?? {}).filter((a) => a.state === "running").length : 0
  const work = [
    state?.busy,
    analyses ? `${analyses} ${analyses === 1 ? "analysis" : "analyses"}` : null,
    running ? `Consensus: ${running}` : null,
  ].filter(Boolean)
  return (
    <header className="z-10 flex h-12 shrink-0 items-center gap-4 border-b border-line bg-canvas/90 px-4 backdrop-blur">
      <div className="flex shrink-0 items-center gap-2">
        <Mark />
        <span className="text-ui font-bold text-fg">GitInt</span>
      </div>
      {/* Where the exploration started: one click brings it back into view. */}
      <div className="flex min-w-0 flex-1 items-center">
        {start ? (
          <button
            type="button"
            onClick={() => onPage(start)}
            title={`Show ${start.name}, where this session started`}
            className="press flex h-7 min-w-0 items-center gap-1.5 rounded-lg px-2 text-ui font-medium text-fg-muted hover:bg-hover hover:text-fg"
          >
            <StartIcon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.75} />
            <span className="truncate">{start.name}</span>
          </button>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-3 text-caption text-fg-subtle">
        {work.length ? (
          <span className="flex items-center gap-1.5 text-fg-muted" role="status">
            <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin-slow" />
            {work.join(" · ")}
          </span>
        ) : null}
        {error === "offline" ? (
          <span className="flex items-center gap-1.5 text-danger" role="status">
            <Unplug aria-hidden="true" className="size-3.5" />
            GitInt has stopped
          </span>
        ) : null}
        {state?.save && state.pages.length ? <SaveButton status={state.save} onSave={onSave} /> : null}
        <button
          type="button"
          onClick={onTheme}
          aria-label={theme === "dark" ? "Light theme" : "Dark theme"}
          title={theme === "dark" ? "Light theme" : "Dark theme"}
          className="press -mr-1 grid size-7 place-items-center rounded-lg text-fg-muted hover:bg-hover hover:text-fg"
        >
          {theme === "dark" ? <Sun aria-hidden="true" className="size-4" strokeWidth={1.75} /> : <Moon aria-hidden="true" className="size-4" strokeWidth={1.75} />}
        </button>
      </div>
    </header>
  )
}

function Mark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 text-fg">
      <circle cx="4" cy="4" r="2" fill="currentColor" />
      <circle cx="12" cy="8" r="2" fill="currentColor" />
      <circle cx="4" cy="12" r="2" fill="currentColor" />
      <path d="M4 4 12 8 4 12" fill="none" stroke="currentColor" strokeWidth="1.2" opacity=".6" />
    </svg>
  )
}

function Empty({ title, body, busy }: { title: string; body?: string; busy?: boolean }) {
  return (
    <div className="grid h-full place-items-center p-8">
      <div className="max-w-sm text-center">
        {busy ? <LoaderCircle aria-hidden="true" className="mx-auto mb-3 size-5 animate-spin-slow text-fg-subtle" /> : null}
        <p className="text-body font-semibold text-balance text-fg">{title}</p>
        {body ? <p className="mt-1 text-ui text-pretty text-fg-subtle">{body}</p> : null}
      </div>
    </div>
  )
}
