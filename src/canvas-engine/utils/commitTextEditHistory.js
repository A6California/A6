/**
 * Push a single canvas-history entry for a note/text edit session.
 *
 * TipTap keeps its own undo stack only while the editor is mounted. Blurring
 * destroys that stack, so Cmd+Z after click-out would otherwise miss format
 * toggles (list ↔ heading). Capturing before/after props on blur lets canvas
 * undo restore the pre-edit rich HTML (A6-332).
 *
 * Optional geometry (`w` / `h`) is included so height-only auto-grow on typed
 * notes (A6-375) undoes in the same step as the text change.
 */
import { history } from '../core/history'

/**
 * @param {object} opts
 * @param {{ updateShape: Function, shapes?: Record<string, any>, getState?: Function }} opts.store
 * @param {string} opts.shapeId
 * @param {{ content?: string, htmlContent?: string|null, w?: number, h?: number }} opts.before
 * @param {{ content?: string, htmlContent?: string|null, w?: number, h?: number }} opts.after
 * @param {string} [opts.label]
 * @returns {boolean} true if a history entry was pushed
 */
export function commitTextEditHistory({
  store,
  shapeId,
  before,
  after,
  label = 'Edit text',
}) {
  if (!store || !shapeId || !before || !after) return false

  const beforeContent = before.content ?? ''
  const afterContent = after.content ?? ''
  const beforeHtml = before.htmlContent ?? null
  const afterHtml = after.htmlContent ?? null
  const trackGeom = typeof before.w === 'number' || typeof before.h === 'number'
    || typeof after.w === 'number' || typeof after.h === 'number'
  const beforeW = before.w
  const beforeH = before.h
  const afterW = after.w
  const afterH = after.h

  const contentChanged = beforeContent !== afterContent || beforeHtml !== afterHtml
  const geomChanged = trackGeom && (
    (typeof beforeW === 'number' && typeof afterW === 'number' && beforeW !== afterW)
    || (typeof beforeH === 'number' && typeof afterH === 'number' && beforeH !== afterH)
  )
  if (!contentChanged && !geomChanged) return false

  const applySlice = (slice) => {
    const live = store.getState?.() ?? store
    const shape = live.shapes?.[shapeId]
    if (!shape) return
    const props = { ...shape.props, content: slice.content ?? '' }
    if (slice.htmlContent) props.htmlContent = slice.htmlContent
    else {
      // Clear stale rich HTML when the edit session ended without it.
      props.htmlContent = undefined
    }
    const patch = { props }
    if (typeof slice.w === 'number') patch.w = slice.w
    if (typeof slice.h === 'number') patch.h = slice.h
    live.updateShape(shapeId, patch)
  }

  // Edits were already applied live via updateShape during typing. Push without re-apply.
  history.push({
    label,
    apply() {
      applySlice({
        content: afterContent,
        htmlContent: afterHtml,
        ...(typeof afterW === 'number' ? { w: afterW } : {}),
        ...(typeof afterH === 'number' ? { h: afterH } : {}),
      })
    },
    revert() {
      applySlice({
        content: beforeContent,
        htmlContent: beforeHtml,
        ...(typeof beforeW === 'number' ? { w: beforeW } : {}),
        ...(typeof beforeH === 'number' ? { h: beforeH } : {}),
      })
    },
  })
  return true
}
