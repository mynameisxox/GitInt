/**
 * Where every card goes: the exploration reads left to right. Under each card
 * sit its own cards (lists, secrets, its contributors' grid); to its right,
 * what Consensus found for it and the pages explored from it, the smallest
 * branches first so a big one never pushes its siblings far down.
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
/** How far a card's own cards sit in from its left edge. */
const INDENT = 40

/** A grid's header has its filter (and pages) past six cards. */
export const wideHead = (total: number) => total > 6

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

export function layout(
  roots: TreeNode[],
  size: (id: string) => Size | undefined,
  /** Where a free card sits, relative to its parent's place. */
  freeAt: (id: string) => Point | undefined,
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
  /** A card's own cards (Consensus, secrets, lists, its grid), not the pages explored from it. */
  const satellite = (n: TreeNode) => /^(consensus|secrets|list|frame):/.test(n.id)

  // A card's own cards under it, the pages explored from it to its right.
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
  return { positions, frames }
}
