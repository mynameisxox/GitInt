/**
 * A link that leaves and enters through whichever sides face each other, so it
 * stays a clean curve wherever the card is: under its parent (stacked), around
 * it (rings), or left of it once placed by hand. A link from an email or
 * username row leaves at that row's height, on the side facing its card.
 */
import { BaseEdge, getBezierPath, Position, useInternalNode, type EdgeProps, type InternalNode } from "@xyflow/react"

function box(n: InternalNode) {
  const { x, y } = n.internals.positionAbsolute
  const w = n.measured.width ?? n.width ?? 0
  const h = n.measured.height ?? n.height ?? 0
  return { x, y, w, h, cx: x + w / 2, cy: y + h / 2 }
}

/** Where the line between the two centers crosses this card's border, and which side that is. */
function exit(from: ReturnType<typeof box>, to: ReturnType<typeof box>) {
  const dx = to.cx - from.cx
  const dy = to.cy - from.cy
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

export function FloatingEdge({
  source,
  target,
  sourceHandleId,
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
  const p = fromRow(a, b, s, sourceHandleId) ?? exit(a, b)
  const q = exit(b, { ...a, cx: p.x, cy: p.y })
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
