/**
 * Where every card goes, in one of two arrangements.
 *
 * Stacked (the default): the exploration reads left to right. Under each card
 * sit its own cards (lists, secrets, its contributors' grid); to its right,
 * what Consensus found for it and the pages explored from it, the smallest
 * branches first so a big one never pushes its siblings far down.
 *
 * Rings: the first page in the middle, each step of the exploration one ring
 * further out, each page's cards next to it on the ring after. A grid is an arc
 * of its ring, a quarter of it at most, its header at one end and its cards
 * along it: how many a page holds depends on how big that ring is.
 *
 * A card pulled out of a grid by hand sits where it was dropped, relative to
 * its parent, and takes no room.
 */
import type { TreeNode } from "./model"

export const CARD_WIDTH = 320
const GAP_X = 88
const GAP_Y = 28
const ROOT_GAP = 120
const GRID_GAP = 16
export const FRAME_PAD = 16
export const FRAME_HEADER = 48
/** Room for the "no match" line when a filter empties the grid. */
const FRAME_EMPTY = 56
/** Stacked: how far a card's own cards sit in from its left edge. */
const INDENT = 40
/** Rings: between two rings, and between two cards on a ring. */
const RING_STEP = 120
const RING_SPACING = 40
/** Rings: a grid's arc takes at most a quarter of its ring… */
const ARC_SPAN = Math.PI / 2
/** …in at most this many rows of cards, one further out than the other… */
const ARC_ROWS = 2
/** …and holds at least this many cards a page: else the ring grows. */
const ARC_MIN = 6
/** Rings: how tall a contributor card is taken to be when sizing a grid's pages. */
const ARC_ROW = 200
/** Rings: past this much upward (or downward), an arc's header goes along its top edge, not at its end. */
const ARC_LEVEL = Math.cos((35 * Math.PI) / 180)
/** Rings: between a grid's cards and the edge of its arc. */
const ARC_PAD = 28
/** Rings: how wide a grid's header is, with its filter and pages or without. */
export const ARC_HEAD = { wide: 470, narrow: 210 }

export type Arrangement = "stack" | "rings"

export interface Size {
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

export interface Layout {
  positions: Map<string, Point>
  frames: Map<string, Size>
  /** Rings: how many contributors each grid's page holds, from the room along its arc. */
  pageSizes: Map<string, number>
}

export function layout(
  roots: TreeNode[],
  size: (id: string) => Size | undefined,
  /** Where a free card sits, relative to its parent's place. */
  freeAt: (id: string) => Point | undefined,
  arrangement: Arrangement = "stack",
): Layout {
  const positions = new Map<string, Point>()
  const frames = new Map<string, Size>()
  const pageSizes = new Map<string, number>()
  const boxes = new Map<string, Arc>()
  fills.clear()
  arcShapes.clear()
  leasts.clear()

  function frameSize(node: TreeNode): Size {
    const known = frames.get(node.id)
    if (known) return known
    const ids = node.grid ?? []
    const cols = node.columns ?? 1
    const heights = new Array(cols).fill(0)
    for (const id of ids) {
      const h = size(id)?.height ?? 120
      const col = heights.indexOf(Math.min(...heights))
      heights[col] += h + GRID_GAP
    }
    const body = ids.length ? Math.max(...heights) - GRID_GAP : FRAME_EMPTY
    const s = {
      width: cols * CARD_WIDTH + (cols - 1) * GRID_GAP + 2 * FRAME_PAD,
      height: FRAME_HEADER + body + FRAME_PAD,
    }
    frames.set(node.id, s)
    return s
  }

  function own(node: TreeNode): Size {
    if (node.grid) return frameSize(node)
    return size(node.id) ?? { width: CARD_WIDTH, height: 120 }
  }

  function placeGrid(node: TreeNode, x: number, y: number) {
    const ids = node.grid ?? []
    const cols = node.columns ?? 1
    const heights = new Array(cols).fill(0)
    for (const id of ids) {
      const col = heights.indexOf(Math.min(...heights))
      positions.set(id, {
        x: x + FRAME_PAD + col * (CARD_WIDTH + GRID_GAP),
        y: y + FRAME_HEADER + heights[col],
      })
      heights[col] += (size(id)?.height ?? 120) + GRID_GAP
    }
  }

  const column = (node: TreeNode) => node.children.filter((c) => !c.free)
  /** A card's own cards (Consensus, secrets, lists, its grid), not the pages explored from it. */
  const satellite = (n: TreeNode) => /^(consensus|secrets|list|frame):/.test(n.id)

  // ---- stacked: a card's own cards under it, the pages explored from it to its right ----

  function stacked() {
    const blocks = new Map<TreeNode, { size: Size; stackW: number }>()
    const order = new Map<TreeNode, TreeNode[]>()
    const under = (n: TreeNode) => column(n).filter((k) => satellite(k) && !k.id.startsWith("consensus:"))
    const right = (n: TreeNode) => column(n).filter((k) => !satellite(k) || k.id.startsWith("consensus:"))

    function measure(node: TreeNode): Size {
      const s = own(node)
      let stackW = s.width
      let stackH = s.height
      for (const k of under(node)) {
        const b = measure(k)
        stackW = Math.max(stackW, INDENT + b.width)
        stackH += GAP_Y + b.height
      }
      let w = 0
      let h = 0
      const r = right(node)
      for (const k of r) {
        const b = measure(k)
        w = Math.max(w, b.width)
        h += b.height
      }
      // Consensus cards first, by their row; then the smallest branches, so a big
      // branch never pushes its siblings far down.
      order.set(
        node,
        [...r].sort((a, b) => Number(!a.id.startsWith("consensus:")) - Number(!b.id.startsWith("consensus:")) || blocks.get(a)!.size.height - blocks.get(b)!.size.height),
      )
      h += GAP_Y * Math.max(0, r.length - 1)
      const size = r.length ? { width: stackW + GAP_X + w, height: Math.max(stackH, h) } : { width: stackW, height: stackH }
      blocks.set(node, { size, stackW })
      return size
    }

    function place(node: TreeNode, x: number, y: number) {
      const s = own(node)
      positions.set(node.id, { x, y })
      if (node.grid) placeGrid(node, x, y)
      let cy = y + s.height
      for (const k of under(node)) {
        cy += GAP_Y
        place(k, x + INDENT, cy)
        cy += blocks.get(k)!.size.height
      }
      let ry = y
      for (const k of order.get(node) ?? []) {
        place(k, x + blocks.get(node)!.stackW + GAP_X, ry)
        ry += blocks.get(k)!.size.height + GAP_Y
      }
      for (const c of node.children) {
        if (!c.free) continue
        const rel = freeAt(c.id) ?? { x: s.width + GAP_X, y: 0 }
        measure(c)
        place(c, x + rel.x, y + rel.y)
      }
    }

    let y = 0
    for (const root of roots) {
      const b = measure(root)
      place(root, 0, y)
      y += b.height + ROOT_GAP
    }
  }

  // ---- rings: the first page in the middle, each step of the exploration one ring further out ----

  function rings() {
    interface Item {
      id: string
      node: TreeNode | null
      size: Size
      parent: Item | null
      kids: Item[]
      depth: number
      angle: number
      weight: number
      /** A grid: an arc of its ring, its cards along it. */
      arc?: Grid
    }
    interface Grid {
      count: number
      rowH: number
      wide: boolean
      page: number
      shown: number
      /** How far out its ring must be for the cards it holds, and for the fewest a page holds. */
      need: number
      least: number
      fill: Fill | null
    }
    const levels: Item[][] = []
    const make = (id: string, node: TreeNode | null, parent: Item | null, depth: number): Item => {
      const it: Item = { id, node, size: size(id) ?? { width: CARD_WIDTH, height: 120 }, parent, kids: [], depth, angle: 0, weight: 1 }
      if (node?.grid) {
        // Its cards go along it, in rows as tall as the tallest of them.
        const rowH = Math.max(120, ...node.grid.map((g) => size(g)?.height ?? 180))
        const count = node.gridCount ?? node.grid.length
        it.arc = { count, rowH, wide: wideHead(node.gridTotal ?? count), page: 1, shown: 0, need: 0, least: 0, fill: null }
        it.weight = 1 + Math.min(count, 6)
      }
      ;(levels[depth] ??= []).push(it)
      if (node) for (const c of column(node)) it.kids.push(make(c.id, c, it, depth + 1))
      it.weight += it.kids.reduce((n, k) => n + k.weight, 0)
      return it
    }
    if (!roots.length) return
    const center = make(roots[0].id, roots[0], null, 0)
    // Pages found without their parent: on the first ring too.
    for (const r of roots.slice(1)) center.kids.push(make(r.id, r, center, 1))

    // Along the ring and across it, an upright card takes room by its angle; an arc, by its length.
    const along = (it: Item, a: number) => {
      const f = it.arc?.fill
      if (it.arc) return f ? f.span * f.r : 0
      return Math.abs(Math.sin(a)) * it.size.width + Math.abs(Math.cos(a)) * it.size.height
    }
    // Between rings, a card can be met from any side: its half diagonal keeps it clear, inward
    // and outward. An arc starts at its ring and goes outward.
    const inward = (it: Item) => (it.arc ? 0 : Math.hypot(it.size.width, it.size.height) / 2)
    const outward = (it: Item) => {
      const f = it.arc?.fill
      if (it.arc) return f ? f.outer - f.r : 0
      return Math.hypot(it.size.width, it.size.height) / 2
    }
    const radii = [0]
    let reach = outward(center)

    /** Whether two cards of a ring, at these angles on a ring of radius r, come closer than a little gap. */
    const clashes = (ring: Item[], angles: number[], r: number) => {
      const gap = RING_SPACING / 2
      const at = ring.map((k, i) => {
        const x = r * Math.cos(angles[i])
        const y = r * Math.sin(angles[i])
        const f = k.arc?.fill
        return f ? { band: { ...f, mid: angles[i] } } : { rect: { x, y, w: k.size.width / 2, h: k.size.height / 2 } }
      })
      for (let i = 0; i < at.length; i++)
        for (let j = i + 1; j < at.length; j++) {
          const a = at[i]
          const b = at[j]
          if (a.rect && b.rect) {
            if (Math.abs(a.rect.x - b.rect.x) < a.rect.w + b.rect.w + gap && Math.abs(a.rect.y - b.rect.y) < a.rect.h + b.rect.h + gap) return true
          } else if (a.band && b.band) {
            if (rim(a.band).some((p) => inBand(b.band, p, gap)) || rim(b.band).some((p) => inBand(a.band, p, gap))) return true
          } else {
            const band = (a.band ?? b.band)!
            const q = (a.rect ?? b.rect)!
            const corners = [-1, 0, 1].flatMap((sx) => [-1, 0, 1].map((sy) => ({ x: q.x + sx * q.w, y: q.y + sy * q.h })))
            if (corners.some((p) => inBand(band, p, gap))) return true
            if (rim(band).some((p) => Math.abs(p.x - q.x) < q.w + gap && Math.abs(p.y - q.y) < q.h + gap)) return true
          }
        }
      return false
    }

    for (let d = 1; d < levels.length; d++) {
      // Each page's cards in a row, the rows in the order of their parents around the ring before.
      const parents = (levels[d - 1] ?? []).slice().sort((a, b) => mod(a.angle, Math.PI * 2) - mod(b.angle, Math.PI * 2))
      const ring = parents.flatMap((p) => p.kids)
      if (!ring.length) break
      // What each card would like: around the whole circle for the first ring, near its parent after.
      const want = (r: number) => {
        if (d === 1) {
          const total = ring.reduce((n, k) => n + k.weight, 0)
          let acc = 0
          return ring.map((k) => {
            const mid = (acc + k.weight / 2) / total
            acc += k.weight
            return -Math.PI / 2 + (mid - ring[0].weight / 2 / total) * Math.PI * 2
          })
        }
        const out: number[] = []
        for (const p of parents) {
          const span = p.kids.reduce((n, k) => n + (along(k, p.angle) + RING_SPACING) / r, 0)
          let a = p.angle - span / 2
          for (const k of p.kids) {
            const w = (along(k, p.angle) + RING_SPACING) / r
            out.push(a + w / 2)
            a += w
          }
        }
        return out
      }
      let angles = ring.map((k) => k.parent!.angle)
      let r = 0
      let grow = 1
      // Far enough out to clear the ring before, long enough to hold every card, and big
      // enough for each arc to hold its cards in a quarter of it.
      const radius = (at = angles) => {
        const half = Math.max(...ring.map(inward))
        const room = ring.reduce((n, k, i) => n + along(k, at[i]) + RING_SPACING, 0)
        return Math.max(radii[d - 1] + reach + half + RING_STEP, room / (Math.PI * 2 * 0.96), ...ring.map((k) => k.arc?.need ?? 0))
      }
      // How many cards a page of each arc holds, once for the ring: from the ring with its arcs at
      // their smallest (the fewest cards a page holds), each where it would like to be, so it never
      // depends on the cards a page shows, nor on where they pushed it.
      const home = d === 1 ? want(0) : ring.map((k) => k.parent!.angle)
      // Each arc on the smallest ring that holds it: about as long on a bigger one.
      ring.forEach((k, j) => {
        const g = k.arc
        if (!g) return
        const few = Math.min(g.count, ARC_MIN)
        g.need = arcLeast(home[j], few, ARC_ROW, g.wide)
        g.fill = arcShape(g.need, home[j], few, ARC_ROW, g.wide)
      })
      const least = radius(home)
      ring.forEach((k, j) => {
        const g = k.arc
        if (!g) return
        g.page = Math.max(1, Math.min(g.count, ARC_MIN), arcCap(least, home[j], g.wide))
        // Never fewer than the cards it shows now, whatever page size they were picked with.
        g.shown = Math.max(Math.min(g.count, g.page), k.node?.grid?.length ?? 0)
        g.least = g.need
      })
      // Room depends on the angles found: pack again with it until two packings agree.
      for (let pass = 0, done = 0; pass < 24 && done < 3; pass++) {
        // The ring from the arcs as they were after the last pass (on the first, on a ring as small
        // as can be), then each arc just long enough for the cards it shows, on it.
        if (!pass)
          ring.forEach((k, i) => {
            const g = k.arc
            if (g) g.fill = arcShape(least, angles[i], g.shown, g.rowH, g.wide, g.fill)
          })
        r = grow * Math.max(least, radius())
        ring.forEach((k, i) => {
          const g = k.arc
          if (!g) return
          g.fill = arcShape(r, angles[i], g.shown, g.rowH, g.wide, g.fill)
          // More cards than a page holds (a page picked before the ring changed): a bigger ring.
          g.need = g.fill.fits ? g.least : Math.max(g.least, arcLeast(angles[i], g.shown, g.rowH, g.wide))
        })
        // Too crowded to keep each page's cards near it: a wider ring rather than cards far from their page.
        const packed = pack(want(r), ring.map((k, i) => (along(k, angles[i]) + RING_SPACING) / r), pass === 23)
        if (!packed) {
          grow *= 1.12
          continue
        }
        angles = packed
        // An arc that does not hold its cards yet: another pass, on the bigger ring it asked for.
        if (pass < 23 && ring.some((k) => k.arc?.fill && !k.arc.fill.fits)) {
          done = 0
          continue
        }
        // Room along the ring is a close guess, not a guarantee: two cards that still touch widen it.
        if (pass < 23 && clashes(ring, angles, r)) {
          grow *= 1.06
          done = 0
          continue
        }
        done++
      }
      radii[d] = r
      ring.forEach((k, i) => {
        k.angle = angles[i]
        const g = k.arc
        if (g) g.fill = arcShape(r, k.angle, g.shown, g.rowH, g.wide, g.fill)
      })
      reach = Math.max(...ring.map(outward))
    }

    for (const level of levels)
      for (const it of level) {
        const r = radii[it.depth] ?? 0
        const g = it.arc
        if (!g?.fill || !it.node?.grid) {
          positions.set(it.id, { x: r * Math.cos(it.angle) - it.size.width / 2, y: r * Math.sin(it.angle) - it.size.height / 2 })
          continue
        }
        const f = g.fill
        const shape = arcOf(f, it.angle)
        positions.set(it.id, { x: -shape.cx, y: -shape.cy })
        frames.set(it.id, { width: shape.width, height: shape.height })
        boxes.set(it.id, shape)
        pageSizes.set(it.id, g.page)
        // Fewer cards than it is made for (the last page): spread the same way, as many in each row.
        const ids = it.node.grid
        const spread = ids.length < f.cards.length ? arcFill(f.r, it.angle, f.span, f.rows, ids.length, g.rowH, f.headSize).cards : f.cards
        const cards = spread.length === ids.length ? spread : f.cards
        ids.forEach((id, i) => {
          const c = cards[i] ?? cards[cards.length - 1] ?? f.head
          const h = size(id)?.height ?? g.rowH
          positions.set(id, { x: c.x - CARD_WIDTH / 2, y: c.y - h / 2 })
        })
      }

    // Cards dropped by hand: where they were left, from their parent's place.
    const visit = (node: TreeNode) => {
      const at = positions.get(node.id)
      for (const c of node.children) {
        if (c.free && at) {
          const rel = freeAt(c.id) ?? { x: own(node).width + GAP_X, y: 0 }
          positions.set(c.id, { x: at.x + rel.x, y: at.y + rel.y })
        }
        visit(c)
      }
    }
    roots.forEach(visit)
  }

  if (arrangement === "rings") rings()
  else stacked()
  arcs.clear()
  for (const [id, a] of boxes) arcs.set(id, a)
  return { positions, frames, pageSizes }
}

/**
 * Angles on a ring, in a fixed order, as near as can be to the wanted ones while
 * each keeps its room from the next: an isotonic regression (pool adjacent violators).
 */
function pack(want: number[], room: number[], force = true): number[] | null {
  const n = want.length
  if (n === 1) return [want[0]]
  // Cut the circle where the wanted angles are furthest apart, and unroll it from there.
  let cut = 0
  let widest = -1
  for (let i = 0; i < n; i++) {
    const gap = mod(want[(i + 1) % n] - want[i], Math.PI * 2)
    if (gap > widest) {
      widest = gap
      cut = (i + 1) % n
    }
  }
  const idx = Array.from({ length: n }, (_, k) => (cut + k) % n)
  const a: number[] = []
  for (const [k, i] of idx.entries()) a.push(k ? a[k - 1] + wrap(want[i] - want[idx[k - 1]]) : want[i])
  // Taking out the room each needs before it turns the spacing into "never decreasing".
  const offset: number[] = []
  let acc = 0
  for (const [k, i] of idx.entries()) {
    offset.push(acc)
    acc += (room[i] + room[idx[(k + 1) % n]]) / 2
  }
  const blocks: { sum: number; count: number }[] = []
  for (let k = 0; k < n; k++) {
    blocks.push({ sum: a[k] - offset[k], count: 1 })
    while (blocks.length > 1 && blocks[blocks.length - 2].sum / blocks[blocks.length - 2].count > blocks[blocks.length - 1].sum / blocks[blocks.length - 1].count) {
      const last = blocks.pop()!
      blocks[blocks.length - 1].sum += last.sum
      blocks[blocks.length - 1].count += last.count
    }
  }
  const out = new Array<number>(n)
  let k = 0
  for (const b of blocks) for (let j = 0; j < b.count; j++, k++) out[idx[k]] = b.sum / b.count + offset[k]
  // Then round the circle: the last and the first keep their room too, neighbors
  // pushing each other apart until all are clear.
  const x = idx.map((i) => out[i])
  const turn = Math.PI * 2
  for (let sweep = 0; sweep < 4000; sweep++) {
    let moved = false
    for (let k = 0; k < n; k++) {
      const next = (k + 1) % n
      const need = (room[idx[k]] + room[idx[next]]) / 2
      const gap = (next ? x[next] : x[0] + turn) - x[k]
      if (gap < need - 1e-7) {
        const push = (need - gap) / 2 + 1e-7
        x[k] -= push
        x[next] += push
        moved = true
      }
    }
    if (!moved) break
  }
  for (let k = 0; k < n; k++) out[idx[k]] = x[k]
  if (!force && x.some((v, k) => ((k + 1) % n ? x[k + 1] : x[0] + turn) - v < (room[idx[k]] + room[idx[(k + 1) % n]]) / 2 - 1e-4)) return null
  return out
}

const mod = (a: number, m: number) => ((a % m) + m) % m
const wrap = (a: number) => mod(a + Math.PI, Math.PI * 2) - Math.PI

// ---- rings: a grid as an arc of its ring, its header at one end, its cards along it ----

/** A grid's header has its filter (and pages) past six cards. */
export const wideHead = (total: number) => total > 6

/** A grid's arc, from the top left corner of its box. */
export interface Arc {
  /** The middle of the rings. */
  cx: number
  cy: number
  inner: number
  outer: number
  /** Its ends, clockwise. */
  from: number
  to: number
  head: { x: number; y: number; width: number; height: number }
  width: number
  height: number
}

/** Rings: each grid's arc, from the last layout. */
export const arcs = new Map<string, Arc>()

/** Whether a point (from the top left corner of an arc's box) is on the arc, or this close to it. */
export function onArc(a: Arc, x: number, y: number, margin = 0): boolean {
  return inBand({ inner: a.inner, outer: a.outer, span: a.to - a.from, mid: (a.from + a.to) / 2 }, { x: x - a.cx, y: y - a.cy }, margin)
}

/** An arc's cards and header, from the middle of the rings. */
interface Fill {
  /** The radius of the ring it was made for, how much of it it takes, in how many rows. */
  r: number
  span: number
  rows: number
  inner: number
  outer: number
  /** Where each card's middle goes. */
  cards: Point[]
  head: Point
  headSize: Size
  /** Whether all its cards found room. */
  fits: boolean
}

interface Band {
  inner: number
  outer: number
  span: number
  mid: number
}

function inBand(b: Band, p: Point, margin: number): boolean {
  const rho = Math.hypot(p.x, p.y)
  if (rho < b.inner - margin || rho > b.outer + margin) return false
  return Math.abs(wrap(Math.atan2(p.y, p.x) - b.mid)) <= b.span / 2 + margin / Math.max(rho, 1)
}

/** Points along a band's edge. */
function rim(b: Band): Point[] {
  const out: Point[] = []
  const from = b.mid - b.span / 2
  for (let i = 0; i <= 24; i++) {
    const a = from + (b.span * i) / 24
    out.push({ x: b.inner * Math.cos(a), y: b.inner * Math.sin(a) }, { x: b.outer * Math.cos(a), y: b.outer * Math.sin(a) })
  }
  for (const a of [from, from + b.span])
    for (let i = 1; i < 6; i++) {
      const rho = b.inner + ((b.outer - b.inner) * i) / 6
      out.push({ x: rho * Math.cos(a), y: rho * Math.sin(a) })
    }
  return out
}

const headSize = (wide: boolean, n: number): Size => ({
  width: wide ? ARC_HEAD.wide : ARC_HEAD.narrow,
  // The "no match" line under it when a filter empties the grid.
  height: n ? FRAME_HEADER : FRAME_HEADER + 36,
})

/**
 * n cards along an arc of a ring of radius r, centered on angle mid, from the ring outward: its
 * header on top, the cards in rows, each row as close to the one before as its cards allow, and
 * centered between the ends, as many cards in each.
 */
function arcFill(r: number, mid: number, span: number, rows: number, n: number, rowH: number, head: Size): Fill {
  // The ring settles over many passes, asking the same again and again: remember, to a tenth of a pixel.
  r = Math.round(r * 10) / 10
  mid = Math.round(mid * 1e4) / 1e4
  span = Math.round(span * 1e5) / 1e5
  const key = `${r}|${mid}|${span}|${rows}|${n}|${rowH}|${head.width}|${head.height}`
  const known = fills.get(key)
  if (known) return known
  const f = fillArc(r, mid, span, rows, n, rowH, head)
  fills.set(key, f)
  return f
}

const fills = new Map<string, Fill>()

function fillArc(r: number, mid: number, span: number, rows: number, n: number, rowH: number, head: Size): Fill {
  const w = CARD_WIDTH
  const h = rowH
  const g = GRID_GAP
  const pad = ARC_PAD
  const hw = head.width / 2
  const hh = head.height / 2
  const inner = r
  const from = mid - span / 2
  const to = mid + span / 2
  // The cards go from the end higher up (or the left one) to the other.
  const level = Math.abs(Math.sin(from) - Math.sin(to)) < 0.02
  const first = level ? Math.cos(from) <= Math.cos(to) : Math.sin(from) < Math.sin(to)
  const dir = first ? 1 : -1
  const start = first ? from : to
  const end = first ? to : from
  // Each end's normal, toward the inside of the arc, and how far a box is in from that end.
  const inS = { x: -dir * Math.sin(start), y: dir * Math.cos(start) }
  const inE = { x: dir * Math.sin(end), y: -dir * Math.cos(end) }
  const clear = (n: Point, p: Point, hx: number, hy: number) => n.x * p.x + n.y * p.y - (Math.abs(n.x) * hx + Math.abs(n.y) * hy)
  const at = (rho: number, a: number) => ({ x: rho * Math.cos(a), y: rho * Math.sin(a) })
  // The angle at which a box on a ring of radius rho is just in from a line through the middle.
  const inFrom = (line: number, n: Point, hx: number, hy: number, rho: number, margin: number) =>
    line + dir * Math.asin(Math.min(1, (margin + Math.abs(n.x) * hx + Math.abs(n.y) * hy) / rho))
  // How close a box comes to the middle of the rings, and how far out it reaches.
  const near = (p: Point, hx: number, hy: number) => Math.hypot(Math.max(Math.abs(p.x) - hx, 0), Math.max(Math.abs(p.y) - hy, 0))
  const far = (p: Point, hx: number, hy: number) => Math.hypot(Math.abs(p.x) + hx, Math.abs(p.y) + hy)
  type Box = { p: Point; hx: number; hy: number }
  const hits = (p: Point, b: Box) => Math.abs(p.x - b.p.x) < w / 2 + b.hx + g - 2 && Math.abs(p.y - b.p.y) < h / 2 + b.hy + g - 2
  /** The smallest radius from lo to max at which ok holds, ok being false below some radius and true past it. */
  const least = (lo: number, ok: (rho: number) => boolean, max: number) => {
    let hi = lo
    while (!ok(hi)) {
      if (hi >= max) return null
      lo = hi
      hi = Math.min(max, hi + 24)
    }
    if (hi === lo) return hi
    while (hi - lo > 3) {
      const m = (lo + hi) / 2
      if (ok(m)) hi = m
      else lo = m
    }
    return hi
  }
  // How far past where it could first be a row or the header can have to go to clear what is before it.
  const most = Math.hypot(w + g, h + g) + 32

  // The header on top: along the outside of an arc above the middle of the rings, along the
  // inside of one below it, else at its end higher up.
  const up = -Math.sin(mid)
  const side = up > ARC_LEVEL ? "outer" : up < -ARC_LEVEL ? "inner" : "end"
  const fixed: Box[] = []
  let ph: Point | null = null
  let headOk = true
  /** At the end: the cards start past this angle, the header before it. */
  let after: number | null = null
  if (side !== "outer") {
    const headAt = (rho: number) =>
      side === "inner" ? at(rho, mid) : at(rho, inFrom(start, inS, hw, hh, rho, pad))
    // Halfway across the rows at the end; right in from the inside edge, along it.
    const lo = side === "inner" ? inner + pad + hh : inner + pad + (rows * h + (rows - 1) * g) / 2
    const rho = least(lo, (x) => near(headAt(x), hw, hh) >= inner + pad, lo + most) ?? lo
    ph = headAt(rho)
    headOk = clear(inS, ph, hw, hh) >= pad - 0.5 && clear(inE, ph, hw, hh) >= pad - 0.5
    // Along the inside, the rows go past it, further out. At the end, they start after it along the
    // arc instead: none goes beside it, out of the way, which would only make the arc thicker.
    if (side === "inner") fixed.push({ p: ph, hx: hw, hy: hh })
    if (side === "end") {
      const corners = [-1, 1].flatMap((sx) => [-1, 1].map((sy) => wrap(Math.atan2(ph!.y + sy * hh, ph!.x + sx * hw) - start)))
      after = start + dir * Math.max(...corners.map((c) => dir * c))
    }
  }

  /** Where a row of radius rho starts: in from the end, past the header if it is there. */
  const begin = (rho: number) => {
    let a = inFrom(start, inS, w / 2, h / 2, rho, pad)
    if (after !== null) {
      const n = { x: -dir * Math.sin(after), y: dir * Math.cos(after) }
      const past = inFrom(after, n, w / 2, h / 2, rho, g)
      if (dir * (past - a) > 0) a = past
    }
    return a
  }
  /** Up to limit cards along a row of radius rho from angle a, each just clear of the one before, as long as they fit. */
  const run = (rho: number, a: number, limit: number) => {
    const out: { p: Point; a: number }[] = []
    while (out.length < limit) {
      // At the end, none higher up than the header: on along the row until it is not.
      const high = (x: number) => ph !== null && side === "end" && rho * Math.sin(x) - h / 2 < ph.y - hh
      if (high(a)) {
        let lo = a
        let hi = a
        for (let i = 0; i < 100 && high(hi) && clear(inE, at(rho, hi), w / 2, h / 2) >= pad; i++) {
          lo = hi
          hi += (dir * 32) / rho
        }
        for (let i = 0; i < 4; i++) {
          const m = (lo + hi) / 2
          if (high(m)) lo = m
          else hi = m
        }
        a = hi
      }
      const p = at(rho, a)
      if (clear(inE, p, w / 2, h / 2) < pad - 0.5) break
      out.push({ p, a })
      // The next one just clear of it: side by side or one above the other, whichever comes first.
      let step = (w + g) / rho
      for (let i = 0; i < 3; i++) {
        const m = a + (dir * step) / 2
        const s = Math.abs(Math.sin(m))
        const c = Math.abs(Math.cos(m))
        const need = Math.min(s > 1e-6 ? (w + g) / s : Infinity, c > 1e-6 ? (h + g) / c : Infinity)
        step = 2 * Math.asin(Math.min(1, need / (2 * rho))) + 1e-4
      }
      for (let i = 0; i < 50; i++) {
        const q = at(rho, a + dir * step)
        if (Math.abs(q.x - p.x) >= w + g - 0.01 || Math.abs(q.y - p.y) >= h + g - 0.01) break
        step += 2 / rho
      }
      a += dir * step
    }
    return out
  }
  /** count cards in a row of radius rho, as far from one end as from the other; all it holds if count is Infinity. */
  const row = (rho: number, count: number): Point[] | null => {
    const a0 = begin(rho)
    let out = run(rho, a0, count)
    if (!Number.isFinite(count)) return out.map((x) => x.p)
    if (out.length < count) return null
    const last = out[out.length - 1]
    const ext = Math.abs(inE.x) * (w / 2) + Math.abs(inE.y) * (h / 2)
    const stop = end - dir * Math.asin(Math.min(1, (pad + ext) / rho))
    const slack = dir * (stop - last.a)
    if (slack > 1e-4) {
      const moved = run(rho, a0 + (dir * slack) / 2, count)
      if (moved.length === count) out = moved
    }
    return out.map((x) => x.p)
  }
  /** Whether these cards stay off the inside edge and clear of what is already placed. */
  const free = (cards: Point[] | null, placed: Box[]): cards is Point[] =>
    Boolean(cards && cards.length && cards.every((p) => near(p, w / 2, h / 2) >= inner + pad - 0.5 && placed.every((b) => !hits(p, b))))
  /**
   * Rows of these many cards (Infinity: as many as fit), each at the smallest radius where it is
   * free, and less than a row further out than below (where the rows full of cards go): else they
   * do not fit.
   */
  const stack = (counts: number[], below?: number[]) => {
    const placed: Box[] = [...fixed]
    const out: Point[][] = []
    const radii: number[] = []
    let lo = inner + pad + h / 2
    for (const [k, c] of counts.entries()) {
      if (!c) {
        out.push([])
        radii.push(lo)
        continue
      }
      // As close in as it is clear of what is placed. Too few cards fit there: they do not fit, rather
      // than go further out, where the ring is longer, and make the arc thicker for it.
      const fits = (x: number) => {
        const cards = row(x, c)
        return !cards || !cards.length || free(cards, placed)
      }
      const rho = least(lo, fits, below ? Math.max(lo, below[k]) + h + g : lo + most)
      if (rho === null) return null
      const cards = row(rho, c)
      if (!cards || !cards.length) return null
      out.push(cards)
      radii.push(rho)
      placed.push(...cards.map((p) => ({ p, hx: w / 2, hy: h / 2 })))
      // The next row no closer than a card is tall: cards side by side leave no room between them.
      lo = rho + 0.9 * (Math.min(w, h) + g)
    }
    return { rows: out, radii }
  }

  // How many each row holds, every row full, to share the cards out evenly.
  const full = headOk ? stack(Array.from({ length: rows }, () => Infinity)) : null
  const caps = full ? full.rows.map((x) => x.length) : Array.from({ length: rows }, () => 0)
  let counts: number[]
  if (!Number.isFinite(n)) counts = caps.map(() => Math.min(...caps))
  else {
    const even = Math.floor(n / rows)
    counts = caps.map(() => even)
    // An odd one out goes to the inner rows first, if they have room for it.
    const order = caps.map((_, k) => k).sort((x, y) => Number(caps[x] <= even) - Number(caps[y] <= even) || x - y)
    for (let left = n - even * rows, i = 0; left > 0; left--, i++) counts[order[i % rows]]++
  }
  let fits = headOk && counts.every((c, k) => c <= caps[k])
  const placedRows = fits && full ? stack(counts, full.radii) : null
  if (!placedRows) fits = false
  const cards = (placedRows?.rows ?? []).flat()

  // The header along the outside: just past the cards.
  if (side === "outer") {
    const boxes = cards.map((p) => ({ p, hx: w / 2, hy: h / 2 }))
    const clearOf = (q: Point) => boxes.every((b) => Math.abs(q.x - b.p.x) >= hw + b.hx + g - 0.5 || Math.abs(q.y - b.p.y) >= hh + b.hy + g - 0.5)
    const lo = Math.max(inner + pad + hh, ...cards.map((p) => Math.hypot(p.x, p.y)))
    const rho = least(lo, (x) => near(at(x, mid), hw, hh) >= inner + pad && clearOf(at(x, mid)), lo + most + hw) ?? lo
    ph = at(rho, mid)
    if (clear(inS, ph, hw, hh) < pad - 0.5 || clear(inE, ph, hw, hh) < pad - 0.5) fits = headOk = false
  }
  let outer = inner + 2 * pad + h
  for (const c of cards) outer = Math.max(outer, far(c, w / 2, h / 2) + pad)
  if (ph) outer = Math.max(outer, far(ph, hw, hh) + pad)
  return { r, span, rows, inner, outer, cards, head: ph ?? at(inner + pad + hh, mid), headSize: head, fits }
}

/** The shortest arc that holds n cards on a ring of radius r: one row if a quarter of the ring is enough for them. */
function arcShape(r: number, mid: number, n: number, rowH: number, wide: boolean, hint?: Fill | null): Fill {
  // To a pixel and a thousandth of a radian (two pixels out on the ring): the passes over a ring
  // that is settling ask the same again.
  r = Math.round(r)
  mid = Math.round(mid * 1e3) / 1e3
  const key = `${r}|${mid}|${n}|${rowH}|${wide}`
  const known = arcShapes.get(key)
  if (known) return known
  const head = headSize(wide, n)
  const f = shapeArc(r, mid, n, rowH, head, hint)
  arcShapes.set(key, f)
  return f
}

const arcShapes = new Map<string, Fill>()

/** Arc lengths go by steps of a 256th of a quarter of the ring. */
const SPAN_STEPS = 256

function shapeArc(r: number, mid: number, n: number, rowH: number, head: Size, hint?: Fill | null): Fill {
  const at = (rows: number, i: number) => arcFill(r, mid, (ARC_SPAN * i) / SPAN_STEPS, rows, n, rowH, head)
  let last: Fill | null = null
  for (let rows = 1; rows <= ARC_ROWS; rows++) {
    const full = at(rows, SPAN_STEPS)
    last = full
    if (!full.fits) continue
    // Near where it was on the pass before, most often a step or two away.
    if (hint && hint.rows === rows) {
      let i = Math.min(SPAN_STEPS, Math.max(1, Math.round((hint.span / ARC_SPAN) * SPAN_STEPS)))
      const up = !at(rows, i).fits
      for (let k = 0; k < 6; k++) {
        if (up) {
          if (at(rows, i + 1).fits) return at(rows, i + 1)
          i++
        } else {
          if (i <= 1 || !at(rows, i - 1).fits) return at(rows, i)
          i--
        }
      }
    }
    let lo = 0
    let hi = SPAN_STEPS
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1
      if (at(rows, m).fits) hi = m
      else lo = m
    }
    return at(rows, hi)
  }
  return last!
}

/** How many cards a quarter of a ring of radius r holds, around angle mid. */
function arcCap(r: number, mid: number, wide: boolean): number {
  const f = arcFill(r, mid, ARC_SPAN, ARC_ROWS, Infinity, ARC_ROW, headSize(wide, 1))
  return f.cards.length
}

/** The smallest ring a quarter of which holds n cards around angle mid. */
function arcLeast(mid: number, n: number, rowH: number, wide: boolean): number {
  mid = Math.round(mid * 1e4) / 1e4
  const key = `least|${mid}|${n}|${rowH}|${wide}`
  const known = leasts.get(key)
  if (known !== undefined) return known
  const out = leastArc(mid, n, rowH, wide)
  leasts.set(key, out)
  return out
}

const leasts = new Map<string, number>()

function leastArc(mid: number, n: number, rowH: number, wide: boolean): number {
  const head = headSize(wide, n)
  const fits = (r: number) => arcFill(r, mid, ARC_SPAN, ARC_ROWS, n, rowH, head).fits
  let lo = 0
  let hi = 400
  while (!fits(hi) && hi < 1e6) {
    lo = hi
    hi *= 2
  }
  while (hi - lo > 8) {
    const m = (lo + hi) / 2
    if (fits(m)) hi = m
    else lo = m
  }
  return Math.ceil(hi)
}

/** An arc's box, and the arc from its top left corner. */
function arcOf(f: Fill, mid: number): Arc {
  const from = mid - f.span / 2
  const to = mid + f.span / 2
  const pts: Point[] = []
  for (const rho of [f.inner, f.outer]) for (const a of [from, to]) pts.push({ x: rho * Math.cos(a), y: rho * Math.sin(a) })
  for (let k = Math.ceil(from / (Math.PI / 2)); k * (Math.PI / 2) <= to; k++) pts.push({ x: f.outer * Math.cos((k * Math.PI) / 2), y: f.outer * Math.sin((k * Math.PI) / 2) })
  const x = Math.floor(Math.min(...pts.map((p) => p.x)))
  const y = Math.floor(Math.min(...pts.map((p) => p.y)))
  return {
    cx: -x,
    cy: -y,
    inner: f.inner,
    outer: f.outer,
    from,
    to,
    head: { x: f.head.x - f.headSize.width / 2 - x, y: f.head.y - f.headSize.height / 2 - y, width: f.headSize.width, height: f.headSize.height },
    width: Math.ceil(Math.max(...pts.map((p) => p.x))) - x,
    height: Math.ceil(Math.max(...pts.map((p) => p.y))) - y,
  }
}
