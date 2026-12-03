/**
 * Left-to-right exploration tree. Each card's children stack in a column to its
 * right; a frame lays its cards out in masonry columns, so a repo with many
 * contributors grows into a block instead of one endless column. A card pulled
 * out of a grid by hand sits where it was dropped, relative to its parent, and
 * takes no room in the column.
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
  const blocks = new Map<TreeNode, Size>()

  function frameSize(node: TreeNode): Size {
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

  const column = (node: TreeNode) => node.children.filter((c) => !c.free)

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

  let y = 0
  for (const root of roots) {
    const b = measure(root)
    place(root, 0, y)
    y += b.height + ROOT_GAP
  }
  return { positions, frames }
}
