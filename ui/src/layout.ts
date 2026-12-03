/**
 * Where every card goes, in one of two arrangements.
 *
 * Radial: the first page sits in the middle and what hangs from it fans out
 * around it; further out, each card's children fan out away from its own
 * parent. A branch is laid out first, then pushed out along its direction just
 * far enough to clear its parent and its siblings, so branches never overlap
 * and links stay short instead of running across the graph.
 *
 * Tree: left to right. Each card's children stack in a column to its right.
 *
 * In both, a frame lays its cards out in masonry columns, so a repo with many
 * contributors grows into a block instead of one endless column. A card pulled
 * out of a grid by hand sits where it was dropped, relative to its parent, and
 * takes no room.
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
/** Radial: between a card and its children (room for the link and its label), and between siblings. */
const RING_GAP = 96
const SIBLING_GAP = 40
/** Radial: how wide a card's children fan out, per child and at most. */
const FAN_STEP = 0.5
const FAN_MAX = Math.PI * 0.95

export type Arrangement = "radial" | "tree"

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
}

interface Box {
  x0: number
  y0: number
  x1: number
  y1: number
}

export function layout(
  roots: TreeNode[],
  size: (id: string) => Size | undefined,
  /** Where a free card sits, relative to its parent's place. */
  freeAt: (id: string) => Point | undefined,
  arrangement: Arrangement = "radial",
): Layout {
  const positions = new Map<string, Point>()
  const frames = new Map<string, Size>()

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

  // ---- tree ----

  function tree() {
    const blocks = new Map<TreeNode, Size>()

    function measure(node: TreeNode): Size {
      const s = own(node)
      for (const c of node.children) if (c.free) measure(c)
      const kids = column(node)
      if (!kids.length) {
        blocks.set(node, s)
        return s
      }
      let w = 0
      let h = 0
      for (const c of kids) {
        const b = measure(c)
        w = Math.max(w, b.width)
        h += b.height
      }
      h += GAP_Y * (kids.length - 1)
      const block = { width: s.width + GAP_X + w, height: Math.max(s.height, h) }
      blocks.set(node, block)
      return block
    }

    function place(node: TreeNode, x: number, y: number) {
      const s = own(node)
      const block = blocks.get(node)!
      // A card centered on its children when they are few, top-aligned otherwise.
      const offset = block.height > s.height && block.height < s.height * 2.2 ? (block.height - s.height) / 2 : 0
      positions.set(node.id, { x, y: y + offset })
      if (node.grid) placeGrid(node, x, y + offset)
      let cy = y
      for (const c of column(node)) {
        place(c, x + s.width + GAP_X, cy)
        cy += blocks.get(c)!.height + GAP_Y
      }
      for (const c of node.children) {
        if (!c.free) continue
        const rel = freeAt(c.id) ?? { x: s.width + GAP_X, y: 0 }
        place(c, x + rel.x, y + offset + rel.y)
      }
    }

    let y = 0
    for (const root of roots) {
      const b = measure(root)
      place(root, 0, y)
      y += b.height + ROOT_GAP
    }
  }

  // ---- radial ----

  function radial() {
    const weights = new Map<TreeNode, number>()
    const weight = (node: TreeNode): number => {
      let w = weights.get(node)
      if (w !== undefined) return w
      const s = own(node)
      w = s.width * s.height
      for (const c of column(node)) w += weight(c)
      weights.set(node, w)
      return w
    }

    /** A branch laid out around its card: centers relative to the card's, and the box it all fits in. */
    function branch(node: TreeNode, outward: number | null): { at: Map<string, Point>; box: Box } {
      const s = own(node)
      const at = new Map<string, Point>([[node.id, { x: 0, y: 0 }]])
      const self: Box = { x0: -s.width / 2, y0: -s.height / 2, x1: s.width / 2, y1: s.height / 2 }
      let box = { ...self }
      const kids = column(node)
      if (!kids.length) return { at, box }

      // Each child gets a share of the fan as wide as its branch is big.
      const shares = kids.map((k) => Math.sqrt(weight(k)))
      const total = shares.reduce((a, b) => a + b, 0)
      let acc = 0
      const angles = shares.map((w) => {
        const mid = (acc + w / 2) / total
        acc += w
        if (outward === null) return (mid - shares[0] / 2 / total) * Math.PI * 2
        const fan = kids.length === 1 ? 0 : Math.min(FAN_MAX, kids.length * FAN_STEP)
        return outward - fan / 2 + fan * mid
      })

      // The smallest branches first: single cards (a Consensus card, a list) stay
      // close to their parent, and the big branches, placed last, go out past them.
      const order = kids.map((_, i) => i).sort((a, b) => shares[a] - shares[b])
      const taken: { box: Box; gap: number }[] = [{ box: self, gap: RING_GAP }]
      for (const i of order) {
        const b = branch(kids[i], angles[i])
        const u = { x: Math.cos(angles[i]), y: Math.sin(angles[i]) }
        const d = clearance(b.box, u, taken)
        const c = { x: d * u.x, y: d * u.y }
        for (const [id, p] of b.at) at.set(id, { x: p.x + c.x, y: p.y + c.y })
        const placed = shift(b.box, c)
        taken.push({ box: placed, gap: SIBLING_GAP })
        box = union(box, placed)
      }
      return { at, box }
    }

    /** Centers to places, then grids and cards dropped by hand, all down the tree. */
    const settle = (node: TreeNode, centers: Map<string, Point>) => {
      const c = centers.get(node.id)!
      const s = own(node)
      const p = { x: c.x - s.width / 2, y: c.y - s.height / 2 }
      positions.set(node.id, p)
      if (node.grid) placeGrid(node, p.x, p.y)
      for (const k of node.children) {
        if (!k.free) {
          settle(k, centers)
          continue
        }
        const rel = freeAt(k.id) ?? { x: s.width + GAP_X, y: 0 }
        const ks = own(k)
        const at = { x: p.x + rel.x + ks.width / 2, y: p.y + rel.y + ks.height / 2 }
        const b = branch(k, Math.atan2(at.y - c.y, at.x - c.x))
        settle(k, new Map([...b.at].map(([id, q]) => [id, { x: q.x + at.x, y: q.y + at.y }])))
      }
    }

    let x = 0
    for (const root of roots) {
      const b = branch(root, null)
      const origin = { x: x - b.box.x0, y: 0 }
      settle(root, new Map([...b.at].map(([id, q]) => [id, { x: q.x + origin.x, y: q.y + origin.y }])))
      x += b.box.x1 - b.box.x0 + ROOT_GAP
    }
  }

  if (arrangement === "tree") tree()
  else radial()
  return { positions, frames }
}

const shift = (b: Box, p: Point): Box => ({ x0: b.x0 + p.x, y0: b.y0 + p.y, x1: b.x1 + p.x, y1: b.y1 + p.y })
const union = (a: Box, b: Box): Box => ({
  x0: Math.min(a.x0, b.x0),
  y0: Math.min(a.y0, b.y0),
  x1: Math.max(a.x1, b.x1),
  y1: Math.max(a.y1, b.y1),
})

/** How far along `u` a box must go to stay clear of every box already taken, each with its gap. */
function clearance(b: Box, u: Point, taken: { box: Box; gap: number }[]): number {
  // For each box taken, the distances at which ours would overlap it.
  const blocked: [number, number][] = []
  for (const { box: o, gap } of taken) {
    const x = along(u.x, o.x0 - gap - b.x1, o.x1 + gap - b.x0)
    const y = along(u.y, o.y0 - gap - b.y1, o.y1 + gap - b.y0)
    const lo = Math.max(x[0], y[0])
    const hi = Math.min(x[1], y[1])
    if (lo < hi) blocked.push([lo, hi])
  }
  let d = 0
  for (let moved = true; moved; ) {
    moved = false
    for (const [lo, hi] of blocked)
      if (d > lo - 0.5 && d < hi) {
        d = hi + 0.5
        moved = true
      }
  }
  return d
}

/** The distances d for which lo < d·k < hi. */
function along(k: number, lo: number, hi: number): [number, number] {
  if (Math.abs(k) < 1e-9) return lo < 0 && 0 < hi ? [-Infinity, Infinity] : [0, 0]
  return k > 0 ? [lo / k, hi / k] : [hi / k, lo / k]
}
