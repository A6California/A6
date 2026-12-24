/**
 * Comment pins on the open board: the list, the composer, which pin's thread
 * is open in the Em panel, and the "show resolved" toggle.
 *
 * Pins are vault files (GET /api/comments, POST /api/comments/pin), one write
 * per pin, never the canvas file. The Em panel reads `activePinId` to show
 * that pin's thread and picks up `pendingSend` to run the first turn.
 */

import { create } from 'zustand'
import {
  anchorPin,
  newPinId,
  normalizePin,
  pinHasUnread,
  settlePins,
  shapeLabel,
  upsertPin,
} from '../../../shared/commentPins.js'
import { KIND_WORDS } from '../../../shared/boardGlance.js'

async function fetchPins(board) {
  try {
    const res = await fetch(`/api/comments?${new URLSearchParams({ board })}`)
    if (!res.ok) return null
    const data = await res.json()
    return Array.isArray(data.pins) ? data.pins : null
  } catch {
    return null
  }
}

async function persistPin(board, pin) {
  try {
    await fetch('/api/comments/pin', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ board, pin }),
    })
  } catch { /* stays in memory; the next write of this pin carries it */ }
}

function nowIso() {
  return new Date().toISOString()
}

/** A pin's label for the thread header: the shape's text, else its kind, else "this spot". */
export function pinDisplayLabel(pin, shapes = {}) {
  const shape = pin?.shapeId ? shapes[pin.shapeId] : null
  if (shape) return shapeLabel(shape) || KIND_WORDS[shape.type] || 'shape'
  return pin?.label || 'this spot'
}

export const useCommentPins = create((set, get) => ({
  board: null,
  pins: [],
  loaded: false,
  activePinId: null,
  /** Where the active pin's thread is open: `'card'` on the board, `'sidebar'` in the Em panel, or null. */
  activeSurface: null,
  showResolved: false,
  /** { x, y, shapeId, dx, dy, pageId, label } while the user writes a new comment. */
  composer: null,
  /** { pinId, text } — the first message of a new pin, for the on-board card to send. */
  pendingSend: null,

  async load(board) {
    if (!board) return
    if (get().board !== board) {
      set({ board, pins: [], loaded: false, activePinId: null, activeSurface: null, composer: null, pendingSend: null })
    }
    const pins = await fetchPins(board)
    if (get().board !== board || !pins) return
    set((s) => ({ pins: pins.reduce((list, pin) => upsertPin(list, pin), s.pins), loaded: true }))
  },

  /** Alt-click: open the composer at a board point, anchored to `shape` when there is one. */
  startComment({ x, y, shape = null, pageId = null }) {
    const anchor = anchorPin({ x, y }, shape)
    const label = shape ? (shapeLabel(shape) || KIND_WORDS[shape.type] || 'shape') : ''
    set({ composer: { ...anchor, pageId, label }, activePinId: null, activeSurface: null })
  },

  cancelComment() {
    set({ composer: null })
  },

  /** Enter in the composer: the pin exists from here on, and its on-board card opens. */
  submitComment(text) {
    const { composer, board, pins } = get()
    const body = String(text || '').trim()
    if (!composer || !body || !board) {
      set({ composer: null })
      return null
    }
    let id = newPinId()
    while (pins.some((p) => p.id === id)) id = newPinId()
    const at = nowIso()
    const pin = normalizePin({ id, ...composer, text: body, createdAt: at, updatedAt: at, readAt: at })
    set((s) => ({
      pins: upsertPin(s.pins, pin),
      composer: null,
      activePinId: pin.id,
      activeSurface: 'card',
      pendingSend: { pinId: pin.id, text: body },
    }))
    persistPin(board, pin)
    return pin
  },

  /** Take the first message of a new pin exactly once. */
  takePendingSend(pinId) {
    const pending = get().pendingSend
    if (!pending || pending.pinId !== pinId) return null
    set({ pendingSend: null })
    return pending
  },

  updatePin(id, patch) {
    const { board, pins } = get()
    const current = pins.find((p) => p.id === id)
    if (!current || !board) return null
    const pin = normalizePin({ ...current, ...patch, updatedAt: nowIso() })
    set((s) => ({ pins: upsertPin(s.pins, pin) }))
    persistPin(board, pin)
    return pin
  },

  /** Open a pin's on-board reply card (keeping the Em sidebar on the board chat). */
  openPin(id) {
    const pin = get().pins.find((p) => p.id === id)
    if (!pin) return
    set({ activePinId: id, activeSurface: 'card', composer: null })
    if (pinHasUnread(pin)) get().updatePin(id, { readAt: nowIso() })
  },

  /** Promote a pin's thread into the Em sidebar for long conversations. */
  openInSidebar(id) {
    const pin = get().pins.find((p) => p.id === id)
    if (!pin) return
    set({ activePinId: id, activeSurface: 'sidebar', composer: null })
    if (pinHasUnread(pin)) get().updatePin(id, { readAt: nowIso() })
  },

  closeThread() {
    set({ activePinId: null, activeSurface: null })
  },

  resolvePin(id, resolved = true) {
    const nextResolved = resolved === true
    const pin = get().updatePin(id, { resolved: nextResolved })
    if (nextResolved && get().activePinId === id) {
      set({ activePinId: null, activeSurface: null })
    }
    return pin
  },

  /** Move a pin to a new board point / shape anchor. */
  movePin(id, anchorPatch) {
    return get().updatePin(id, anchorPatch)
  },

  /** Em answered in this pin's thread; `read` when the user is looking at it. */
  noteReply(id, { read = false } = {}) {
    const at = nowIso()
    return get().updatePin(id, { repliedAt: at, ...(read ? { readAt: at } : {}) })
  },

  setShowResolved(value) {
    set({ showResolved: Boolean(value) })
  },

  /** Save where shape-anchored pins are now, so a deleted shape leaves its pin in place. */
  settle(shapes) {
    for (const pin of settlePins(get().pins, shapes)) get().updatePin(pin.id, { x: pin.x, y: pin.y })
  },
}))

/**
 * Escape key priority for comment UI (called from CanvasRoot's capture keydown):
 * - Focus inside the draft composer → composer's own key handler cancels it.
 * - An open comment card or sidebar pin thread → closes it without changing tool
 *   or closing the Em sidebar.
 * Returns true when Escape was handled for comments.
 */
export function handleCommentEscape(event, { editingId = null } = {}) {
  if (document.activeElement?.closest?.('.nce-comment-composer')) return true
  const { activePinId, activeSurface } = useCommentPins.getState()
  if (!activePinId) return false
  if (event?.target?.closest?.('.em-reaction-tray, .em-down-note')) return false
  if (activeSurface === 'sidebar' && editingId) return false
  event?.preventDefault?.()
  event?.stopImmediatePropagation?.()
  useCommentPins.getState().closeThread()
  return true
}

if (typeof window !== 'undefined') window.__commentPins = () => useCommentPins.getState()
