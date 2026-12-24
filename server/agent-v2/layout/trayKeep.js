/**
 * "Keep this": turn a provisional staging tray into its committed finish, in
 * place. Pure: reads raw board shapes, returns batch operations. Used by the
 * canvas program op `keepTray` (Em and outside agents) and by the canvas
 * context menu, so both produce the same board.
 *
 * The person's items are adopted (moved and resized), never recreated, so
 * their edits survive. Only the tray chrome (kicker, rules, labels, hint) is
 * replaced.
 */

import { isPersonsCopy, isPersonsEdit, isPersonsWork } from '../../../src/canvas-engine/core/ownership.js'
import { idsThatGo, lockedRedraw, withFreeIds } from '../canvas-program/clearForRedraw.js'
import { keepInSight, withoutTwins } from '../canvas-program/lockedInRedraw.js'
import { plainTextFromContent } from './contentFit.js'
import { besideHeld, heldInTray, liftOps } from './trayLocked.js'
import { TRAY_FINISH, TRAY_SOURCE, normalizeTrayKind, planStagingTray } from './trayLayout.js'

const SLOT_PATTERN = /^s(\d+)-item-(\d+)$/
/** Group for things the person dropped into the tray themselves. */
export const ADDED_GROUP = 'Added later'
const LABEL_SLOT_PATTERN = /^s(\d+)-label$/

function shapeList(shapes) {
  if (!shapes) return []
  return Array.isArray(shapes) ? shapes : Object.values(shapes)
}

/** True for a frame that a staging tray (either finish) created. */
export function isTrayFrame(shape) {
  return Boolean(shape && shape.type === 'frame' && shape.meta?.source === TRAY_SOURCE && shape.meta?.role === 'frame')
}

/** Chrome the kept tray draws again whatever a person did to it: its lines, and the title and labels, whose words it takes over. */
const REDRAWN_ROLES = new Set(['tray-rule', 'tray-title', 'tray-section-label'])

/**
 * The copies a person put in the tray, by id. When the whole tray was copied,
 * every part in it is a copy, so one of each slot came along as the tray's own
 * (the one lowest in the stack) and any other was put in afterwards.
 */
function addedCopies(tray, children) {
  const copies = children.filter(shape => shape.meta?.source === TRAY_SOURCE && isPersonsCopy(shape))
  if (!isPersonsCopy(tray)) return new Set(copies.map(shape => shape.id))
  const ownBySlot = new Map()
  const stacked = copies.filter(shape => shape.meta.role !== 'tray-item').toSorted((a, b) => (a.zIndex || 0) - (b.zIndex || 0))
  for (const shape of stacked) if (!ownBySlot.has(shape.meta.slotId)) ownBySlot.set(shape.meta.slotId, shape.id)
  const own = new Set(ownBySlot.values())
  return new Set(stacked.filter(shape => !own.has(shape.id)).map(shape => shape.id))
}

/** Is this the tray's own drawing, and not something a person added or wrote in it? */
function isTrayChrome(tray, shape, added) {
  if (shape.meta?.source !== TRAY_SOURCE) return false
  if (added.has(shape.id)) return false
  if (isPersonsCopy(tray)) return REDRAWN_ROLES.has(shape.meta.role) || !isPersonsEdit(shape)
  return !isPersonsWork(shape) || REDRAWN_ROLES.has(shape.meta.role)
}

/** The name of an item's group: what the person called it, else what it was staged under. */
function sectionName(shape, index, { renamed, storedLabels, labelBySection }) {
  return renamed.get(index) || shape.meta?.section || storedLabels[index - 1] || labelBySection.get(index) || `Group ${index}`
}

/** What the person renamed the tray and its groups to: `title`, and `labels` by group number. */
function renamedChrome(children, added) {
  const labels = new Map()
  let title = ''
  for (const shape of children.filter(each => isPersonsEdit(each) && !added.has(each.id))) {
    const words = labelFromText(plainTextFromContent(noteText(shape)))
    const label = LABEL_SLOT_PATTERN.exec(shape.meta.slotId || '')
    if (label && words) labels.set(Number(label[1]), words)
    if (shape.meta.role === 'tray-title') title = words
  }
  return { title, labels }
}

/** A tray that has not been kept yet. Trays made before finishes existed count as provisional. */
export function isProvisionalTray(shape) {
  return isTrayFrame(shape) && shape.meta?.tray?.finish !== TRAY_FINISH.committed
}

/** "TRUST IN SYNC · 4" (older trays) → "Trust in sync". */
function labelFromText(text) {
  const bare = String(text || '').replace(/\s*·\s*\d+\s*$/, '').trim()
  if (!bare) return ''
  if (bare !== bare.toUpperCase()) return bare
  const lower = bare.toLowerCase()
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

function noteText(shape) {
  const props = shape.props || {}
  return props.content ?? props.text ?? shape.text ?? ''
}

/**
 * Read a tray from the board: its title, frame rect, and items in reading
 * order with the group each belongs to.
 *
 * @returns {{ frame: object, title: string, items: Array, chromeIds: string[] } | { error: string }}
 */
export function readTray(shapes, frameId) {
  const all = shapeList(shapes)
  const frame = all.find(shape => shape.id === frameId)
  if (!frame) return { error: `No shape "${frameId}" on the board.` }
  if (!isTrayFrame(frame)) return { error: `"${frameId}" is not a staging tray frame.` }

  const children = all.filter(shape => shape.parentId === frameId)
  const storedLabels = Array.isArray(frame.meta?.tray?.sectionLabels) ? frame.meta.tray.sectionLabels : []
  const copies = addedCopies(frame, children)
  const labelBySection = new Map()
  for (const shape of children.filter(each => !copies.has(each.id))) {
    const match = LABEL_SLOT_PATTERN.exec(shape.meta?.slotId || '')
    if (match) labelBySection.set(Number(match[1]), labelFromText(noteText(shape)))
  }

  const renamed = renamedChrome(children, copies)
  const items = []
  const chromeIds = []
  let added = 0
  for (const shape of children) {
    const slot = SLOT_PATTERN.exec(shape.meta?.slotId || '')
    if (shape.meta?.role !== 'tray-item' || !slot) {
      // Anything the person dropped in, copied or rewrote is theirs: keep it,
      // in its own group after the tray's groups.
      if (isTrayChrome(frame, shape, copies)) {
        chromeIds.push(shape.id)
      } else {
        added += 1
        items.push({
          adoptId: shape.id,
          adoptType: shape.type,
          kind: normalizeTrayKind(shape.type === 'note' && shape.props?.variant === 'card' ? 'card' : shape.type, shape.props || {}),
          section: ADDED_GROUP,
          text: shape.type === 'note' ? noteText(shape) : undefined,
          order: 1e9 + added,
        })
      }
      continue
    }
    const sectionIndex = Number(slot[1])
    const section = sectionName(shape, sectionIndex, { renamed: renamed.labels, storedLabels, labelBySection })
    const kind = shape.meta?.kind
      || normalizeTrayKind(shape.type === 'note' && shape.props?.variant === 'card' ? 'card' : shape.type, shape.props || {})
    items.push({
      adoptId: shape.id,
      adoptType: shape.type,
      kind,
      section,
      text: shape.type === 'note' ? noteText(shape) : undefined,
      order: sectionIndex * 1000 + Number(slot[2]),
    })
  }
  items.sort((a, b) => a.order - b.order)

  const title = String(renamed.title || frame.meta?.tray?.title || frame.props?.label || 'Kept').trim()
  return { frame, title, items: items.map(({ order, ...item }) => item), chromeIds }
}

/**
 * Plan "Keep this" for one tray: delete the old chrome, then rebuild the same
 * groups as the committed finish at the frame's position, with the same frame
 * id, adopting every item.
 *
 * @returns {{ ok: true, operations: Array, frameId: string, plan: object, leftAlone: string[] } | { ok: false, error: string }}
 */
export function planKeepTray({ shapes, frameId, title }) {
  const tray = readTray(shapes, frameId)
  if (tray.error) return { ok: false, error: tray.error }
  if (!tray.items.length) return { ok: false, error: 'This tray has no items left to keep.' }
  if (tray.frame.meta?.tray?.finish === TRAY_FINISH.committed) {
    return { ok: false, error: 'This tray is already kept.' }
  }
  const onBoard = Array.isArray(shapes) ? Object.fromEntries(shapes.map(shape => [shape.id, shape])) : shapes
  const locked = lockedRedraw(onBoard, [frameId])
  if (locked) return { ok: false, error: locked }
  const idPrefix = frameId.endsWith('-frame') ? frameId.slice(0, -'-frame'.length) : frameId
  const plan = planStagingTray({
    items: tray.items,
    title: title || tray.title,
    origin: { x: tray.frame.x, y: tray.frame.y },
    idPrefix,
    finish: TRAY_FINISH.committed,
  })
  const operations = []
  const going = idsThatGo(tray.chromeIds, onBoard)
  if (going.length) {
    operations.push({
      id: `op-keep-chrome-${frameId}`,
      actionType: 'manipulate',
      params: { operation: 'delete', targets: tray.chromeIds, params: { reason: 'keep-staging-tray' } },
    })
  }
  const held = heldInTray(onBoard, frameId, tray.items.map(item => item.adoptId))
  const drawn = besideHeld(plan.ops.map(op => ({ id: op.opId, actionType: op.actionType, params: op.params })), held, onBoard)
  // The kept tray is drawn in the old frame, whatever its id: a copied tray's does not end in "-frame".
  const taken = new Map([[plan.frameId, frameId]])
  const around = withoutTwins(drawn, { held, shapes: onBoard, going, pages: [tray.frame], taken })
  operations.push(...withFreeIds(around.operations, onBoard, going, taken).operations)
  // The items are moved, not recreated, so they keep their old stacking order
  // while the group panels are new and land on top. Lift the items back up:
  // none of them lies on what a lock keeps in place (besideHeld).
  const moved = tray.items.map(item => item.adoptId).filter(id => !held.some(shape => shape.id === id))
  operations.push(...liftOps(`op-keep-front-${frameId}`, moved))
  const leftAlone = tray.items.map(item => item.adoptId).filter(id => !moved.includes(id))
  return { ok: true, operations: keepInSight(operations, { held, shapes: onBoard }), frameId, plan, leftAlone }
}
