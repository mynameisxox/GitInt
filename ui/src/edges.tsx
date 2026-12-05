/**
 * A link that leaves and enters through whichever sides face each other, so it
 * stays a clean curve wherever the card is: under its parent (stacked), around
 * it (rings), or left of it once placed by hand. A link from an email or
 * username row leaves at that row's height, on the side facing its card.
 */
import { BaseEdge, getBezierPath, Position, useInternalNode, type EdgeProps, type InternalNode } from "@xyflow/react"
import { arcs, type Arc } from "./layout"

function box(n: InternalNode) {
  const { x, y } = n.internals.positionAbsolute
  const w = n.measured.width ?? n.width ?? 0
  const h = n.measured.height ?? n.height ?? 0
  const card = (n.data as { card?: { kind: string; round?: boolean } }).card
  const arc = card?.kind === "frame" && card.round ? arcs.get(n.id) : undefined
  return { x, y, w, h, cx: x + w / 2, cy: y + h / 2, arc }
}

/** Where the line between the two centers crosses this card's border, and which side that is. */
function exit(from: Omit<ReturnType<typeof box>, "arc"> & { arc?: Arc }, to: { cx: number; cy: number }) {
  const dx = to.cx - from.cx
  const dy = to.cy - from.cy
  const a = from.arc
  if (a) {
    // An arc: from the middle of its inside or outside edge, whichever faces the other card.
    const sx = from.w / a.width
    const sy = from.h / a.height
    const c = { x: from.x + a.cx * sx, y: from.y + a.cy * sy }
    const mid = (a.from + a.to) / 2
    const u = { x: Math.cos(mid), y: Math.sin(mid) }
    const rho = Math.hypot(to.cx - c.x, to.cy - c.y) < (a.inner + a.outer) / 2 ? a.inner : a.outer
    const out = rho === a.outer ? 1 : -1
    const side = Math.abs(u.x) > Math.abs(u.y) ? (u.x * out > 0 ? Position.Right : Position.Left) : u.y * out > 0 ? Position.Bottom : Position.Top
    return { x: c.x + u.x * rho * sx, y: c.y + u.y * rho * sy, side }
  }
  const sx = dx ? from.w / 2 / Math.abs(dx) : Infinity
  const sy = dy ? from.h / 2 / Math.abs(dy) : Infinity
  if (sx < sy) return { x: from.cx + Math.sign(dx) * (from.w / 2), y: from.cy + dy * sx, side: dx > 0 ? Position.Right : Position.Left }
  return { x: from.cx + dx * sy, y: from.cy + Math.sign(dy) * (from.h / 2), side: dy > 0 ? Position.Bottom : Position.Top }
}

/** Leaves at the row's height, through the left or right side, whichever faces the other card. */
function fromRow(from: ReturnType<typeof box>, to: ReturnType<typeof box>, n: InternalNode, handle: string | null | undefined) {
  const h = handle ? n.internals.handleBounds?.source?.find((x) => x.id === handle) : undefined
  if (!h) return null
  const right = to.cx >= from.cx
  return { x: right ? from.x + from.w : from.x, y: from.y + h.y + h.height / 2, side: right ? Position.Right : Position.Left }
}

/**
 * Between two cards one above the other (two pages in one column): out of
 * their right sides, around whatever sits between them, from their headers.
 */
function around(a: ReturnType<typeof box>, b: ReturnType<typeof box>) {
  const ax = a.x + a.w
  const bx = b.x + b.w
  const ay = a.y + Math.min(28, a.h / 2)
  const by = b.y + Math.min(28, b.h / 2)
  const d = Math.min(220, 70 + Math.abs(by - ay) * 0.12)
  const far = Math.max(ax, bx) + d
  return {
    path: `M ${ax},${ay} C ${far},${ay} ${far},${by} ${bx},${by}`,
    labelX: (ax + bx) / 8 + (far * 3) / 4,
    labelY: (ay + by) / 2,
  }
}

export function FloatingEdge({
  source,
  target,
  sourceHandleId,
  data,
  label,
  labelStyle,
  labelBgStyle,
  labelBgPadding,
  labelBgBorderRadius,
  style,
}: EdgeProps) {
  const s = useInternalNode(source)
  const t = useInternalNode(target)
  if (!s || !t) return null
  const a = box(s)
  const b = box(t)
  if ((data as { around?: boolean } | undefined)?.around && Math.abs(a.cx - b.cx) < (a.w + b.w) / 2) {
    const r = around(a, b)
    return (
      <BaseEdge
        path={r.path}
        style={style}
        label={label}
        labelX={r.labelX}
        labelY={r.labelY}
        labelStyle={labelStyle}
        labelBgStyle={labelBgStyle}
        labelBgPadding={labelBgPadding}
        labelBgBorderRadius={labelBgBorderRadius}
      />
    )
  }
  // Toward an arc: toward the middle of its edge, not the middle of its box (off the arc).
  const aim = b.arc ? exit(b, a) : null
  const p = fromRow(a, b, s, sourceHandleId) ?? exit(a, aim ? { cx: aim.x, cy: aim.y } : b)
  const q = exit(b, { cx: p.x, cy: p.y })
  const [path, labelX, labelY] = getBezierPath({
    sourceX: p.x,
    sourceY: p.y,
    sourcePosition: p.side,
    targetX: q.x,
    targetY: q.y,
    targetPosition: q.side,
  })
  return (
    <BaseEdge
      path={path}
      style={style}
      label={label}
      labelX={labelX}
      labelY={labelY}
      labelStyle={labelStyle}
      labelBgStyle={labelBgStyle}
      labelBgPadding={labelBgPadding}
      labelBgBorderRadius={labelBgBorderRadius}
    />
  )
}
