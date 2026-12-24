/**
 * Locked items in a tray that is drawn again (staged again, or kept). A locked
 * item takes a cell of the new tray like any other, but it is not moved there:
 * it stays where it is, and new or moved items go beside it. The same goes for a
 * frame or group with a locked item in it (lockHolders), and all it holds.
 */
import { isLocked } from '../../../src/canvas-engine/core/boardLocks.js'
import { getContainerDescendants } from '../../../src/canvas-engine/core/groups.js'
import { drawnWithProps } from '../../../src/canvas-engine/core/ownership.js'
import { heldIn, isBackdrop, overlap } from '../canvas-program/lockedInRedraw.js'
import { plainTextFromContent } from './contentFit.js'
import { COMMITTED_TOKENS, TRAY_KIND_SPECS, TRAY_TOKENS, normalizeTrayKind } from './trayLayout.js'

const SLOT = /^s(\d+)-item-(\d+)$/
const plain = (value) => plainTextFromContent(value || '').trim()
const isItem = (shape) => shape.meta?.role === 'tray-item' && SLOT.test(shape.meta.slotId || '')
const slotOrder = (shape) => {
  const [, section, item] = SLOT.exec(shape.meta.slotId)
  return Number(section) * 1000 + Number(item)
}

const kindOf = (shape) => shape.meta.kind || normalizeTrayKind(shape.type, shape.props || {})

/** What an item of a kind says, as the props its shape has on the board (itemShapeConfig in trayLayout.js). */
function propsSaid(kind, item) {
  if (kind === 'image') return { src: item.src || '' }
  if (kind === 'shape') return { label: item.label || item.text || '' }
  if (kind === 'document') return { title: String(item.title || '').trim(), content: item.content || item.text || '' }
  return { content: plain(item.text || item.content || item.title) }
}

/** Does the held item say this? A tray cuts long copy short, with a … at the end. */
function saysProp(shape, key, value) {
  const [now, said] = [plain(shape.props?.[key]), plain(value)]
  return now === said || (now.length > 1 && now.endsWith('…') && said.startsWith(now.slice(0, -1).trim()))
}

/** Is a new item staged in the group the held one is in? One that names none goes in the group of its kind, or in the only one. */
function inItsSection(item, kind, { meta }, groupBy) {
  if (!meta.section) return true
  const named = groupBy === 'none' ? '' : String(item.section || '').trim()
  return named ? named === meta.section : [TRAY_KIND_SPECS[kind].label, 'Items'].includes(meta.section)
}

/** Is this new item the held one: of its kind, in its group, and with the words it says, or said when A6 drew it? */
function isTwin(item, shape, groupBy) {
  const kind = kindOf(shape)
  if (item.adoptId || normalizeTrayKind(item.kind || item.type, item) !== kind || !inItsSection(item, kind, shape, groupBy)) return false
  const said = propsSaid(kind, item)
  if (!Object.values(said).some(Boolean)) return false
  return Object.entries(said).every(([key, value]) => saysProp(shape, key, value)) || drawnWithProps(shape, said)
}

/**
 * The items to stage, with the held ones of the old tray in their slots. A new
 * item that is one of them is not staged. A held item without a slot, one the
 * person put in the tray, is staged when it is asked for, like any other.
 */
export function withHeldItems(items, held, { groupBy } = {}) {
  const asked = new Set(items.map((item) => item.adoptId).filter(Boolean))
  const parents = new Map(held.map((shape) => [shape.id, shape.parentId]))
  /** Is it in a frame or group that is asked for? That one has the cell. */
  const isIn = (parentId) => asked.has(parentId) || (parents.has(parentId) && isIn(parents.get(parentId)))
  const slotted = held.filter((shape) => isItem(shape) && !isIn(shape.parentId))
  const out = items.filter((item) => !slotted.some((shape) => shape.id === item.adoptId))
  for (const shape of slotted.toSorted((a, b) => slotOrder(a) - slotOrder(b))) {
    const kind = kindOf(shape)
    const twin = out.findIndex((item) => isTwin(item, shape, groupBy))
    const section = twin >= 0 ? out[twin].section : out.find((item) => item.section === shape.meta.section)?.section
    const entry = { adoptId: shape.id, adoptType: shape.type, kind, section }
    if (twin >= 0) out.splice(twin, 1, entry)
    else out.splice(Math.min(out.length, (slotOrder(shape) % 1000) - 1), 0, entry)
  }
  return out
}

/** The step that puts moved items on top of the new parts. */
export const liftOps = (id, targets) => (targets.length ? [{ id, actionType: 'manipulate', params: { operation: 'bringToFront', targets } }] : [])

/** Of these ids, the frames and groups that hold a locked item and are not held themselves. */
export function lockHolders(ids, held, shapes = {}) {
  const heldIds = new Set(held.map((shape) => shape.id))
  return ids.filter((id) => shapes[id] && !heldIds.has(id) && getContainerDescendants(shapes, id).some(isLocked))
}

/** The held parts, with these frames and groups and all in them: they stay in place as one. */
export function withHolders(held, holders, shapes) {
  const all = holders.flatMap((id) => [shapes[id], ...getContainerDescendants(shapes, id)])
  return [...new Map([...held, ...all].map((shape) => [shape.id, shape])).values()]
}

/** The locked items these ids stand for: each itself, or the ones in it. */
export const lockedOf = (ids, shapes) => [...new Set(ids.flatMap((id) => {
  const inside = isLocked(shapes[id]) ? [] : getContainerDescendants(shapes, id).filter(isLocked).map((shape) => shape.id)
  return inside.length ? inside : [id]
}))]

/** The parts of the tray on the board that stay in place, for a lock on them or on something in one of its `itemIds`. */
export function heldInTray(shapes, frameId, itemIds) {
  const held = heldIn(insideOf(shapes, frameId), shapes)
  return withHolders(held, lockHolders(itemIds, held, shapes), shapes)
}

function insideOf(shapes, frameId) {
  const ids = [frameId]
  for (let i = 0; i < ids.length; i += 1) for (const shape of Object.values(shapes)) if (shape.parentId === ids[i] && !ids.includes(shape.id)) ids.push(shape.id)
  return ids.slice(1)
}

/**
 * The tray's steps without the ones that move a held item, and with every item
 * that would lie over or under a held part moved: to a cell a held item was
 * planned in and is not, else to a new row below the tray's other parts.
 */
export function besideHeld(operations, held, shapes) {
  if (!held.length) return operations
  const heldIds = new Set(held.map((shape) => shape.id))
  const isHeldMove = (op) => op.actionType === 'update' && heldIds.has(op.params.id)
  const kept = operations.filter((op) => !isHeldMove(op))
  const inTheWay = held.filter((shape) => !isBackdrop(shape, shapes))
  const items = kept.filter((op) => op.params?.config?.meta?.role === 'tray-item')
  const clear = (rect) => !inTheWay.some((shape) => overlap(shape, rect))
  const settled = items.filter((op) => clear(op.params.config)).map((op) => op.params.config)
  const cells = operations.filter(isHeldMove).map((op) => op.params.config)
  const free = (rect) => clear(rect) && !settled.some((each) => overlap(each, rect))
  const moved = new Map()
  for (const op of items.filter((each) => !clear(each.params.config))) {
    const { config } = op.params
    const cell = cells.map(({ x, y }) => ({ ...config, x, y })).find(free) || newRowSpot(kept, config, free, [...inTheWay, ...settled])
    settled.push(cell)
    moved.set(op, { ...op, params: { ...op.params, config: cell } })
  }
  return grownToHold(kept.map((op) => moved.get(op) || op))
}

const bottomOf = (boxes) => Math.max(...boxes.map((box) => box.y + box.h))

/** The first free spot in a row below all the tray has: from the left, one row down when the row is full. */
function newRowSpot(operations, config, free, others) {
  const { gutter, padding } = COMMITTED_TOKENS
  const [frame, ...parts] = operations.map((op) => op.params.config).filter((each) => Number.isFinite(each?.h))
  // A held item may reach out of the frame, which would cut a new one off there.
  const left = Math.max(frame.x + TRAY_TOKENS.padding, Math.min(...parts.filter((each) => each.meta?.role === 'tray-item').map((each) => each.x), ...others.map((each) => each.x)))
  const right = Math.max(frame.x + frame.w - padding, left + config.w)
  // Items in the new rows are in `others`, so the search starts over the first row and skips what is taken.
  for (let y = bottomOf(parts) + gutter; ; y += config.h + gutter) {
    for (let x = left; x + config.w <= right; x += config.w + gutter) if (free({ ...config, x, y })) return { ...config, x, y }
    if (y > bottomOf([...parts, ...others]) + gutter) return { ...config, x: left, y }
  }
}

/** The tray's frame, as tall and wide as its items now need. */
function grownToHold(operations) {
  const { padding } = COMMITTED_TOKENS
  const [frame, ...parts] = operations
  const items = parts.map((op) => op.params?.config).filter((config) => config?.meta?.role === 'tray-item')
  const { x, y, w, h } = frame.params.config
  const needs = {
    w: Math.max(w, ...items.map((item) => item.x + item.w + (item.x + item.w > x + w ? padding : 0) - x)),
    h: Math.max(h, ...items.map((item) => item.y + item.h + (item.y + item.h > y + h ? padding : 0) - y)),
  }
  return [{ ...frame, params: { ...frame.params, config: { ...frame.params.config, ...needs } } }, ...parts]
}
