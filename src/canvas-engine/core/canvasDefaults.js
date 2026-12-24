/**
 * Settings → Canvas → the canvas. Reads the person's starting style from the
 * runtime (GET /api/canvas/defaults) and follows saves from Settings, so new
 * shapes, arrows, stickies, text and pen strokes start the way they chose.
 */
import {
  CANVAS_DEFAULTS_CHANGED_EVENT,
  effectiveCanvasDefault,
  normalizeCanvasDefaults,
  toolStylesFromCanvasDefaults,
} from '../../lib/canvas-defaults.js'

/** What a new day's board starts with, read as a board opens. A6's own default when it cannot be read. */
export async function fetchDailyStart() {
  let saved = null
  try {
    const res = await fetch('/api/canvas/defaults')
    if (res.ok) saved = (await res.json())?.defaults
  } catch { /* A6's default */ }
  return effectiveCanvasDefault(normalizeCanvasDefaults(saved), 'board', 'dailyStart')
}

/** Returns a stop function. A failed read keeps A6's own defaults. */
export function startCanvasDefaults(store, { fetchImpl = globalThis.fetch } = {}) {
  let stopped = false
  const apply = (defaults, options) => {
    if (!stopped) store.getState().applyCanvasDefaults(toolStylesFromCanvasDefaults(defaults), options)
  }
  if (typeof fetchImpl === 'function') {
    fetchImpl('/api/canvas/defaults')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (data?.defaults) apply(data.defaults, { keepChanged: true }) })
      .catch(() => {})
  }
  const onChange = (event) => apply(event.detail || {})
  if (typeof window !== 'undefined') window.addEventListener(CANVAS_DEFAULTS_CHANGED_EVENT, onChange)
  return () => {
    stopped = true
    if (typeof window !== 'undefined') window.removeEventListener(CANVAS_DEFAULTS_CHANGED_EVENT, onChange)
  }
}
