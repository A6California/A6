/**
 * Comment pins — a comment for Em dropped at one spot on the board.
 *
 * Pure and browser-safe: the canvas uses it to place pins and the runtime uses
 * it to name the pin's thread. A pin is anchored either to a shape (shape id
 * plus an offset from the shape's top-left, so it follows the shape when it
 * moves) or to a board point. `x`/`y` always hold the last known board
 * position, so a pin whose shape was deleted stays where it last was.
 *
 * Stored in the vault next to the board, one file per board
 * (`comments/<boardId>.json`), never in the canvas file: pin writes never move
 * the board's `rev` / `contentRev`.
 */

export const PIN_ID_RE = /^[A-Za-z0-9_-]{4,40}$/
export const PIN_TEXT_MAX = 280
export const PIN_LABEL_MAX = 60
const THREAD_PREFIX = 'pin:'
const SURFACE_SEPARATOR = '.pin-'

function num(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function clip(text, max) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`
}

export function isPinId(value) {
  return typeof value === 'string' && PIN_ID_RE.test(value)
}

/** Thread id for a pin, as the Em panel and the runtime name it: `pin:<pinId>`. */
export function pinThreadId(pinId) {
  return isPinId(pinId) ? `${THREAD_PREFIX}${pinId}` : null
}

/** `pin:<pinId>` → `<pinId>`, else null. */
export function pinIdFromThread(threadId) {
  const text = String(threadId || '')
  if (!text.startsWith(THREAD_PREFIX)) return null
  const id = text.slice(THREAD_PREFIX.length)
  return isPinId(id) ? id : null
}

/**
 * Where a pin's conversation is saved: its own surface next to the board's,
 * so `threads/<board>.pin-<pinId>.jsonl`. The board's main chat is untouched.
 */
export function pinThreadSurfaceId(boardId, pinId) {
  const board = String(boardId || 'home').trim() || 'home'
  return isPinId(pinId) ? `${board}${SURFACE_SEPARATOR}${pinId}` : board
}

/** `<board>.pin-<pinId>` → `{ boardId, pinId }`, else null. */
export function parsePinThreadSurfaceId(surfaceId) {
  const text = String(surfaceId || '')
  const at = text.lastIndexOf(SURFACE_SEPARATOR)
  if (at <= 0) return null
  const pinId = text.slice(at + SURFACE_SEPARATOR.length)
  return isPinId(pinId) ? { boardId: text.slice(0, at), pinId } : null
}

/** A short random pin id (no crypto needed; collisions are checked by the caller's list). */
export function newPinId(random = Math.random) {
  let id = ''
  const chars = 'abcdefghijkmnpqrstuvwxyz23456789'
  for (let i = 0; i < 10; i += 1) id += chars[Math.floor(random() * chars.length) % chars.length]
  return id
}

/** Text of a shape for a pin label ("Budget"), plain and short. */
export function shapeLabel(shape) {
  const props = shape?.props || {}
  const raw = props.content || props.text || props.title || props.label || props.name || props.htmlContent || props.alt || ''
  return clip(String(raw).replace(/<[^>]*>/g, ' '), PIN_LABEL_MAX)
}

/**
 * Anchor a new pin at a board point. On a shape: the shape id plus the
 * offset from its top-left. Elsewhere: the point itself.
 */
export function anchorPin(point, shape = null) {
  const x = Math.round(num(point?.x))
  const y = Math.round(num(point?.y))
  if (!shape?.id) return { shapeId: null, dx: 0, dy: 0, x, y }
  return {
    shapeId: String(shape.id),
    dx: Math.round(x - num(shape.x)),
    dy: Math.round(y - num(shape.y)),
    x,
    y,
  }
}

/**
 * Where a pin is now. `live` is true when its shape is on the board (the pin
 * follows it); a pin whose shape is gone uses its last known `x`/`y`.
 * @returns {{ x: number, y: number, anchored: 'shape'|'point', live: boolean }}
 */
export function pinPosition(pin, shapes = {}) {
  const shape = pin?.shapeId ? shapes?.[pin.shapeId] : null
  if (shape) {
    return {
      x: Math.round(num(shape.x) + num(pin.dx)),
      y: Math.round(num(shape.y) + num(pin.dy)),
      anchored: 'shape',
      live: true,
    }
  }
  return { x: Math.round(num(pin?.x)), y: Math.round(num(pin?.y)), anchored: 'point', live: false }
}

/**
 * Pins whose stored `x`/`y` no longer match where their shape put them.
 * Saving these keeps the "last known position" true, so deleting the shape
 * later leaves the pin where the user last saw it. Pure.
 */
export function settlePins(pins = [], shapes = {}) {
  const out = []
  for (const pin of Array.isArray(pins) ? pins : []) {
    const at = pinPosition(pin, shapes)
    if (!at.live) continue
    if (at.x !== Math.round(num(pin.x)) || at.y !== Math.round(num(pin.y))) out.push({ ...pin, x: at.x, y: at.y })
  }
  return out
}

/** Em replied after the user last opened this pin's thread. */
export function pinHasUnread(pin) {
  const replied = Date.parse(pin?.repliedAt || '') || 0
  const read = Date.parse(pin?.readAt || '') || 0
  return replied > 0 && replied > read
}

function isoOrNull(value) {
  if (typeof value !== 'string' || !value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

/** One stored pin: known fields only, bounded. Null when it is not a pin. */
export function normalizePin(raw) {
  if (!raw || typeof raw !== 'object' || !isPinId(raw.id)) return null
  const shapeId = typeof raw.shapeId === 'string' && raw.shapeId ? raw.shapeId.slice(0, 200) : null
  return {
    id: raw.id,
    x: Math.round(num(raw.x)),
    y: Math.round(num(raw.y)),
    shapeId,
    dx: shapeId ? Math.round(num(raw.dx)) : 0,
    dy: shapeId ? Math.round(num(raw.dy)) : 0,
    pageId: typeof raw.pageId === 'string' && raw.pageId ? raw.pageId.slice(0, 120) : null,
    text: clip(raw.text, PIN_TEXT_MAX),
    label: clip(raw.label, PIN_LABEL_MAX),
    resolved: raw.resolved === true,
    createdAt: isoOrNull(raw.createdAt) || new Date(0).toISOString(),
    updatedAt: isoOrNull(raw.updatedAt) || isoOrNull(raw.createdAt) || new Date(0).toISOString(),
    repliedAt: isoOrNull(raw.repliedAt),
    readAt: isoOrNull(raw.readAt),
  }
}

/** Merge one pin into a list: the newer `updatedAt` wins, new pins go last. */
export function upsertPin(list = [], incoming) {
  const pin = normalizePin(incoming)
  if (!pin) return Array.isArray(list) ? list : []
  const pins = Array.isArray(list) ? [...list] : []
  const at = pins.findIndex((p) => p?.id === pin.id)
  if (at < 0) return [...pins, pin]
  if (Date.parse(pins[at].updatedAt || '') > Date.parse(pin.updatedAt)) return pins
  pins[at] = pin
  return pins
}
