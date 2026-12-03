/**
 * Where every card goes, in one of two arrangements.
 *
 * Stacked (the default): the exploration reads left to right. Under each card
 * sit its own cards (lists, secrets, its contributors' grid); to its right,
 * what Consensus found for it and the pages explored from it, the smallest
 * branches first so a big one never pushes its siblings far down.
 *
 * Rings: the first page in the middle, each step of the exploration one ring
 * further out, each page's cards next to it on the ring after. A grid shows as
 * its header, its cards along an arc of the next ring; how many a page holds
 * depends on how long that ring is.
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
/** Rings: between two rings, between two cards on a ring, and the widest arc a grid's page takes. */
const RING_STEP = 120
const RING_SPACING = 40
const RING_ARC = Math.PI / 2
/** Rings: a grid shows as its header, the cards around it. */
const RING_FRAME_WIDTH = 600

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
  /** Rings: how many contributors each grid's page holds, from the room on its ring. */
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
    }
    const levels: Item[][] = []
    const make = (id: string, node: TreeNode | null, parent: Item | null, depth: number): Item => {
      // A grid is only its header here: its cards go on the next ring, along an arc.
      const box = node?.grid
        ? { width: RING_FRAME_WIDTH, height: FRAME_HEADER + (node.grid.length ? 0 : FRAME_EMPTY) }
        : (size(id) ?? { width: CARD_WIDTH, height: 120 })
      if (node?.grid) frames.set(id, box)
      const it: Item = { id, node, size: box, parent, kids: [], depth, angle: 0, weight: 1 }
      ;(levels[depth] ??= []).push(it)
      if (node) {
        for (const c of column(node)) it.kids.push(make(c.id, c, it, depth + 1))
        for (const g of node.grid ?? []) it.kids.push(make(g, null, it, depth + 1))
      }
      it.weight = 1 + it.kids.reduce((n, k) => n + k.weight, 0)
      return it
    }
    if (!roots.length) return
    const center = make(roots[0].id, roots[0], null, 0)
    // Pages found without their parent: on the first ring too.
    for (const r of roots.slice(1)) center.kids.push(make(r.id, r, center, 1))

    // Along the ring and across it, an upright card takes room by its angle.
    const along = (it: Item, a: number) => Math.abs(Math.sin(a)) * it.size.width + Math.abs(Math.cos(a)) * it.size.height
    // Between rings, a card can be met from any side: its half diagonal keeps it clear.
    const corner = (it: Item) => Math.hypot(it.size.width, it.size.height) / 2
    const radii = [0]
    let reach = corner(center)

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
      // Far enough out to clear the ring before, and long enough to hold every card.
      let angles = ring.map((k) => k.parent!.angle)
      let r = 0
      let grow = 1
      // Room depends on the angles found: pack again with it until two packings agree.
      for (let pass = 0, done = 0; pass < 16 && done < 3; pass++) {
        const half = Math.max(...ring.map(corner))
        const room = ring.reduce((n, k, i) => n + along(k, angles[i]) + RING_SPACING, 0)
        r = grow * Math.max(radii[d - 1] + reach + half + RING_STEP, room / (Math.PI * 2 * 0.96))
        // Too crowded to keep each page's cards near it: a wider ring rather than cards far from their page.
        const packed = pack(want(r), ring.map((k, i) => (along(k, angles[i]) + RING_SPACING) / r), pass === 15)
        if (!packed) {
          grow *= 1.12
          continue
        }
        angles = packed
        done++
      }
      radii[d] = r
      ring.forEach((k, i) => (k.angle = angles[i]))
      reach = Math.max(...ring.map(corner))
    }

    for (const level of levels)
      for (const it of level) {
        const r = radii[it.depth] ?? 0
        positions.set(it.id, { x: r * Math.cos(it.angle) - it.size.width / 2, y: r * Math.sin(it.angle) - it.size.height / 2 })
        // A page as long as its arc can hold, a quarter of the ring at most.
        if (it.node?.grid) {
          const next = radii[it.depth + 1] ?? radii[it.depth] + RING_STEP + 300
          pageSizes.set(it.id, Math.max(4, Math.min(30, Math.floor((next * RING_ARC) / (CARD_WIDTH + RING_SPACING)))))
        }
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
