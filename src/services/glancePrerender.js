/**
 * Glance in the browser: draw a plan on request, and pre-render the
 * "changes" glance after visual edits so it is ready when Em's turn starts.
 *
 * The baseline is the board index marked when Em's last reply ended (the
 * same mark the runtime reads). After the board changes, and once it has been
 * still for PRERENDER_DEBOUNCE_MS, the client plans the changes glance with
 * the shared planner; when the changes are mostly visual it draws it and
 * keeps it by fingerprint. The runtime's plan for the same board has the same
 * fingerprint, so the request is answered from the cache.
 */

import { autoGlanceRequest, planGlance } from '../../shared/boardGlance.js'
import { buildBoardIndex } from '../../shared/boardIndex.js'
import { buildStoreState } from '../runtime/store-state.js'
import { useCanvasStore } from '../canvas-engine/core/store.js'
import { renderGlance, warmGlance } from '../canvas-engine/export/glanceRenderer.js'
import { isDrawingStroke } from '../canvas-engine/utils/drawStroke.js'

export const PRERENDER_DEBOUNCE_MS = 1200
const CACHE_SIZE = 4

const cache = new Map()
const baselines = new Map()
let watcher = null
let inFlight = false

function remember(fingerprint, image) {
  cache.delete(fingerprint)
  cache.set(fingerprint, image)
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value)
}

function readStoreState() {
  if (typeof window === 'undefined') return null
  return typeof window.__canvasStore === 'function'
    ? window.__canvasStore()
    : useCanvasStore.getState()
}

function liveShapes() {
  return readStoreState()?.shapes || {}
}

/** One animation frame, or 32 ms where there is none (a hidden tab does not run frames). */
function nextPaint() {
  return new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      resolve()
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(finish)
    setTimeout(finish, 32)
  })
}

/** Answer a runtime `board_glance` request: cached when pre-rendered, else drawn now. */
export async function drawGlanceForRuntime(plan) {
  if (!plan?.fingerprint) return { error: 'no plan' }
  const hit = cache.get(plan.fingerprint)
  if (hit) return { ...hit, cached: true }
  // An edit may have changed existing DOM nodes in place (a color, a label): let React paint before the DOM is cloned.
  await nextPaint()
  const image = await renderGlance(plan, { shapes: liveShapes() })
  remember(plan.fingerprint, image)
  return image
}

/** The mark written when Em's reply ended becomes the new baseline. */
export function setGlanceBaseline(surfaceId, index) {
  if (surfaceId && index?.shapes) baselines.set(surfaceId, index)
}

async function loadBaseline(surfaceId) {
  if (baselines.has(surfaceId)) return
  try {
    const res = await fetch(`/api/muse/board-mark?${new URLSearchParams({ surfaceId })}`)
    const data = await res.json()
    if (data?.index?.shapes && !baselines.has(surfaceId)) baselines.set(surfaceId, data.index)
  } catch { /* no baseline: glances are drawn on request */ }
}

/** Pre-render visual changes or first-encounter ink, matching the runtime. */
export async function prerenderChanges(surfaceId, { collect }) {
  const previous = baselines.get(surfaceId)
  const context = collect()
  const current = buildBoardIndex(buildStoreState(context))
  const request = autoGlanceRequest(previous, current)
  if (!request) return null
  const planned = planGlance({ ...request, previous, current, viewport: context.viewport })
  if (!planned.ok || cache.has(planned.plan.fingerprint)) return planned.ok ? planned.plan : null
  const byId = Object.fromEntries((context.shapes || []).map((s) => [s.id, s]))
  remember(planned.plan.fingerprint, await renderGlance(planned.plan, { shapes: byId }))
  return planned.plan
}

function scheduleIdle(fn) {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(() => fn(), { timeout: 2000 })
    return () => {
      if (typeof cancelIdleCallback === 'function') cancelIdleCallback(id)
    }
  }
  const id = setTimeout(fn, 0)
  return () => clearTimeout(id)
}

function isCanvasInteracting() {
  if (isDrawingStroke()) return true
  const state = readStoreState()
  return Boolean(state?.isDragging || state?.editingId)
}

/**
 * Watch the canvas store for one surface. `subscribe(listener)` is the
 * store's subscribe; `collect()` returns the canvas context the turn sends.
 */
export function startGlancePrerender({ surfaceId, subscribe, collect, debounceMs = PRERENDER_DEBOUNCE_MS }) {
  watcher?.stop()
  if (!surfaceId || typeof subscribe !== 'function') return () => {}
  loadBaseline(surfaceId)
  warmGlance()
  let timer = null
  let cancelIdle = null
  let lastShapes = null
  let pending = false
  let stopped = false

  const cancelPending = () => {
    clearTimeout(timer)
    timer = null
    cancelIdle?.()
    cancelIdle = null
  }

  const run = () => {
    cancelIdle = null
    if (stopped) return
    if (inFlight || isCanvasInteracting()) {
      pending = true
      return
    }
    pending = false
    inFlight = true
    prerenderChanges(surfaceId, { collect })
      .catch(() => {})
      .finally(() => {
        inFlight = false
        if (!stopped && pending) {
          pending = false
          scheduleRun()
        }
      })
  }

  const scheduleRun = () => {
    cancelPending()
    timer = setTimeout(() => {
      timer = null
      if (stopped) return
      if (inFlight || isCanvasInteracting()) {
        pending = true
        return
      }
      cancelIdle = scheduleIdle(run)
    }, debounceMs)
  }

  const unsubscribe = subscribe((state) => {
    if (state?.shapes === lastShapes) return
    lastShapes = state?.shapes
    scheduleRun()
  })

  const stop = () => {
    stopped = true
    pending = false
    cancelPending()
    unsubscribe?.()
    if (watcher?.stop === stop) watcher = null
  }
  watcher = { stop }
  return stop
}
