/**
 * Moves cards in JavaScript rather than with CSS transitions, so the links
 * follow them frame by frame: a new card buds off its parent and travels to
 * its place, the others glide aside, a card dropped back springs into its slot.
 * The scale and fade of each entrance stay in CSS, on the card inside the node.
 */
import { useRef, useState, type CSSProperties } from "react"
import { useReactFlow, type Edge } from "@xyflow/react"
import type { CardNode } from "./cards"
import type { Point, Size } from "./layout"

interface Tree {
  edges: Edge[]
  parent: Map<string, string>
  frameOf: Map<string, string>
  depth: Map<string, number>
}

interface Tween {
  from: Point
  to: Point
  fromSize?: Size
  toSize?: Size
  start: number
  dur: number
  delay: number
  ease: (k: number) => number
}

type SetNodes = (update: (prev: CardNode[]) => CardNode[]) => void

const LEAVE_MS = 240
const FX_MS = 1100
/** A card leaving its grid on its own (analyzed, or looked up with Consensus): it and
 * every card making room for it move together, in one stroke. */
const ESCAPE_MS = 820
const MOVE_MS = 560
/** Above every other card: dragged, or on its way somewhere. */
const TOP = 100000

const easeOut = (k: number) => 1 - (1 - k) ** 3
const easeInOut = (k: number) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2)
const back = (s: number) => (k: number) => 1 + (s + 1) * (k - 1) ** 3 + s * (k - 1) ** 2
const lerp = (a: number, b: number, k: number) => a + (b - a) * k

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches

export function useMotion(nodes: CardNode[], setNodes: SetNodes, tree: Tree) {
  const flow = useReactFlow()
  const [edges, setEdges] = useState<Edge[]>([])

  const nodesRef = useRef(nodes)
  nodesRef.current = nodes
  const treeRef = useRef(tree)
  treeRef.current = tree

  const r = useRef({
    /** Cards that have had a place: the others are still being measured, invisible. */
    placed: new Set<string>(),
    fx: new Map<string, Set<string>>(),
    delay: new Map<string, number>(),
    leaving: new Map<string, ReturnType<typeof setTimeout>>(),
    ids: new Set<string>(),
    tweens: new Map<string, Tween>(),
    held: new Set<string>(),
    edgeBorn: new Map<string, { at: number; delay: number }>(),
    /** Pages just turned in a grid, and which way: its cards slide instead of popping. */
    turns: new Map<string, { dir: number; at: number }>(),
    /** Grid each card was last shown in, for the way out. */
    gridOf: new Map<string, string>(),
    /** Cards drawn above the others while they leave their grid, until they land. */
    raised: new Set<string>(),
    /** Cards being dragged, drawn above the others too. */
    top: new Set<string>(),
    /** Cards that came in after the first layout: each above the ones before it. */
    order: new Map<string, number>(),
    nextZ: 2,
    /** When the cards now moving will all have landed. */
    busyUntil: 0,
    raf: 0,
  }).current

  /** Grids under their cards; a card that came in later above the ones before it; dragged or travelling, above all. */
  const zOf = (n: CardNode) =>
    r.top.has(n.id) || r.raised.has(n.id) ? TOP : n.data.card.kind === "frame" ? 0 : (r.order.get(n.id) ?? 1)

  const className = (id: string) => [r.placed.has(id) ? "placed" : "unplaced", ...(r.fx.get(id) ?? [])].join(" ")
  const styleOf = (id: string): CSSProperties | undefined =>
    r.delay.has(id) ? ({ "--d": `${r.delay.get(id)}ms` } as CSSProperties) : undefined

  const refresh = (ids: string[]) => {
    const set = new Set(ids)
    setNodes((prev) => prev.map((n) => (set.has(n.id) && !r.leaving.has(n.id) ? { ...n, className: className(n.id), style: styleOf(n.id) } : n)))
  }

  const setFx = (id: string, name: string, on: boolean) => {
    const s = r.fx.get(id) ?? new Set<string>()
    if (on) s.add(name)
    else s.delete(name)
    if (s.size) r.fx.set(id, s)
    else r.fx.delete(id)
  }

  // ---- the animation loop ----

  const tick = (now: number) => {
    const pos = new Map<string, Point>()
    const size = new Map<string, Size>()
    for (const [id, t] of r.tweens) {
      if (r.held.has(id)) continue
      const k = Math.min(1, Math.max(0, (now - t.start - t.delay) / t.dur))
      const e = t.ease(k)
      pos.set(id, { x: lerp(t.from.x, t.to.x, e), y: lerp(t.from.y, t.to.y, e) })
      if (t.fromSize && t.toSize) {
        const s = Math.min(1, e)
        size.set(id, { width: lerp(t.fromSize.width, t.toSize.width, s), height: lerp(t.fromSize.height, t.toSize.height, s) })
      }
      if (k >= 1) r.tweens.delete(id)
    }
    const landed = [...r.raised].filter((id) => !r.tweens.has(id))
    for (const id of landed) {
      r.raised.delete(id)
      setFx(id, "lifted", false)
    }
    if (pos.size || landed.length)
      setNodes((prev) =>
        prev.map((n) => {
          const p = pos.get(n.id)
          const down = landed.includes(n.id)
          if (!p && !down) return n
          const s = size.get(n.id)
          return {
            ...n,
            ...(p ? { position: p } : {}),
            ...(s ? { width: s.width, height: s.height } : {}),
            ...(down ? { zIndex: zOf(n), className: className(n.id) } : {}),
          }
        }),
      )
    r.raf = r.tweens.size ? requestAnimationFrame(tick) : 0
  }

  const tween = (id: string, t: Omit<Tween, "start">) => {
    const start = performance.now()
    r.tweens.set(id, { ...t, start })
    r.busyUntil = Math.max(r.busyUntil, start + t.delay + t.dur)
    if (!r.raf) r.raf = requestAnimationFrame(tick)
  }

  const flashFx = (id: string, name: string, ms: number) => {
    setFx(id, name, false)
    refresh([id])
    requestAnimationFrame(() => {
      setFx(id, name, true)
      refresh([id])
      setTimeout(() => {
        setFx(id, name, false)
        refresh([id])
      }, ms)
    })
  }

  const turned = (frame: string | undefined) => {
    const t = frame ? r.turns.get(frame) : undefined
    return t && performance.now() - t.at < 1500 ? t.dir : 0
  }

  const enter = (id: string, kind: "spawn" | "pop" | "fade" | "slide-next" | "slide-prev", delay: number) => {
    setFx(id, "entering", true)
    setFx(id, kind, true)
    r.delay.set(id, delay)
    setTimeout(() => {
      setFx(id, "entering", false)
      setFx(id, kind, false)
      r.delay.delete(id)
      refresh([id])
    }, delay + FX_MS)
  }

  return {
    edges,

    /** The cards of the tree, kept in step with the session; gone ones fade out first. */
    sync(ids: string[], make: (id: string, old: CardNode | undefined) => CardNode) {
      r.ids = new Set(ids)
      for (const id of ids) {
        const t = r.leaving.get(id)
        if (t) {
          clearTimeout(t)
          r.leaving.delete(id)
        }
      }
      for (const n of nodesRef.current) {
        if (r.ids.has(n.id) || r.leaving.has(n.id)) continue
        if (!r.placed.has(n.id)) continue
        r.leaving.set(
          n.id,
          setTimeout(() => {
            r.leaving.delete(n.id)
            if (r.ids.has(n.id)) return
            r.placed.delete(n.id)
            r.fx.delete(n.id)
            r.tweens.delete(n.id)
            setNodes((prev) => prev.filter((x) => r.ids.has(x.id) || r.leaving.has(x.id)))
          }, LEAVE_MS),
        )
      }
      setNodes((prev) => {
        const before = new Map(prev.map((n) => [n.id, n]))
        const out: CardNode[] = ids.map((id) => {
          const n = make(id, before.get(id))
          // Kept in front while dragged or on its way, whatever the session says meanwhile.
          return { ...n, zIndex: zOf(n), className: className(id), style: styleOf(id) }
        })
        for (const n of prev)
          if (!r.ids.has(n.id) && r.leaving.has(n.id)) {
            const grid = r.gridOf.get(n.id)
            const dir = turned(grid)
            const way = dir > 0 ? " out-next" : dir < 0 ? " out-prev" : grid ? " out-fade" : ""
            out.push({ ...n, className: `leaving${way}`, draggable: false })
          }
        return out
      })
    },

    /** Sends every card to its place: new ones bud off their parent, the rest glide. */
    place(targets: Map<string, Point>, frames: Map<string, Size>, { first, sizes }: { first: boolean; sizes: Map<string, Size> }) {
      const { parent, frameOf, depth, edges: treeEdges } = treeRef.current
      const now = performance.now()
      const still = reduced()
      const current = new Map(nodesRef.current.map((n) => [n.id, n]))
      const direct = new Map<string, Point>()
      const born = new Map<string, number>()
      const siblings = new Map<string, number>()

      // Cards out of their grid but still drawn in it. They leave it drawn above
      // the others, while the grid closes up and the rest makes room, all at once
      // and at the same pace: nothing moves after the fact.
      const escapes = new Set<string>()
      if (!still)
        for (const [id, to] of targets) {
          const was = r.gridOf.get(id)
          const node = current.get(id)
          if (!node || !was || frameOf.get(id) || !r.placed.has(id) || !current.has(was) || r.held.has(id)) continue
          if (Math.abs(node.position.x - to.x) > 0.5 || Math.abs(node.position.y - to.y) > 0.5) escapes.add(id)
        }
      const anyEscape = escapes.size > 0
      const pace = anyEscape ? { dur: ESCAPE_MS, ease: easeInOut } : { dur: MOVE_MS, ease: easeOut }

      for (const [id, to] of targets) {
        const node = current.get(id)
        if (!node || r.leaving.has(id)) continue
        const frameSize = frames.get(id)
        const grid = frameOf.get(id)
        if (grid) r.gridOf.set(id, grid)
        else r.gridOf.delete(id)
        const escaping = escapes.has(id)
        if (!r.placed.has(id)) {
          r.placed.add(id)
          const p = parent.get(id)
          if (still) {
            direct.set(id, to)
            continue
          }
          if (first) {
            direct.set(id, to)
            const k = siblings.get(p ?? "") ?? 0
            siblings.set(p ?? "", k + 1)
            const d = Math.min((depth.get(id) ?? 0) * 110 + (grid ? k * 14 : 0), 1100)
            born.set(id, d)
            enter(id, "pop", d)
            continue
          }
          const k = siblings.get(p ?? "") ?? 0
          siblings.set(p ?? "", k + 1)
          // After the parent: its own entrance, or the trip it is making to a new place.
          const after =
            p === undefined ? 0 : born.has(p) ? born.get(p)! + 140 : escapes.has(p) ? ESCAPE_MS * 0.8 : r.tweens.has(p) ? pace.dur * 0.6 : 0
          if (grid && !born.has(grid)) {
            // Another page of the same grid, a filter, or the card taking the place of
            // one that left: a plain slide or fade, all at once.
            const dir = turned(grid)
            const kind = dir > 0 ? "slide-next" : dir < 0 ? "slide-prev" : "fade"
            // When a card leaves, the one taking its place fades in as the grid closes up.
            direct.set(id, to)
            enter(id, kind, anyEscape ? ESCAPE_MS * 0.45 : 0)
            continue
          }
          if (grid || !p || !current.has(p)) {
            // In a grid (a new page, a card put back): it pops up in its slot.
            const d = after + Math.min(k * 26, 400)
            direct.set(id, to)
            born.set(id, d)
            enter(id, "pop", d)
            continue
          }
          // Buds off the parent's side that faces it, at the row it comes from, and travels out.
          const d = after + Math.min(k * 70, 420)
          const pAt = targets.get(p) ?? current.get(p)!.position
          const pSize = sizes.get(p) ?? frames.get(p) ?? { width: 320, height: 120 }
          const size = sizes.get(id) ?? { width: 320, height: 120 }
          const handle = treeEdges.find((e) => e.target === id)?.sourceHandle
          const bounds = handle ? flow.getInternalNode(p)?.internals.handleBounds?.source?.find((h) => h.id === handle) : undefined
          const from = budFrom(pAt, pSize, to, size, bounds ? bounds.y + bounds.height / 2 : null)
          direct.set(id, from)
          born.set(id, d)
          enter(id, "spawn", d)
          // On its way out it passes over the cards around, never under them; it stays above the older ones.
          r.order.set(id, r.nextZ++)
          r.raised.add(id)
          tween(id, { from, to, dur: 720, delay: d, ease: back(0.9) })
          continue
        }
        if (r.held.has(id)) continue
        const at = r.tweens.get(id)?.to ?? node.position
        const oldSize = node.width && node.height ? { width: node.width, height: node.height } : undefined
        const resized = frameSize && oldSize && (oldSize.width !== frameSize.width || oldSize.height !== frameSize.height)
        if (Math.abs(at.x - to.x) > 0.5 || Math.abs(at.y - to.y) > 0.5 || resized) {
          if (still) direct.set(id, to)
          else {
            if (escaping) {
              r.raised.add(id)
              setFx(id, "lifted", true)
            }
            tween(
              id,
              {
                from: { ...node.position },
                to,
                fromSize: resized ? oldSize : undefined,
                toSize: resized ? frameSize : undefined,
                ...pace,
                delay: 0,
              },
            )
          }
        }
      }

      setNodes((prev) =>
        prev.map((n) => {
          if (r.leaving.has(n.id)) return n
          const p = direct.get(n.id)
          const f = frames.get(n.id)
          const animating = r.tweens.get(n.id)?.toSize
          return {
            ...n,
            ...(p ? { position: p } : {}),
            ...(f && (!animating || !n.width) ? { width: f.width, height: f.height } : {}),
            zIndex: zOf(n),
            className: className(n.id),
            style: styleOf(n.id),
          }
        }),
      )

      // Links fade in with the card they lead to.
      for (const e of treeEdges) {
        if (r.edgeBorn.has(e.id)) continue
        // The link to a card leaving its grid shows once the card has landed.
        const d = escapes.has(e.target) ? ESCAPE_MS * 0.7 : (born.get(e.target) ?? born.get(e.source))
        r.edgeBorn.set(e.id, { at: d === undefined || first ? 0 : now, delay: d ?? 0 })
      }
      setEdges(
        treeEdges.map((e) => {
          const b = r.edgeBorn.get(e.id)!
          if (!b.at || now - b.at > b.delay + FX_MS) return e
          const d = { "--d": `${b.delay}ms` } as CSSProperties
          return { ...e, className: `${e.className ?? ""} edge-enter`, style: d, labelStyle: d, labelBgStyle: d }
        }),
      )
    },

    /** How long until the cards now moving have all landed. */
    remaining() {
      return Math.max(0, r.busyUntil - performance.now())
    },

    /** A grid turns a page: its cards slide that way rather than pop up. */
    turn(frame: string, dir: number) {
      r.turns.set(frame, { dir, at: performance.now() })
    },

    /** Cards being dragged: the loop leaves them alone. */
    hold(ids: string[]) {
      r.held = new Set(ids)
      for (const id of ids) r.tweens.delete(id)
    },
    release() {
      r.held = new Set()
    },
    move(to: Map<string, Point>) {
      setNodes((prev) => prev.map((n) => (to.has(n.id) ? { ...n, position: to.get(n.id)! } : n)))
    },
    lift(id: string, on: boolean) {
      setFx(id, "lifted", on)
      if (on) r.top.add(id)
      else r.top.delete(id)
      setNodes((prev) => prev.map((n) => (n.id === id ? { ...n, zIndex: zOf(n), className: className(id), style: styleOf(id) } : n)))
    },
    /** A one-off effect: removed, then added again on the next frame so it replays. */
    flash: flashFx,
    toggle(id: string, name: string, on: boolean) {
      setFx(id, name, on)
      refresh([id])
    },
    /** Springs a dropped card back to its place. */
    settle(id: string, to: Point) {
      const n = nodesRef.current.find((x) => x.id === id)
      if (!n) return
      tween(id, { from: { ...n.position }, to, dur: 560, delay: 0, ease: back(1.6) })
    },
  }
}

/**
 * Where a new card starts, tucked under its parent: on the side facing its place,
 * at the row it hangs from if any, so it seems to come out of it.
 */
function budFrom(pAt: Point, pSize: Size, to: Point, size: Size, rowY: number | null): Point {
  const pc = { x: pAt.x + pSize.width / 2, y: pAt.y + pSize.height / 2 }
  const tc = { x: to.x + size.width / 2, y: to.y + size.height / 2 }
  const dx = tc.x - pc.x
  const dy = tc.y - pc.y
  // Mostly beside the parent: out of its left or right side, at the row's height.
  if (Math.abs(dx) * pSize.height >= Math.abs(dy) * pSize.width) {
    const x = dx >= 0 ? pAt.x + pSize.width - 28 : pAt.x + 28 - size.width
    const y = (rowY !== null ? pAt.y + rowY : pc.y) - size.height / 2
    return { x, y }
  }
  // Mostly above or below: out of its top or bottom.
  const y = dy >= 0 ? pAt.y + pSize.height - 28 : pAt.y + 28 - size.height
  return { x: pc.x + (dx / Math.abs(dy)) * (pSize.height / 2) - size.width / 2, y }
}
