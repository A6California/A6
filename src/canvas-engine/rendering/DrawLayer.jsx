/**
 * A6 Canvas Engine — DrawLayer
 *
 * Live freehand stroke rendering using perfect-freehand + <canvas>.
 *
 * Why <canvas> instead of SVG for the live stroke?
 *   SVG paths with d="" in JSX get reset to "" by React reconciliation on
 *   every re-render (camera changes, state changes). Canvas is purely
 *   imperative — React never touches its contents, so the live stroke
 *   is never wiped mid-draw.
 *
 * Performance & quality:
 *  - Live updates coalesce to requestAnimationFrame (1 paint per vsync even on
 *    120–240Hz input) and clear only the previous stroke's dirty rect.
 *  - Live outlines draw directly via Canvas 2D quadratic curves (zero SVG
 *    string allocation or Path2D parsing).
 *  - Live highlighter applies CSS `mix-blend-mode: multiply` to match
 *    committed highlighter appearance over text and cards with zero snap.
 *  - Single-point pen taps render as centered circular dots matching stroke size.
 *  - Committed DrawShape caches its SVG path string in a WeakMap keyed by the
 *    immutable points array so viewport culling remounts are O(1).
 */
import { memo, useRef, useEffect, useImperativeHandle, forwardRef, useMemo } from 'react'
import getStroke from 'perfect-freehand'
import { useCanvasStore } from '../core/store'
import {
  buildDotOutline,
  computeOutlineScreenBounds,
  drawStrokeOutlineOnCanvas,
} from '../utils/drawStroke'

// ── perfect-freehand helpers ──────────────────────────────────────────────────

/** Convert perfect-freehand outline points to an SVG path string */
export function getSvgPathFromStroke(points) {
  if (!Array.isArray(points) || points.length < 2) return ''
  const valid = []
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i]
    if (Array.isArray(pt) && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) valid.push(pt)
  }
  const n = valid.length
  if (n < 2) return ''
  const d = new Array(n + 2)
  const [fx, fy] = valid[0]
  d[0] = `M ${fx.toFixed(2)} ${fy.toFixed(2)}`
  for (let i = 0; i < n; i += 1) {
    const [x0, y0] = valid[i]
    const [x1, y1] = valid[(i + 1) % n]
    d[i + 1] = `Q ${x0.toFixed(2)} ${y0.toFixed(2)} ${((x0 + x1) * 0.5).toFixed(2)} ${((y0 + y1) * 0.5).toFixed(2)}`
  }
  d[n + 1] = 'Z'
  return d.join(' ')
}

function sanitizeStrokePoints(points) {
  if (!Array.isArray(points)) return []
  const out = []
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i]
    if (!Number.isFinite(p?.x) || !Number.isFinite(p?.y)) continue
    out.push([p.x, p.y, Number.isFinite(p.pressure) ? p.pressure : 0.5])
  }
  return out
}

/** Options for perfect-freehand pen tool (tuned for crisp small details without blobs). */
const PEN_OPTIONS = {
  size: 4,
  thinning: 0.45,
  smoothing: 0.38,
  streamline: 0.38,
  easing: (t) => t,
  simulatePressure: true,
  last: false,
}

/** Options for perfect-freehand highlighter tool */
const HIGHLIGHT_OPTIONS = {
  size: 20,
  thinning: 0,        // uniform width — markers don't taper
  smoothing: 0.5,
  streamline: 0.3,
  simulatePressure: false,
  last: false,
}

/**
 * @param {{ usesRealPressure?: boolean, simulatePressure?: boolean }} [opts]
 *   When `simulatePressure` is explicitly boolean, it wins (recorded velocity
 *   or stylus pressure). Otherwise `usesRealPressure` disables velocity sim.
 */
export function getStrokeOptions(tool, isLast = false, sizeOverride, opts = {}) {
  const base = tool === 'highlight' ? HIGHLIGHT_OPTIONS : PEN_OPTIONS
  const size = typeof sizeOverride === 'number' && Number.isFinite(sizeOverride) && sizeOverride > 0
    ? sizeOverride
    : base.size
  const simulatePressure = typeof opts.simulatePressure === 'boolean'
    ? opts.simulatePressure
    : (opts.usesRealPressure ? false : base.simulatePressure)
  return { ...base, size, simulatePressure, last: isLast }
}

/** True when stored points carry non-default stylus pressure. */
export function pointsUseRealPressure(points) {
  if (!points?.length) return false
  return points.some((p) => {
    const pr = p.pressure
    return typeof pr === 'number' && pr > 0 && pr < 1 && Math.abs(pr - 0.5) > 0.02
  })
}

/** Compute outline points for either a single-point tap dot or a multi-point stroke. */
export function computeStrokeOutline(safeTuples, options) {
  if (!safeTuples.length) return []
  if (safeTuples.length === 1) {
    const [x, y, pressure] = safeTuples[0]
    return buildDotOutline(x, y, options.size, pressure, options.thinning)
  }
  return getStroke(safeTuples, options)
}

// ── WeakMap cache for committed DrawShape SVG paths ───────────────────────────

const committedPathCache = new WeakMap()

function getCachedCommittedPath(points, tool, size, simulatePressure) {
  if (!Array.isArray(points) || !points.length) return ''
  const cacheKey = `${tool}|${size ?? ''}|${simulatePressure ?? ''}`
  const hit = committedPathCache.get(points)
  if (hit && hit.key === cacheKey) return hit.d

  const safePoints = sanitizeStrokePoints(points)
  if (!safePoints.length) return ''
  const usesRealPressure = simulatePressure === false ? true : pointsUseRealPressure(points)
  const options = getStrokeOptions(tool, true, size, { usesRealPressure, simulatePressure })
  const outlinePoints = computeStrokeOutline(safePoints, options)
  const d = getSvgPathFromStroke(outlinePoints)
  committedPathCache.set(points, { key: cacheKey, d })
  return d
}

// ── Live stroke layer (canvas, fully imperative) ──────────────────────────────

function clearCanvasRegion(ctx, canvas, dirtyRect) {
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  if (dirtyRect) {
    ctx.clearRect(dirtyRect.x, dirtyRect.y, dirtyRect.w, dirtyRect.h)
  } else {
    ctx.clearRect(0, 0, canvas.width, canvas.height)
  }
}

function sameCamera(a, b) {
  return Boolean(a && b && a.x === b.x && a.y === b.y && a.z === b.z)
}

function liveInputTuples(stroke) {
  if (stroke.strokeTuples?.length === stroke.points.length) return stroke.strokeTuples
  return sanitizeStrokePoints(stroke.points)
}

function applyStrokeStyle(ctx, canvas, stroke) {
  const isHighlight = stroke.tool === 'highlight'
  canvas.style.mixBlendMode = isHighlight ? 'multiply' : ''
  ctx.globalAlpha = stroke.opacity ?? (isHighlight ? 0.35 : 0.88)
  ctx.fillStyle = stroke.color ?? (isHighlight ? '#FFD600' : '#1a1a1a')
  return stroke.size ?? (isHighlight ? 20 : 4)
}

function buildLiveOutline(stroke) {
  const safePoints = liveInputTuples(stroke)
  if (!safePoints.length) return []
  const usesRealPressure = stroke.usesRealPressure ?? pointsUseRealPressure(stroke.points)
  const options = getStrokeOptions(stroke.tool, false, stroke.size, {
    usesRealPressure,
    simulatePressure: stroke.simulatePressure,
  })
  return computeStrokeOutline(safePoints, options)
}

/**
 * DrawLayer — renders the live stroke during drawing.
 *
 * Exposes an imperative `update({ tool, points })` method via ref.
 * Coalesces paints to requestAnimationFrame and draws directly onto 2D canvas.
 */
export const DrawLayer = memo(forwardRef(function DrawLayer(_props, ref) {
  const canvasRef = useRef(null)
  const ctxRef = useRef(null)
  const dirtyRectRef = useRef(null)
  const lastCameraRef = useRef(null)
  const pendingStrokeRef = useRef(null)
  const rafIdRef = useRef(null)

  const paintStroke = (stroke) => {
    const canvas = canvasRef.current
    const ctx = canvas ? (ctxRef.current || canvas.getContext('2d')) : null
    if (!ctx) return
    ctxRef.current = ctx

    const camera = useCanvasStore.getState().camera
    const dpr = window.devicePixelRatio || 1
    if (!sameCamera(lastCameraRef.current, camera)) dirtyRectRef.current = null
    clearCanvasRegion(ctx, canvas, dirtyRectRef.current)
    dirtyRectRef.current = null

    if (!stroke?.points?.length) {
      canvas.style.mixBlendMode = ''
      lastCameraRef.current = null
      return
    }

    const outlinePoints = buildLiveOutline(stroke)
    if (outlinePoints.length < 2) return

    // Match ShapeLayer: page → CSS pixels, then scale by dpr so strokes align on retina
    const scale = dpr * camera.z
    ctx.setTransform(scale, 0, 0, scale, dpr * camera.x * camera.z, dpr * camera.y * camera.z)
    const strokeSize = applyStrokeStyle(ctx, canvas, stroke)
    drawStrokeOutlineOnCanvas(ctx, outlinePoints)

    const padPx = Math.ceil((strokeSize + 8) * scale)
    dirtyRectRef.current = computeOutlineScreenBounds(
      outlinePoints,
      camera,
      dpr,
      canvas.width,
      canvas.height,
      padPx,
    )
    lastCameraRef.current = { x: camera.x, y: camera.y, z: camera.z }
  }

  // Resize canvas to match viewport (physical pixels for sharp strokes on retina)
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const resize = () => {
      const w = canvas.offsetWidth || window.innerWidth
      const h = canvas.offsetHeight || window.innerHeight
      const dpr = window.devicePixelRatio || 1
      canvas.width = Math.max(1, Math.round(w * dpr))
      canvas.height = Math.max(1, Math.round(h * dpr))
      ctxRef.current = canvas.getContext('2d')
      dirtyRectRef.current = null
      lastCameraRef.current = null
    }
    resize()
    const obs = new ResizeObserver(resize)
    obs.observe(canvas)
    return () => {
      obs.disconnect()
      if (rafIdRef.current != null) {
        cancelAnimationFrame(rafIdRef.current)
        rafIdRef.current = null
      }
      pendingStrokeRef.current = null
    }
  }, [])

  useImperativeHandle(ref, () => ({
    update(stroke) {
      if (!stroke?.points?.length) {
        if (rafIdRef.current != null) {
          cancelAnimationFrame(rafIdRef.current)
          rafIdRef.current = null
        }
        pendingStrokeRef.current = null
        paintStroke(null)
        return
      }
      pendingStrokeRef.current = stroke
      if (typeof requestAnimationFrame !== 'function') {
        const s = pendingStrokeRef.current
        pendingStrokeRef.current = null
        paintStroke(s)
        return
      }
      if (rafIdRef.current != null) return
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null
        const s = pendingStrokeRef.current
        pendingStrokeRef.current = null
        paintStroke(s)
      })
    },

    clear() {
      if (rafIdRef.current != null) {
        cancelAnimationFrame(rafIdRef.current)
        rafIdRef.current = null
      }
      pendingStrokeRef.current = null
      paintStroke(null)
    },
  }), [])

  return (
    <canvas
      ref={canvasRef}
      className="nce-draw-layer-canvas"
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        zIndex: 100,
      }}
    />
  )
}))

// ── Committed draw shape ───────────────────────────────────────────────────────

/**
 * Renders a committed freehand stroke stored in the shapes store.
 * Uses perfect-freehand with `last: true` for the final smooth taper.
 */
export const DrawShape = memo(function DrawShape({ shape }) {
  const { props } = shape
  const points = props?.points ?? []
  const tool = props?.tool ?? 'draw'
  const color = props?.color ?? '#1a1a1a'
  const size = props?.size
  const opacity = props?.opacity
  const simulatePressure = props?.simulatePressure

  const pathD = useMemo(
    () => getCachedCommittedPath(points, tool, size, simulatePressure),
    [points, tool, size, simulatePressure],
  )

  if (!pathD) return null

  const isHighlight = tool === 'highlight'
  const svgW = Number.isFinite(shape.w) ? Math.max(shape.w, 1) : 1
  const svgH = Number.isFinite(shape.h) ? Math.max(shape.h, 1) : 1

  return (
    <svg
      width={svgW}
      height={svgH}
      viewBox={`0 0 ${svgW} ${svgH}`}
      // Ink lands exactly where it was drawn (docs/ARCHITECTURE.md → Canvas ink).
      // Pinned to the box's top-left and out of layout flow: an inline <svg>
      // sat on the text baseline, so a flat stroke jumped down on commit.
      style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible', pointerEvents: 'none' }}
    >
      <path
        d={pathD}
        fill={color}
        opacity={opacity ?? (isHighlight ? 0.35 : 0.88)}
        stroke="none"
      />
    </svg>
  )
})
