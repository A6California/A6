/**
 * Apply style mutations (and mindnode fills) as undoable history entries,
 * coalescing rapid continuous updates (e.g. OKLCH slider scrubbing) on the
 * same (shapeIds, property) burst into a single undo step.
 */
import { history } from '../core/history'
import { useCanvasStore } from '../core/store'

export const STYLE_COALESCE_WINDOW_MS = 450

export function styleCoalesceKey(ids, propName) {
  return `${propName}:${[...ids].sort().join(',')}`
}

function capturePrevProps(curProps, nextProps, explicitPrev) {
  const prevProps = {}
  let changed = false
  for (const key of Object.keys(nextProps)) {
    const prevVal = explicitPrev && (key in explicitPrev) ? explicitPrev[key] : curProps?.[key]
    prevProps[key] = prevVal
    if (prevVal !== nextProps[key]) changed = true
  }
  return { prevProps, changed }
}

function capturePrevShape(cur, shapePatch) {
  const prevShape = {}
  let changed = false
  for (const key of Object.keys(shapePatch)) {
    prevShape[key] = cur[key]
    if (cur[key] !== shapePatch[key]) changed = true
  }
  return { prevShape, changed }
}

function buildOneChangeRecord(cur, change) {
  const nextRec = { id: change.id }
  const prevRec = { id: change.id }
  let changed = false
  if (change.props) {
    const res = capturePrevProps(cur.props, change.props, change.prevProps)
    nextRec.props = { ...change.props }
    prevRec.props = res.prevProps
    if (res.changed) changed = true
  }
  if (change.shape) {
    const res = capturePrevShape(cur, change.shape)
    Object.assign(nextRec, change.shape)
    Object.assign(prevRec, res.prevShape)
    if (res.changed) changed = true
  }
  return { nextRec, prevRec, changed }
}

function collectStyleBatch(changes) {
  const st = useCanvasStore.getState()
  const nextUpdates = []
  const prevUpdates = []
  const toolUpdates = []
  let hasChange = false
  for (const change of changes || []) {
    const cur = st.shapes[change.id]
    if (!cur) continue
    const { nextRec, prevRec, changed } = buildOneChangeRecord(cur, change)
    if (nextRec.props || change.shape) {
      nextUpdates.push(nextRec)
      prevUpdates.push(prevRec)
      if (changed) hasChange = true
    }
    if (change.toolKey) {
      toolUpdates.push({ toolKey: change.toolKey, patch: change.toolPatch ?? change.props })
    }
  }
  return { nextUpdates, prevUpdates, toolUpdates, hasChange }
}

function applyToolUpdates(toolUpdates) {
  const st = useCanvasStore.getState()
  for (const item of toolUpdates) {
    if (item.toolKey && item.patch) st.setToolStyle?.(item.toolKey, item.patch)
  }
}

function mergeMissingPrevEntry(prevById, liveShapes, nextRec) {
  const cur = liveShapes[nextRec.id]
  if (!cur) return
  let prev = prevById.get(nextRec.id)
  if (!prev) {
    prev = { id: nextRec.id }
    prevById.set(nextRec.id, prev)
  }
  if (nextRec.props) {
    prev.props = prev.props ? { ...prev.props } : {}
    for (const key of Object.keys(nextRec.props)) {
      if (!(key in prev.props)) prev.props[key] = cur.props?.[key]
    }
  }
  for (const key of Object.keys(nextRec)) {
    if (key === 'id' || key === 'props') continue
    if (!(key in prev)) prev[key] = cur[key]
  }
}

function canCoalesceTop(top, coalesceKey, now, windowMs) {
  return Boolean(
    coalesceKey
    && top
    && history.pointer === history.stack.length - 1
    && top._styleCoalesceKey === coalesceKey
    && typeof top._updateNext === 'function'
    && (now - top._styleCoalesceAt) <= windowMs
  )
}

function createCoalescingCommand({ label, coalesceKey, now, nextUpdates, prevUpdates, toolUpdates }) {
  let currentNext = nextUpdates
  let currentPrev = prevUpdates
  let currentTools = toolUpdates
  let initialRun = true
  const cmd = {
    label,
    _styleCoalesceKey: coalesceKey || null,
    _styleCoalesceAt: now,
    _updateNext(newNext, newTools, stamp) {
      const st = useCanvasStore.getState()
      const prevById = new Map(currentPrev.map((p) => [p.id, p]))
      for (const n of newNext) mergeMissingPrevEntry(prevById, st.shapes, n)
      currentPrev = [...prevById.values()]
      currentNext = newNext
      currentTools = newTools
      st.updateShapes(currentNext)
      applyToolUpdates(currentTools)
      cmd._styleCoalesceAt = stamp
    },
    apply() {
      useCanvasStore.getState().updateShapes(currentNext)
      applyToolUpdates(currentTools)
      if (initialRun) initialRun = false
      else cmd._styleCoalesceAt = 0
    },
    revert() {
      cmd._styleCoalesceAt = 0
      useCanvasStore.getState().updateShapes(currentPrev)
    },
  }
  return cmd
}

/**
 * Commit shape style updates in one undoable history entry, coalescing rapid
 * updates matching `coalesceKey` within `coalesceWindowMs`.
 *
 * @param {Array<{ id: string, props?: object, prevProps?: object, shape?: object, toolKey?: string|null, toolPatch?: object }>} changes
 * @param {{ label?: string, coalesceKey?: string|null, coalesceWindowMs?: number }} [opts]
 * @returns {boolean} whether a style change was applied
 */
export function commitStyleHistory(changes, {
  label = 'Style shapes',
  coalesceKey = null,
  coalesceWindowMs = STYLE_COALESCE_WINDOW_MS,
} = {}) {
  const { nextUpdates, prevUpdates, toolUpdates, hasChange } = collectStyleBatch(changes)
  if (!nextUpdates.length) return false
  if (!hasChange) {
    applyToolUpdates(toolUpdates)
    return false
  }
  const now = Date.now()
  const top = history.stack[history.pointer]
  if (canCoalesceTop(top, coalesceKey, now, coalesceWindowMs)) {
    top._updateNext(nextUpdates, toolUpdates, now)
    return true
  }
  const cmd = createCoalescingCommand({
    label,
    coalesceKey,
    now,
    nextUpdates,
    prevUpdates,
    toolUpdates,
  })
  history.execute(cmd)
  return true
}

/**
 * Apply mindnode fills in one undoable history entry (coalesced during slider scrubs).
 * @param {Array<{ id: string, prev?: string|null|undefined }>} targets
 * @param {string} hex — fill hex, or '' to clear (default / no fill)
 * @param {{ label?: string, coalesce?: boolean }} [opts]
 * @returns {boolean} whether a history command was executed
 */
export function applyMindnodeFillsWithHistory(targets, hex, { label = 'Color shapes', coalesce = true } = {}) {
  if (!Array.isArray(targets) || targets.length === 0) return false
  const fillVal = hex === '' || hex == null ? undefined : hex
  const changes = targets.map((t) => ({
    id: t.id,
    props: { fill: fillVal },
    prevProps: { fill: t.prev === '' || t.prev == null ? undefined : t.prev },
  }))
  const coalesceKey = coalesce && fillVal !== undefined
    ? styleCoalesceKey(targets.map((t) => t.id), 'mindnode:fill')
    : null
  return commitStyleHistory(changes, { label, coalesceKey })
}
