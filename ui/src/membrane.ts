/**
 * The outline of a contributor grid, drawn as an SVG path so it can give a
 * little: a card dragged out pulls a soft bulge from the edge, which tries to
 * hold on to it, harder and harder to stretch, until the card is far enough
 * out; then the outline lets go and eases back to its shape, never folding
 * inwards. Paths are written straight to the DOM, without going through React.
 */

export type Side = "top" | "right" | "bottom" | "left"
export type Hold = "inside" | "held" | "free"

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

interface Membrane {
  el: SVGPathElement
  w: number
  h: number
  /** The point of the outline nearest the card's center: where it holds on (frame coordinates). */
  x: number
  y: number
  /** How wide the pull spreads along the outline. */
  spread: number
  /** How far it reaches out. */
  amount: number
  /** The card got away: the outline is going back, and lets it be until it comes back in. */
  broken: boolean
  raf: number
}

const RADIUS = 18
/** How far the outline can follow a card before it lets go: it resists, it does not wrap. */
const REACH = 46
/** How far past the edge a card has to go, once fully out, to break free. */
const GIVE = 36
const BACK_MS = 420

const all = new Map<string, Membrane>()

export function register(id: string, el: SVGPathElement, w: number, h: number) {
  const m = all.get(id)
  if (m && m.el === el) {
    m.w = w
    m.h = h
  } else all.set(id, { el, w, h, x: 0, y: 0, spread: 1, amount: 0, broken: false, raf: 0 })
  draw(all.get(id)!)
}

export function unregister(id: string, el: SVGPathElement) {
  const m = all.get(id)
  if (m?.el !== el) return
  cancelAnimationFrame(m.raf)
  all.delete(id)
}

/**
 * Where a card stands with the grid it is leaving: inside it, held (partly or
 * just out, wrapped in the stretched outline), or free.
 */
export function track(id: string, frame: Rect, card: Rect): Hold {
  const m = all.get(id)
  const over: Record<Side, number> = {
    left: frame.x - card.x,
    right: card.x + card.width - (frame.x + frame.width),
    top: frame.y - card.y,
    bottom: card.y + card.height - (frame.y + frame.height),
  }
  const side = (Object.keys(over) as Side[]).reduce((a, b) => (over[b] > over[a] ? b : a))
  const out = over[side]
  const along = side === "top" || side === "bottom"
  const across = along ? card.height : card.width
  const cx = card.x + card.width / 2
  const cy = card.y + card.height / 2
  const centerIn = cx > frame.x && cx < frame.x + frame.width && cy > frame.y && cy < frame.y + frame.height

  if (m?.broken) {
    if (!centerIn) return "free"
    m.broken = false // back in: the grid takes it again
  }
  if (out <= 0) {
    if (m && m.amount && !m.raf) {
      m.amount = 0
      draw(m)
    }
    return "inside"
  }
  if (out > across + GIVE) {
    if (m) {
      m.broken = true
      shrink(m)
    }
    return "free"
  }
  if (m) {
    cancelAnimationFrame(m.raf)
    m.raf = 0
    // Held at the point of the outline nearest the card's center, a corner included.
    const lx = cx - frame.x
    const ly = cy - frame.y
    if (centerIn) {
      const d = { left: lx, right: frame.width - lx, top: ly, bottom: frame.height - ly }
      const near = (Object.keys(d) as Side[]).reduce((a, b) => (d[b] < d[a] ? b : a))
      m.x = near === "left" ? 0 : near === "right" ? frame.width : lx
      m.y = near === "top" ? 0 : near === "bottom" ? frame.height : ly
    } else {
      m.x = Math.min(Math.max(lx, 0), frame.width)
      m.y = Math.min(Math.max(ly, 0), frame.height)
    }
    // Wide and soft, and harder to pull the further it goes.
    m.spread = 0.3 * ((card.width + card.height) / 2) + 70
    m.amount = REACH * (1 - Math.exp(-out / 150))
    draw(m)
  }
  return "held"
}

/** The card went back in, or was dropped before getting away: the outline lets go. */
export function letGo(id: string) {
  const m = all.get(id)
  if (!m) return
  m.broken = false
  shrink(m)
}

/** Back to its shape: quick at first, then settling, and never past it. */
function shrink(m: Membrane) {
  if (m.raf || m.amount < 0.5) return
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    m.amount = 0
    draw(m)
    return
  }
  const from = m.amount
  const start = performance.now()
  const step = (now: number) => {
    const k = Math.min(1, (now - start) / BACK_MS)
    m.amount = from * (1 - k) ** 3
    draw(m)
    m.raf = k < 1 ? requestAnimationFrame(step) : 0
    if (k >= 1) {
      m.amount = 0
      draw(m)
    }
  }
  m.raf = requestAnimationFrame(step)
}

function draw(m: Membrane) {
  const still = m.amount < 0.05
  m.el.setAttribute("d", outline(m.w, m.h, still ? null : m))
  // Stretched, the film catches the light.
  const k = Math.min(1, m.amount / 40)
  if (m.el.dataset.tone === "zone") {
    // A zone: its own color, more of it as it stretches.
    m.el.style.stroke = still ? "" : `color-mix(in oklab, var(--zone) ${(40 + 35 * k).toFixed(1)}%, transparent)`
    m.el.style.fill = still ? "" : `color-mix(in oklab, var(--zone) ${(7 + 5 * k).toFixed(1)}%, transparent)`
    return
  }
  m.el.style.stroke = still ? "" : `color-mix(in oklab, var(--color-ink) ${(8 + 27 * k).toFixed(1)}%, transparent)`
  m.el.style.fill = still ? "" : `color-mix(in oklab, var(--color-frame), var(--color-ink) ${(1.5 * k).toFixed(2)}%)`
}

/** A rounded rectangle; pulled out around one point when a card is leaving. */
export function outline(w: number, h: number, pull: Pick<Membrane, "x" | "y" | "spread" | "amount"> | null): string {
  const r = Math.min(RADIUS, w / 2, h / 2)
  if (!pull) {
    return `M ${r} 0 L ${w - r} 0 A ${r} ${r} 0 0 1 ${w} ${r} L ${w} ${h - r} A ${r} ${r} 0 0 1 ${w - r} ${h} L ${r} ${h} A ${r} ${r} 0 0 1 0 ${h - r} L 0 ${r} A ${r} ${r} 0 0 1 ${r} 0 Z`
  }
  // Every point moves out along the outline's normal, the most at the pull point
  // and less and less away from it: a soft bulge, rounded even over a corner.
  const pts = samples(w, h, r).map(([x, y, nx, ny]) => {
    const d2 = (x - pull.x) ** 2 + (y - pull.y) ** 2
    const k = pull.amount * Math.exp(-d2 / (2 * pull.spread ** 2))
    return [x + nx * k, y + ny * k]
  })
  // Smoothed through the midpoints, so no angle shows between samples.
  const mid = (a: number[], b: number[]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  const f = (n: number) => +n.toFixed(2)
  const n = pts.length
  const start = mid(pts[n - 1], pts[0])
  const out = [`M ${f(start[0])} ${f(start[1])}`]
  for (let i = 0; i < n; i++) {
    const m = mid(pts[i], pts[(i + 1) % n])
    out.push(`Q ${f(pts[i][0])} ${f(pts[i][1])} ${f(m[0])} ${f(m[1])}`)
  }
  return out.join(" ") + " Z"
}

/** Points around a rounded rectangle, clockwise, with their outward normal: [x, y, nx, ny]. */
const cache = new Map<string, number[][]>()
function samples(w: number, h: number, r: number): number[][] {
  const key = `${w}x${h}`
  const hit = cache.get(key)
  if (hit) return hit
  const step = 8
  const pts: number[][] = []
  const line = (x0: number, y0: number, x1: number, y1: number, nx: number, ny: number) => {
    const len = Math.hypot(x1 - x0, y1 - y0)
    const count = Math.max(1, Math.round(len / step))
    for (let i = 0; i < count; i++) pts.push([x0 + ((x1 - x0) * i) / count, y0 + ((y1 - y0) * i) / count, nx, ny])
  }
  const arc = (cx: number, cy: number, from: number) => {
    for (let i = 0; i < 4; i++) {
      const a = from + (i / 4) * (Math.PI / 2)
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a), Math.cos(a), Math.sin(a)])
    }
  }
  line(r, 0, w - r, 0, 0, -1)
  arc(w - r, r, -Math.PI / 2)
  line(w, r, w, h - r, 1, 0)
  arc(w - r, h - r, 0)
  line(w - r, h, r, h, 0, 1)
  arc(r, h - r, Math.PI / 2)
  line(0, h - r, 0, r, -1, 0)
  arc(r, r, Math.PI)
  if (cache.size > 20) cache.clear()
  cache.set(key, pts)
  return pts
}
