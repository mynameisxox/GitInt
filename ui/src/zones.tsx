/**
 * Zones: colored areas drawn on the canvas, under the cards and their links, to
 * sort them out. Cards inside a zone when it is drawn, or dropped in it later,
 * are pinned to it: they move with it, and come out of it the way a contributor
 * leaves its grid, through an outline that gives (membrane.ts).
 */
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import { createPortal } from "react-dom"
import { useReactFlow, useViewport } from "@xyflow/react"
import { SquareDashed, Trash2 } from "lucide-react"
import { outline, register, unregister } from "./membrane"
import type { Point } from "./layout"

export const ZONE_COLORS = [
  { id: "gray", name: "Gray" },
  { id: "blue", name: "Blue" },
  { id: "green", name: "Green" },
  { id: "yellow", name: "Yellow" },
  { id: "red", name: "Red" },
  { id: "purple", name: "Purple" },
] as const
export type ZoneColor = (typeof ZONE_COLORS)[number]["id"]

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Zone extends Rect {
  id: string
  color: ZoneColor
  title: string
  /** Cards pinned to it, at their place from its top left corner. */
  members: Record<string, Point>
}

const MIN_W = 200
const MIN_H = 120
/** Around the cards it holds: a zone can't be made smaller than them. */
const PAD = 16
/** Its head: the title row, as far in from the top as from the side (see .zone-head). */
export const ZONE_HEAD = 44
/** Where its cards may start: under its head (title, colors, bin), and in from its edges. */
export const ZONE_TOP = ZONE_HEAD
export const ZONE_INSET = PAD

export function isZoneColor(c: unknown): c is ZoneColor {
  return ZONE_COLORS.some((z) => z.id === c)
}

/** The smallest zone under a point, but `exclude`. */
export function zoneAt(zones: Zone[], p: Point, exclude?: string | null): Zone | null {
  let best: Zone | null = null
  for (const z of zones) {
    if (z.id === exclude) continue
    if (p.x < z.x || p.y < z.y || p.x > z.x + z.width || p.y > z.y + z.height) continue
    if (!best || z.width * z.height < best.width * best.height) best = z
  }
  return best
}

/** A zone being moved or resized: drawn there until it is let go. */
export type Live = { id: string; dx: number; dy: number } | { id: string; rect: Rect }

export interface ZoneHandlers {
  dragStart: (id: string) => void
  drag: (id: string, dx: number, dy: number) => void
  dragEnd: (id: string, dx: number, dy: number) => void
  resize: (id: string, rect: Rect) => void
  resizeEnd: (id: string, rect: Rect) => void
  /** Where the cards it holds are: it can't be made smaller. */
  content: (id: string) => Rect | null
  title: (id: string, title: string) => void
  color: (id: string, color: ZoneColor) => void
  remove: (id: string) => void
}

/**
 * Drawn inside React Flow's viewport, before its links and cards: under them, and
 * panned and zoomed with them.
 */
export function ZoneLayer({
  zones,
  live,
  editing,
  onEditing,
  drop,
  taken,
  on,
}: {
  zones: Zone[]
  live: Live | null
  editing: string | null
  onEditing: (id: string | null) => void
  drop: string | null
  taken: string | null
  on: ZoneHandlers
}) {
  const marker = useRef<HTMLSpanElement>(null)
  const [host, setHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const viewport = marker.current?.closest(".react-flow")?.querySelector(".react-flow__viewport")
    if (!viewport) return
    const el = document.createElement("div")
    el.className = "zones"
    viewport.prepend(el)
    setHost(el)
    return () => el.remove()
  }, [])
  if (!host) return <span ref={marker} hidden />
  // The larger ones under the smaller ones, so a zone drawn inside another shows.
  const ordered = [...zones].sort((a, b) => b.width * b.height - a.width * a.height)
  const layer = createPortal(
    ordered.map((z) => {
      const l = live?.id === z.id ? live : null
      const rect = l ? ("rect" in l ? l.rect : { x: z.x + l.dx, y: z.y + l.dy, width: z.width, height: z.height }) : z
      return (
        <ZoneView
          key={z.id}
          zone={z}
          rect={rect}
          active={Boolean(l)}
          editing={editing === z.id}
          onEditing={onEditing}
          drop={drop === z.id}
          taken={taken === z.id}
          on={on}
        />
      )
    }),
    host,
  )
  return (
    <>
      <span ref={marker} hidden />
      {layer}
    </>
  )
}

/** Follows the pointer from a pointerdown, in canvas units, past a few pixels. */
function useDrag() {
  const { zoom } = useViewport()
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  return (e: ReactPointerEvent, move: (dx: number, dy: number) => void, end: (dx: number, dy: number, moved: boolean) => void) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    const sx = e.clientX
    const sy = e.clientY
    let moved = false
    let dx = 0
    let dy = 0
    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return
      moved = true
      dx = (ev.clientX - sx) / zoomRef.current
      dy = (ev.clientY - sy) / zoomRef.current
      move(dx, dy)
    }
    const onUp = () => {
      el.removeEventListener("pointermove", onMove)
      el.removeEventListener("pointerup", onUp)
      el.removeEventListener("pointercancel", onUp)
      end(dx, dy, moved)
    }
    el.addEventListener("pointermove", onMove)
    el.addEventListener("pointerup", onUp)
    el.addEventListener("pointercancel", onUp)
  }
}

const EDGES = ["n", "e", "s", "w", "ne", "se", "sw", "nw"] as const
type Edge = (typeof EDGES)[number]

function ZoneView({
  zone,
  rect,
  active,
  editing,
  onEditing,
  drop,
  taken,
  on,
}: {
  zone: Zone
  rect: Rect
  /** Being moved or resized: it lights up, as when a card is dropped in. */
  active: boolean
  editing: boolean
  onEditing: (id: string | null) => void
  drop: boolean
  taken: boolean
  on: ZoneHandlers
}) {
  const path = useRef<SVGPathElement>(null)
  const { width, height } = rect
  useLayoutEffect(() => {
    if (path.current) register(zone.id, path.current, width, height)
  }, [zone.id, width, height])
  useEffect(() => {
    const el = path.current
    return () => {
      if (el) unregister(zone.id, el)
    }
  }, [zone.id])
  const startDrag = useDrag()

  // The head moves the zone, its title included: a click on the title renames it.
  const onHead = (e: ReactPointerEvent) => {
    const target = e.target as HTMLElement
    if (target.closest(".zone-tools, input")) return
    const onTitle = Boolean(target.closest(".zone-title"))
    on.dragStart(zone.id)
    startDrag(
      e,
      (dx, dy) => on.drag(zone.id, dx, dy),
      (dx, dy, moved) => {
        on.dragEnd(zone.id, moved ? dx : 0, moved ? dy : 0)
        if (!moved && onTitle) onEditing(zone.id)
      },
    )
  }

  const onEdge = (edge: Edge) => (e: ReactPointerEvent) => {
    const start = { x: zone.x, y: zone.y, width: zone.width, height: zone.height }
    const content = on.content(zone.id)
    const resized = (dx: number, dy: number): Rect => {
      let x1 = start.x
      let y1 = start.y
      let x2 = start.x + start.width
      let y2 = start.y + start.height
      if (edge.includes("w")) x1 = Math.min(x1 + dx, x2 - MIN_W, content ? content.x - PAD : Infinity)
      if (edge.includes("e")) x2 = Math.max(x2 + dx, x1 + MIN_W, content ? content.x + content.width + PAD : -Infinity)
      if (edge.includes("n")) y1 = Math.min(y1 + dy, y2 - MIN_H, content ? content.y - ZONE_TOP : Infinity)
      if (edge.includes("s")) y2 = Math.max(y2 + dy, y1 + MIN_H, content ? content.y + content.height + PAD : -Infinity)
      return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 }
    }
    startDrag(
      e,
      (dx, dy) => on.resize(zone.id, resized(dx, dy)),
      (dx, dy, moved) => on.resizeEnd(zone.id, moved ? resized(dx, dy) : start),
    )
  }

  return (
    <div
      data-zone={zone.color}
      className={`zone${drop ? " drop" : ""}${active ? " active" : ""}${taken ? " taken" : ""}`}
      style={{ transform: `translate(${rect.x}px, ${rect.y}px)`, width, height }}
    >
      <svg aria-hidden="true" className="membrane" width={width} height={height}>
        <path ref={path} data-tone="zone" d={outline(width, height, null)} />
      </svg>
      <div onPointerDown={onHead} className="zone-head nopan" style={{ height: ZONE_HEAD }}>
        {editing ? (
          <TitleInput
            value={zone.title}
            onDone={(title) => {
              if (title !== null) on.title(zone.id, title)
              onEditing(null)
            }}
          />
        ) : (
          <button
            type="button"
            // From the keyboard: the pointer goes through the head (see onHead).
            onClick={(e) => {
              if (e.detail === 0) onEditing(zone.id)
            }}
            title="Drag to move the zone, click to rename it"
            className={`zone-title min-w-0 truncate text-left ${zone.title ? "" : "untitled"}`}
          >
            {zone.title || "Add a title"}
          </button>
        )}
        <div className="zone-tools flex shrink-0 items-center gap-0.5">
          {ZONE_COLORS.map((c) => (
            <button
              key={c.id}
              type="button"
              aria-label={`${c.name} zone`}
              aria-pressed={zone.color === c.id}
              title={c.name}
              onClick={() => on.color(zone.id, c.id)}
              className="press grid size-7 place-items-center rounded-[10px] hover:bg-hover"
            >
              <span data-zone={c.id} className={`swatch size-3 ${zone.color === c.id ? "on" : ""}`} />
            </button>
          ))}
          <span className="mx-1 h-4 w-px bg-line" />
          <button
            type="button"
            aria-label="Delete zone"
            title="Delete zone (its cards stay where they are)"
            onClick={() => on.remove(zone.id)}
            className="press grid size-7 place-items-center rounded-[10px] text-fg-subtle hover:bg-hover hover:text-danger"
          >
            <Trash2 aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
          </button>
        </div>
      </div>
      {EDGES.map((edge) => (
        <div key={edge} onPointerDown={onEdge(edge)} className={`zone-edge nopan ${edge}`} />
      ))}
    </div>
  )
}

function TitleInput({ value, onDone }: { value: string; onDone: (title: string | null) => void }) {
  const [text, setText] = useState(value)
  const done = useRef(false)
  const finish = (title: string | null) => {
    if (done.current) return
    done.current = true
    onDone(title)
  }
  return (
    <input
      autoFocus
      value={text}
      maxLength={80}
      onChange={(e) => setText(e.target.value)}
      onFocus={(e) => e.target.select()}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(text.trim())
        if (e.key === "Escape") finish(null)
        e.stopPropagation()
      }}
      onBlur={() => finish(text.trim())}
      placeholder="Title"
      aria-label="Zone title"
      className="zone-title-input nodrag min-w-0 flex-1 outline-none"
    />
  )
}

/**
 * Over the canvas while the zone tool is on: a drag draws a zone, a click makes
 * one of a default size there.
 */
export function DrawZone({ color, onDraw, onCancel }: { color: ZoneColor; onDraw: (rect: Rect) => void; onCancel: () => void }) {
  const flow = useReactFlow()
  const [box, setBox] = useState<{ x: number; y: number; width: number; height: number } | null>(null)
  const start = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel()
    }
    addEventListener("keydown", key)
    return () => removeEventListener("keydown", key)
  }, [onCancel])
  return (
    <div
      className="draw-zone absolute inset-0 z-[4] cursor-crosshair"
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        const r = e.currentTarget.getBoundingClientRect()
        start.current = { x: e.clientX - r.left, y: e.clientY - r.top, cx: e.clientX, cy: e.clientY }
        setBox({ x: start.current.x, y: start.current.y, width: 0, height: 0 })
      }}
      onPointerMove={(e) => {
        const s = start.current
        if (!s) return
        const r = e.currentTarget.getBoundingClientRect()
        const x = e.clientX - r.left
        const y = e.clientY - r.top
        setBox({ x: Math.min(s.x, x), y: Math.min(s.y, y), width: Math.abs(x - s.x), height: Math.abs(y - s.y) })
      }}
      onPointerUp={(e) => {
        const s = start.current
        start.current = null
        setBox(null)
        if (!s) return
        const a = flow.screenToFlowPosition({ x: s.cx, y: s.cy })
        const b = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY })
        const small = Math.abs(e.clientX - s.cx) < 12 && Math.abs(e.clientY - s.cy) < 12
        if (small) {
          // A click: a zone of a default size, its corner there.
          onDraw({ x: a.x, y: a.y, width: 560, height: 360 })
          return
        }
        const x = Math.min(a.x, b.x)
        const y = Math.min(a.y, b.y)
        onDraw({ x, y, width: Math.max(MIN_W, Math.abs(b.x - a.x)), height: Math.max(MIN_H, Math.abs(b.y - a.y)) })
      }}
    >
      {box ? (
        <div
          data-zone={color}
          className="zone-sketch pointer-events-none absolute rounded-[18px]"
          style={{ left: box.x, top: box.y, width: box.width, height: box.height }}
        />
      ) : null}
    </div>
  )
}

/** At the bottom of the canvas: the zone tool, and the color of the next zone. */
export function ZoneBar({
  armed,
  color,
  onArm,
  onColor,
}: {
  armed: boolean
  color: ZoneColor
  onArm: (on: boolean) => void
  onColor: (c: ZoneColor) => void
}) {
  return (
    <div className="flex flex-col items-center gap-2">
      {armed ? (
        <p role="status" className="rise rounded-lg bg-raised px-2.5 py-1 text-caption text-fg-muted shadow-raised">
          Drag on the canvas to draw a zone, or click for one of a default size · <kbd className="font-sans font-medium text-fg">Esc</kbd> to cancel
        </p>
      ) : null}
      <div role="toolbar" aria-label="Zones" className="flex items-center gap-0.5 rounded-[12px] bg-raised p-1 shadow-raised">
        <button
          type="button"
          aria-pressed={armed}
          onClick={() => onArm(!armed)}
          title="Draw a zone to group cards: the cards inside move with it"
          className={`press flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-ui font-medium ${
            armed ? "bg-solid text-on-solid" : "text-fg-muted hover:bg-hover hover:text-fg"
          }`}
        >
          <SquareDashed aria-hidden="true" className="size-4" strokeWidth={1.75} />
          Zone
        </button>
        <span className="mx-1 h-5 w-px bg-line" />
        <div role="radiogroup" aria-label="Color of the next zone" className="flex items-center">
          {ZONE_COLORS.map((c) => (
            <button
              key={c.id}
              type="button"
              role="radio"
              aria-checked={color === c.id}
              aria-label={c.name}
              title={`${c.name} zone`}
              onClick={() => {
                onColor(c.id)
                onArm(true)
              }}
              className="press grid size-8 place-items-center rounded-lg hover:bg-hover"
            >
              <span data-zone={c.id} className={`swatch size-4 ${color === c.id ? "on" : ""}`} />
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
