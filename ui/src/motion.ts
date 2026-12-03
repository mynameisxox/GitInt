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
/** A card leaving its grid on its own (explored with Consensus) takes its time. */
const ESCAPE_MS = 1000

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
    /** Cards gliding out of their grid (explored with Consensus), and which grid. */
    escaping: new Map<string, string>(),
    /** Cards drawn above the others while they leave their grid, until they land. */
    raised: new Set<string>(),
    /** Cards being dragged, drawn above the others too. */
    top: new Set<string>(),
    /** What waits for the leaving card to be out: the others rearrange only then. */
    waiters: [] as (() => void)[],
    gate: 0 as ReturnType<typeof setTimeout> | 0,
    raf: 0,
  }).current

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
    if (r.escaping.size) stretch(pos, size)
    const landed = [...r.raised].filter((id) => !r.tweens.has(id) && !r.escaping.has(id))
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
            ...(down ? { zIndex: n.data.card.kind === "frame" ? 0 : 1, className: className(n.id) } : {}),
          }
        }),
      )
    r.raf = r.tweens.size ? requestAnimationFrame(tick) : 0
  }

  /** The card is out (or gave up): the others may rearrange now. */
  const openGate = () => {
    if (r.gate) clearTimeout(r.gate)
    r.gate = 0
    const now = performance.now()
    for (const t of r.tweens.values()) if (t.start === Infinity) t.start = now
    const waiting = r.waiters
    r.waiters = []
    for (const run of waiting) run()
    if (r.tweens.size && !r.raf) r.raf = requestAnimationFrame(tick)
  }

  /** Cards leaving their grid on their own: the rest waits until they are clear of it. */
  const stretch = (pos: Map<string, Point>, size: Map<string, Size>) => {
    const byId = new Map(nodesRef.current.map((n) => [n.id, n]))
    for (const [id, frame] of r.escaping) {
      const c = byId.get(id)
      const f = byId.get(frame)
      if (!c || !f) {
        r.escaping.delete(id)
        continue
      }
      const cp = pos.get(id) ?? c.position
      const fp = pos.get(frame) ?? f.position
      const fs = size.get(frame) ?? { width: f.width ?? 0, height: f.height ?? 0 }
      const card = { ...cp, width: c.measured?.width ?? 320, height: c.measured?.height ?? 120 }
      // No give in the grid here: the card simply leaves, and the others wait until it is clear.
      const clear =
        card.x >= fp.x + fs.width || card.x + card.width <= fp.x || card.y >= fp.y + fs.height || card.y + card.height <= fp.y
      if (clear || !r.tweens.has(id)) r.escaping.delete(id)
    }
    if (!r.escaping.size) openGate()
  }

  /** `wait`: starts when the card leaving a grid is out. */
  const tween = (id: string, t: Omit<Tween, "start">, wait = false) => {
    r.tweens.set(id, { ...t, start: wait ? Infinity : performance.now() })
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
          // Kept in front while dragged or leaving a grid, whatever the session says meanwhile.
          const front = r.top.has(id) || r.raised.has(id)
          return { ...n, ...(front ? { zIndex: 1000 } : {}), className: className(id), style: styleOf(id) }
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

      // Cards out of their grid but still drawn in it: they leave first, on
      // their own, and everything else waits for them to be out.
      const escapes = new Set<string>()
      if (!still)
        for (const [id, to] of targets) {
          const was = r.gridOf.get(id)
          const node = current.get(id)
          if (!node || !was || frameOf.get(id) || !r.placed.has(id) || !current.has(was) || r.held.has(id)) continue
          if (Math.abs(node.position.x - to.x) > 0.5 || Math.abs(node.position.y - to.y) > 0.5) escapes.add(id)
        }
      const gated = escapes.size > 0
      if (gated && !r.gate) r.gate = setTimeout(openGate, ESCAPE_MS + 400)

      for (const [id, to] of targets) {
        const node = current.get(id)
        if (!node || r.leaving.has(id)) continue
        const frameSize = frames.get(id)
        const grid = frameOf.get(id)
        const was = r.gridOf.get(id)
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
            p === undefined ? 0 : born.has(p) ? born.get(p)! + 140 : escapes.has(p) ? ESCAPE_MS + 80 : r.tweens.has(p) ? 380 : 0
          if (grid && !born.has(grid)) {
            // Another page of the same grid, a filter, or the card taking the place of
            // one that left: a plain slide or fade, all at once.
            const dir = turned(grid)
            const kind = dir > 0 ? "slide-next" : dir < 0 ? "slide-prev" : "fade"
            direct.set(id, to)
            if (gated) {
              setFx(id, "waiting", true)
              r.waiters.push(() => {
                setFx(id, "waiting", false)
                enter(id, kind, 0)
                refresh([id])
              })
            } else enter(id, kind, 0)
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
          // Buds off the parent's edge, at the row it comes from, and travels out.
          const d = after + Math.min(k * 70, 420)
          const pAt = targets.get(p) ?? current.get(p)!.position
          const pSize = sizes.get(p) ?? frames.get(p) ?? { width: 320, height: 120 }
          const handle = treeEdges.find((e) => e.target === id)?.sourceHandle
          const bounds = handle ? flow.getInternalNode(p)?.internals.handleBounds?.source?.find((h) => h.id === handle) : undefined
          const anchorY = pAt.y + (bounds ? bounds.y + bounds.height / 2 : pSize.height / 2)
          const h = sizes.get(id)?.height ?? 120
          const from = { x: pAt.x + pSize.width - 28, y: anchorY - h / 2 }
          direct.set(id, from)
          born.set(id, d)
          enter(id, "spawn", d)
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
              r.escaping.set(id, was!)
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
                // A card leaving its grid takes its time, so the grid can be seen to hold it.
                dur: escaping ? ESCAPE_MS : 520,
                delay: 0,
                ease: escaping ? easeInOut : easeOut,
              },
              gated && !escaping,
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
            ...(r.raised.has(n.id) ? { zIndex: 1000 } : {}),
            className: className(n.id),
            style: styleOf(n.id),
          }
        }),
      )

      // Links fade in with the card they lead to.
      for (const e of treeEdges) {
        if (r.edgeBorn.has(e.id)) continue
        // The link to a card leaving its grid shows once the card has landed.
        const d = escapes.has(e.target) ? ESCAPE_MS : (born.get(e.target) ?? born.get(e.source))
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

    /** Runs once a card leaving its grid is out, or right away if none is. */
    afterEscape(run: () => void) {
      if (r.gate) r.waiters.push(() => setTimeout(run, 250))
      else run()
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
      setNodes((prev) =>
        prev.map((n) =>
          n.id === id ? { ...n, zIndex: on ? 1000 : n.data.card.kind === "frame" ? 0 : 1, className: className(id), style: styleOf(id) } : n,
        ),
      )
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
