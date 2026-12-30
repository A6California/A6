/**
 * Pure helpers for placing a background result on the open board.
 *
 * The window is the only writer of an open board. New items (a research
 * report is one new document) apply directly; anything that would change
 * items already on the board waits for the inline Apply, as Em's own bulk
 * edits do.
 */

import {
  DEFAULT_GAP,
  findFreeRect,
  normalizeRect,
  pushOffOverlap,
  rectCenter,
  rectsIntersect,
  unionRects,
} from '../../server/agent-v2/tools/placement/geometry.js'
import { findLandingSpot } from '../../server/agent-v2/tools/placement/findLandingSpot.js'
import { displayInboxTitle } from '../lib/home-board.js'

export function splitJobOps(ops = []) {
  const additions = []
  const changes = []
  const counts = { create: 0, update: 0, move: 0, delete: 0 }
  for (const op of ops || []) {
    if (!op?.opId) continue
    if (op.actionType === 'create') {
      additions.push(op)
      counts.create += 1
      continue
    }
    changes.push(op)
    const operation = op.params?.operation
    const targets = Array.isArray(op.params?.targets) ? op.params.targets.length : 1
    const kind = operation === 'delete' ? 'delete' : operation === 'move' ? 'move' : 'update'
    counts[kind] += Math.max(1, targets)
  }
  const total = counts.update + counts.move + counts.delete
  return { additions, changes, counts, total }
}

/** Shapes that are new or different after the result applied, for the board mark. */
export function diffBoardIndex(before = {}, after = {}) {
  const was = before.shapes || {}
  const now = after.shapes || {}
  const shapes = {}
  for (const [id, record] of Object.entries(now)) {
    const old = was[id]
    if (!old || old.contentHash !== record.contentHash || old.x !== record.x || old.y !== record.y) shapes[id] = record
  }
  const removedIds = Object.keys(was).filter((id) => !now[id])
  return { shapes, removedIds, createdIds: Object.keys(now).filter((id) => !was[id]) }
}

/** The report's own headline, quoted; the search subject only if there is no title. */
function subject(arrival) {
  const title = String(arrival?.title || '').trim()
  const text = title || String(arrival?.topic || 'your topic').trim()
  const cut = text.length > 60 ? `${text.slice(0, 59)}…` : text
  return title ? `“${cut}”` : cut
}

/** A schedule the person set (a recipe run): "Your “Morning Briefing” …". */
function isCheckIn(event) {
  return event?.jobType === 'check-in'
}

function eventBoardLabel(event) {
  if (event?.surfaceId === 'home' || (!event?.surfaceId && event?.href === '/home')) {
    return displayInboxTitle(event?.boardTitle)
  }
  return String(event?.boardTitle || '').trim()
}

/**
 * A one-off check-in the person set with Em: their words, the time, the board.
 * "Check-in · 3:00 PM" / "call the print shop — on Friday list". A late one
 * (A6 was closed at the time) says so.
 */
export function checkInNotificationText(event) {
  const info = event?.checkIn || {}
  const words = String(info.words || event?.title || '').trim()
  const board = eventBoardLabel(event)
  const due = String(info.dueText || '').trim()
  const lines = [board ? `${words} — on ${board}` : words]
  if (info.late) lines.push(String(info.late))
  return {
    title: due ? `Check-in · ${due}` : 'Check-in',
    body: lines.filter(Boolean).join('\n'),
  }
}

/**
 * The in-app notice for a check-in, when the person is looking at A6 (the Mac
 * host does not notify while the window is in front). Null for anything else.
 */
export function inAppCheckInNotice(event, { desktop = false, focused = true, onBoard = false } = {}) {
  if (event?.type !== 'job_ready' || !isCheckIn(event)) return null
  // In the Mac app the host notifies when the window is not in front.
  if (desktop && !focused) return null
  const text = checkInNotificationText(event)
  const route = event.href || '/home'
  return { ...text, route: onBoard ? null : route }
}

function isScheduled(arrival) {
  return arrival?.jobType === 'recipe'
}

function placedAction(arrival) {
  if (arrival.shapeIds === undefined) return 'show'
  return Array.isArray(arrival.shapeIds) && arrival.shapeIds.length > 0 ? 'show' : null
}

function scheduledLine(arrival, here) {
  // A preview Em ran on request is not the schedule itself.
  const name = `${arrival.preview ? '' : 'scheduled '}${subject(arrival)}`
  if (arrival.state === 'failed') return { text: `Your ${name} couldn't finish.`, action: here ? null : 'open' }
  if (arrival.state === 'placed') return { text: `Your ${name} is on the board.`, action: placedAction(arrival) }
  if (!here) return { text: `Your ${name} is ready on ${eventBoardLabel(arrival) || 'another board'}.`, action: 'open' }
  return { text: `Your ${name} is ready.`, action: null }
}

function isCapture(arrival) {
  return arrival?.jobType === 'capture'
}

/** What a capture job brought: pages from a reMarkable tablet, or web page captures. */
function captureNoun(arrival) {
  return arrival?.title === 'reMarkable' ? 'reMarkable pages' : 'page captures'
}

function captureLine(arrival, here) {
  const noun = captureNoun(arrival)
  const Noun = noun.startsWith('page') ? 'Page captures' : noun
  if (arrival.state === 'failed') return { text: `The ${noun} couldn't land.`, action: here ? null : 'open' }
  if (arrival.state === 'placed') return { text: `The ${noun} are on the board.`, action: placedAction(arrival) }
  if (!here) return { text: `${Noun} are ready on ${eventBoardLabel(arrival) || 'another board'}.`, action: 'open' }
  return { text: `${Noun} are ready.`, action: null }
}

/** The one quiet line in the Em panel for a result. */
export function arrivalLine(arrival, currentSurface) {
  if (!arrival) return null
  const here = arrival.surfaceId === currentSurface
  if (isScheduled(arrival)) return scheduledLine(arrival, here)
  if (isCapture(arrival)) return captureLine(arrival, here)
  if (arrival.state === 'failed') {
    return { text: `Research on ${subject(arrival)} couldn't finish.`, action: here ? null : 'open' }
  }
  if (arrival.state === 'placed') {
    return { text: `Your research on ${subject(arrival)} is on the board.`, action: placedAction(arrival) }
  }
  if (!here) {
    return { text: `Your research on ${subject(arrival)} is ready on ${eventBoardLabel(arrival) || 'another board'}.`, action: 'open' }
  }
  return { text: `Your research on ${subject(arrival)} is ready.`, action: null }
}

/** A result that is waiting to be placed can still be discarded. */
export function canDiscardArrival(arrival) {
  return arrival?.state === 'ready'
}

/** True when a background job is queued behind another active job on the same board. */
export function isQueuedJobProgress(progress) {
  return Boolean(progress && (progress.queued === true || (progress.phase === 'queued' && /next/i.test(progress.label || ''))))
}

/** "Researching · 45%" or "Up next" for the checklist step a job is running/queued on. */
export function jobStepTag(progress) {
  if (!progress) return 'Researching'
  if (progress.status === 'failed') return 'Could not finish'
  if (progress.status === 'done') return 'Ready'
  if (isQueuedJobProgress(progress)) return progress.label || 'Up next'
  const percent = Number(progress.percent)
  return Number.isFinite(percent) && percent > 0 ? `Researching · ${Math.round(percent)}%` : 'Researching'
}

const DEFAULT_CREATE_SIZE = {
  document: { w: 794, h: 1123 },
  image: { w: 480, h: 360 },
}

function createOpConfig(op) {
  if (op?.actionType !== 'create' || !op.params) return null
  return op.params.config && typeof op.params.config === 'object' ? op.params.config : op.params
}

function extractCreateEntry(op, index, occupiedIds) {
  const cfg = createOpConfig(op)
  if (!cfg || (cfg.parentId && occupiedIds.has(cfg.parentId))) return null
  const x = Number(cfg.x)
  const y = Number(cfg.y)
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  const type = op.params?.type || cfg.type || 'note'
  const fallback = DEFAULT_CREATE_SIZE[type] || { w: 240, h: 160 }
  const w = Number(cfg.w ?? cfg.width) || fallback.w
  const h = Number(cfg.h ?? cfg.height) || fallback.h
  return { index, type, id: cfg.id || null, rect: { x, y, w, h } }
}

function stepSideClear(start, side, occupied, gap) {
  let cand = { ...start }
  for (let i = 0; i < 32; i += 1) {
    const hit = occupied.find((other) => rectsIntersect(cand, other, gap))
    if (!hit) return cand
    if (side === 'right') cand = { ...cand, x: Math.round(hit.x + hit.w + gap) }
    else if (side === 'left') cand = { ...cand, x: Math.round(hit.x - cand.w - gap) }
    else if (side === 'below') cand = { ...cand, y: Math.round(hit.y + hit.h + gap) }
    else cand = { ...cand, y: Math.round(hit.y - cand.h - gap) }
  }
  return null
}

function edgeCandidatesAround(bounds, size, anchorPt, occupied, gap) {
  if (!bounds) return []
  const cx = Math.round(anchorPt.x - size.w / 2)
  const cy = Math.round(anchorPt.y - size.h / 2)
  const starts = [
    { side: 'right', x: Math.round(bounds.x + bounds.w + gap), y: cy },
    { side: 'below', x: cx, y: Math.round(bounds.y + bounds.h + gap) },
    { side: 'left', x: Math.round(bounds.x - size.w - gap), y: cy },
    { side: 'above', x: cx, y: Math.round(bounds.y - size.h - gap) },
  ]
  return starts
    .map(({ side, x, y }) => stepSideClear({ x, y, w: size.w, h: size.h }, side, occupied, gap))
    .filter(Boolean)
}

function searchRegionForLiveSpot(plannedBounds, viewport, allBounds, size, gap) {
  const core = unionRects([plannedBounds, viewport, allBounds].filter(Boolean)) || plannedBounds
  const padX = Math.max(1600, size.w * 2 + gap * 6)
  const padY = Math.max(1200, size.h * 2 + gap * 6)
  return {
    x: Math.round(core.x - padX),
    y: Math.round(core.y - padY),
    w: Math.round(core.w + padX * 2),
    h: Math.round(core.h + padY * 2),
  }
}

function findLiveClearSpot(plannedBounds, { occupied, viewport, gap }) {
  const anchorPt = rectCenter(plannedBounds)
  const size = { w: plannedBounds.w, h: plannedBounds.h }
  const isFree = (cand) => cand && !occupied.some((other) => rectsIntersect(cand, other, gap))
  const blockers = occupied.filter((other) => rectsIntersect(plannedBounds, other, gap))
  const allBounds = unionRects(occupied)
  const candidates = [
    ...edgeCandidatesAround(unionRects(blockers), size, anchorPt, occupied, gap),
    ...edgeCandidatesAround(allBounds, size, anchorPt, occupied, gap),
  ]
  const anchorLanding = findLandingSpot({ size, occupied, anchor: plannedBounds, viewport, gap })
  candidates.push({ x: anchorLanding.x, y: anchorLanding.y, w: size.w, h: size.h })
  if (viewport) {
    const viewLanding = findLandingSpot({ size, occupied, anchor: null, viewport, gap })
    candidates.push({ x: viewLanding.x, y: viewLanding.y, w: size.w, h: size.h })
  }
  const region = searchRegionForLiveSpot(plannedBounds, viewport, allBounds, size, gap)
  candidates.push(findFreeRect(region, size, occupied, gap, anchorPt))

  const clear = candidates.filter(isFree)
  if (!clear.length) return pushOffOverlap(plannedBounds, occupied, { gap }).rect
  return clear.reduce((best, cand) => {
    const c = rectCenter(cand)
    const b = rectCenter(best)
    return Math.hypot(c.x - anchorPt.x, c.y - anchorPt.y) < Math.hypot(b.x - anchorPt.x, b.y - anchorPt.y) ? cand : best
  })
}

function shiftCreateOp(op, dx, dy) {
  if (op.params?.config && typeof op.params.config === 'object') {
    const cfg = op.params.config
    return {
      ...op,
      params: {
        ...op.params,
        config: { ...cfg, x: Math.round(Number(cfg.x) + dx), y: Math.round(Number(cfg.y) + dy) },
      },
    }
  }
  return {
    ...op,
    params: { ...op.params, x: Math.round(Number(op.params.x) + dx), y: Math.round(Number(op.params.y) + dy) },
  }
}

function filterLiveOccupied(occupied, entries) {
  const ownIds = new Set(entries.map((entry) => entry.id).filter(Boolean))
  return occupied
    .filter((item) => item && !ownIds.has(item.id))
    .map((item) => normalizeRect(item))
    .filter(Boolean)
}

function hasLiveOverlap(entries, liveOccupied) {
  return entries.some((entry) => liveOccupied.some((other) => rectsIntersect(entry.rect, other, 0)))
}

function resolveDeliveryGap(entries, gap) {
  if (Number.isFinite(gap)) return gap
  if (entries.length === 1) return DEFAULT_GAP[entries[0].type] ?? 48
  return 48
}

/**
 * Re-check planned create ops against the live board right before delivery
 * (A6-647). If the user added shapes in the planned spot while the job ran,
 * shift the job's new shapes together into the nearest open clear space
 * without covering or moving anything already on the board.
 */
export function recheckJobOpsPlacement(ops = [], { occupied = [], viewport = null, gap = null } = {}) {
  if (!Array.isArray(ops) || !ops.length || !Array.isArray(occupied) || !occupied.length) return ops
  const occupiedIds = new Set(occupied.map((item) => item?.id).filter(Boolean))
  const entries = ops.map((op, index) => extractCreateEntry(op, index, occupiedIds)).filter(Boolean)
  if (!entries.length) return ops

  const liveOccupied = filterLiveOccupied(occupied, entries)
  if (!liveOccupied.length || !hasLiveOverlap(entries, liveOccupied)) return ops

  const plannedBounds = unionRects(entries.map((entry) => entry.rect))
  const pad = resolveDeliveryGap(entries, gap)
  const chosen = findLiveClearSpot(plannedBounds, { occupied: liveOccupied, viewport: normalizeRect(viewport), gap: pad })
  const dx = Math.round(chosen.x - plannedBounds.x)
  const dy = Math.round(chosen.y - plannedBounds.y)
  if (dx === 0 && dy === 0) return ops

  const shiftedIndices = new Set(entries.map((entry) => entry.index))
  return ops.map((op, index) => (shiftedIndices.has(index) ? shiftCreateOp(op, dx, dy) : op))
}

const MAX_ARRIVALS = 3

/** Keep one line per job; preserve unplaced ready/failed arrivals over older placed ones. */
export function upsertArrival(arrivals, next) {
  const rest = (arrivals || []).filter((item) => item.jobId !== next.jobId)
  const out = [...rest, next]
  while (out.length > MAX_ARRIVALS) {
    const dropAt = out.findIndex((item) => item?.state !== 'ready' && item?.state !== 'failed')
    out.splice(dropAt >= 0 ? dropAt : 0, 1)
  }
  return out
}

/**
 * Title and body for a "your research is ready" (or "your scheduled update
 * is ready") system notification.
 * Shared wording for the Mac host and the browser.
 */
export function readyNotificationText(event) {
  if (isCheckIn(event)) return checkInNotificationText(event)
  const title = String(event?.title || event?.topic || 'Your research').trim()
  const board = eventBoardLabel(event)
  return {
    title: isScheduled(event) ? 'Scheduled update ready' : 'Research ready',
    body: board ? `“${title}” is ready on ${board}.` : `“${title}” is ready.`,
  }
}

/**
 * A browser notification only when the person already allowed them, the
 * window is not the Mac app (it notifies from the host), and they are not
 * already looking at that board.
 */
export function browserNotificationFor(event, { desktop, permission, hidden, onBoard }) {
  if (event?.type !== 'job_ready' || desktop || permission !== 'granted') return null
  if (onBoard && !hidden) return null
  const route = event.href || '/home'
  return { ...readyNotificationText(event), route, tag: `a6-job-${event.jobId}` }
}
