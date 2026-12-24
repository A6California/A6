/**
 * Geometry and post-compile placement passes for change_board:
 * grid origins, frame sizing/filling, overlap spacing, and free-space landing.
 */

import { intersectionArea, occupiedRects, pushOffOverlap, rectsIntersect, unionRects } from '../placement/geometry.js'
import { findLandingSpot } from '../placement/findLandingSpot.js'
import { frameLayoutAfterBatch, placeIntoFlowFrame } from '../changeBoardLayout.js'
import { staysPut } from './lockedItems.js'
import { FRAME_PAD, FRAME_TOP, HOST_TYPES, LINKED_GAP, PLACE_GAP, rectOfShape } from './constants.js'

function frameGridColumns({ count, size, frameW, sized, gap }) {
  if (!sized) return Math.min(count, count <= 4 ? count : Math.ceil(Math.sqrt(count)))
  const innerW = Math.max(size.w, frameW - FRAME_PAD * 2)
  return Math.max(1, Math.min(count, Math.floor((innerW + gap) / (size.w + gap))))
}

function frameGridGrowth({ needW, needH, frameW, frameH, sized }) {
  const grow = {}
  if (!sized || needW > frameW) grow.w = Math.max(needW, sized ? frameW : 0)
  if (needH > frameH || !sized) grow.h = Math.max(needH, sized ? frameH : 0)
  return Object.keys(grow).length ? { grow } : {}
}

/**
 * Where items go inside a frame, below what is already there. Returns the
 * corner, columns, and the frame size that holds them ({ w, h } only when it
 * must grow). `sized`: the frame's width was set, so columns fit inside it.
 */
export function insideFrameGrid({ frame, count, size, below = null, sized = true, gap = PLACE_GAP }) {
  const frameX = frame.x ?? 0
  const frameY = frame.y ?? 0
  const frameW = frame.w ?? 0
  const frameH = frame.h ?? 0
  const columns = frameGridColumns({ count, size, frameW, sized, gap })
  const rows = Math.ceil(count / columns)
  const x = Math.round(frameX + FRAME_PAD)
  const y = Math.round(below != null ? below + gap : frameY + FRAME_TOP)
  const needW = Math.round(x - frameX + columns * size.w + (columns - 1) * gap + FRAME_PAD)
  const needH = Math.round(y - frameY + rows * size.h + (rows - 1) * gap + FRAME_PAD)
  return { x, y, columns, ...frameGridGrowth({ needW, needH, frameW, frameH, sized }) }
}

/**
 * Where a group of `count` same-size items goes when the model gave no place:
 * checks free pockets in view and natural sides (right, below, left, above)
 * around what is on screen, zooming out only when crowded.
 */
export function freeGridOrigin({ count, size, occupied = [], viewport = null, preferredSide = null, gap = PLACE_GAP }) {
  const columns = Math.min(count, count <= 4 ? count : Math.ceil(Math.sqrt(count)))
  const rows = Math.ceil(count / columns)
  const block = { w: columns * size.w + (columns - 1) * gap, h: rows * size.h + (rows - 1) * gap }
  const spot = findLandingSpot({ size: block, occupied, viewport, preferredSide, gap })
  return { x: spot.x, y: spot.y, columns, ...(spot.note ? { note: spot.note } : {}) }
}

/**
 * A grid next to `anchor`: tries top-aligned right first (or `preferredSide`
 * when named); returns null if that spot is taken so callers fall back to
 * `freeGridOrigin` (which searches all natural sides and zooms out cleanly).
 */
export function besideGridOrigin({ anchor, count, size, occupied = [], viewport = null, preferredSide = null, gap = PLACE_GAP }) {
  const columns = count <= 3 ? 1 : count <= 12 ? 2 : 3
  const rows = Math.ceil(count / columns)
  const block = {
    w: columns * size.w + (columns - 1) * gap,
    h: rows * size.h + (rows - 1) * gap,
  }
  if (preferredSide) {
    const spot = findLandingSpot({ size: block, occupied, anchor, viewport, preferredSide, gap: gap * 2 })
    return { x: spot.x, y: spot.y, columns, side: spot.side, ...(spot.note ? { note: spot.note } : {}) }
  }
  const rightTop = {
    x: Math.round((anchor.x ?? 0) + (anchor.w ?? anchor.width ?? 0) + gap * 2),
    y: Math.round(anchor.y ?? 0),
    w: block.w,
    h: block.h,
  }
  if (occupied.some((rect) => rect.id !== anchor.id && rectsIntersect(rightTop, rect, gap))) return null
  return { x: rightTop.x, y: rightTop.y, columns, side: 'right' }
}

/**
 * The placing passes run after the change list, so their grid would undo an
 * arrange of the same items with its own columns and gap. Test run
 * 2026-11-22: arrange grid gap 200 on six new boxes came out 40px apart.
 * A layout leaves a locked item (or a copy of one, locked too) where it is, so
 * it keeps the place the list gave it.
 */
const layoutTargets = (s, ids) => ids.filter((id) => !s.arranged.has(id) && !staysPut(s, id))

const rectOfCreate = (item) => ({ x: item.operation.params.config.x, y: item.operation.params.config.y, ...item.size })
const groupSize = (items) => ({ w: Math.max(...items.map((item) => item.size.w)), h: Math.max(...items.map((item) => item.size.h)) })

/**
 * New items the model placed by hand must not sit on each other: a row
 * step smaller than a card's height stacks them. When they do, keep the
 * model's corner and columns and space them properly.
 */
export function spaceHandPlaced(s) {
  const { handPlaced } = s
  const overlap = handPlaced.length > 1 && handPlaced.some((a, i) => handPlaced.some((b, j) => j > i && rectsIntersect(rectOfCreate(a), rectOfCreate(b), 0)))
  if (!overlap) return
  const size = groupSize(handPlaced)
  const xs = [...new Set(handPlaced.map((item) => item.operation.params.config.x))].sort((a, b) => a - b)
  // Columns the model meant: distinct x positions at least half an item apart.
  const columns = Math.max(1, xs.filter((x, i) => i === 0 || x - xs[i - 1] >= size.w / 2).length)
  const origin = { x: Math.min(...xs), y: Math.min(...handPlaced.map((item) => item.operation.params.config.y)) }
  const ordered = [...handPlaced].sort((a, b) => (a.operation.params.config.y - b.operation.params.config.y) || (a.operation.params.config.x - b.operation.params.config.x))
  ordered.forEach((item, i) => {
    item.operation.params.config.x = origin.x + (i % columns) * (size.w + PLACE_GAP)
    item.operation.params.config.y = origin.y + Math.floor(i / columns) * (size.h + PLACE_GAP)
  })
  const spaced = layoutTargets(s, ordered.map((item) => item.operation.params.config.id))
  if (spaced.length > 1) {
    s.emit({
      id: 'space-new',
      actionType: 'manipulate',
      params: { operation: 'layout', targets: spaced, params: { layout: 'grid', columns, gap: PLACE_GAP } },
    }, null, 'spacing the new items')
  }
  s.notes.push(`The ${handPlaced.length} new items overlapped at the positions given, so A6 spaced them in ${columns} column${columns === 1 ? '' : 's'} from the same corner.`)
}

/**
 * Hand-placed new work must not cover what is already there (a note, a
 * page, a person's ink), as classic create_shape made sure: when the group
 * covers an item, it moves off it together, keeping its own arrangement.
 */
export function moveOffWhatIsThere(s) {
  const { handPlaced, shapes } = s
  if (!handPlaced.length) return
  const obstacles = occupiedRects({ shapes }, [...s.deleted]).filter((rect) => !HOST_TYPES.has(shapes[rect.id]?.type))
  const group = unionRects(handPlaced.map(rectOfCreate))
  const covers = group && obstacles.some((other) => {
    const smaller = Math.min(group.w * group.h, other.w * other.h)
    return smaller > 0 && intersectionArea(group, other) / smaller >= 0.5
  })
  if (!covers) return
  const pushed = pushOffOverlap({ x: group.x, y: group.y, w: group.w, h: group.h }, obstacles, { gap: 24 }).rect
  const dx = Math.round(pushed.x - group.x)
  const dy = Math.round(pushed.y - group.y)
  for (const item of handPlaced) {
    item.operation.params.config.x += dx
    item.operation.params.config.y += dy
  }
  const one = handPlaced.length === 1
  s.notes.push(`The position given for the new item${one ? '' : 's'} covered something already on the board, so A6 moved ${one ? 'it' : 'them'} beside it (${dx >= 0 ? '+' : ''}${dx}, ${dy >= 0 ? '+' : ''}${dy}).`)
}

/**
 * A frame made in this call that gets items is sized for them first, so
 * free space is found for its real size.
 */
export function sizeNewFrames(s) {
  for (const [frameId, items] of s.intoFrame) {
    const made = s.createdFrames.get(frameId)
    if (!made || (made.into && frameLayoutAfterBatch(s, frameId))) continue
    const config = made.operation.params.config
    const grid = insideFrameGrid({ frame: { x: 0, y: 0, w: config.w ?? made.size.w, h: config.h ?? made.size.h }, count: items.length, size: groupSize(items), sized: made.sized })
    if (!grid.grow) continue
    if (grid.grow.w !== undefined) config.w = grid.grow.w
    if (grid.grow.h !== undefined) config.h = grid.grow.h
    made.size = { w: config.w ?? made.size.w, h: config.h ?? made.size.h }
  }
}

/** The gap new items are placed with: roomier when this call also draws arrows between them. */
function unplacedGap(s) {
  const ids = new Set(s.unplaced.map((item) => item.operation.params.config.id))
  return s.created.some((made) => made.type === 'arrow' && ids.has(made.from) && ids.has(made.to)) ? LINKED_GAP : PLACE_GAP
}

/**
 * New items with no place go together, in free space; the board then lays
 * them out from their real sizes (a note grows to fit its text). Returns the
 * space they take.
 */
export function placeUnplaced(s, viewport) {
  const { unplaced, shapes } = s
  const placedRects = []
  if (!unplaced.length) return placedRects
  const size = groupSize(unplaced)
  const gap = unplacedGap(s)
  const taken = [...occupiedRects({ shapes }, [...s.deleted]), ...(s.composedRects || [])]
  // "beside"/"anchor" (+ optional "side"): puts items relative to that item when clear, else freeGridOrigin searches natural free space.
  const anchor = shapes[unplaced.find((item) => item.beside)?.beside]
  const preferredSide = unplaced.find((item) => item.side)?.side || null
  const besideOrigin = anchor ? besideGridOrigin({ anchor, count: unplaced.length, size, occupied: taken, viewport, preferredSide, gap }) : null
  const origin = besideOrigin || freeGridOrigin({ count: unplaced.length, size, occupied: taken, viewport, preferredSide, gap })
  if (origin.note) s.notes.push(origin.note)
  unplaced.forEach((item, i) => {
    item.operation.params.config.x = origin.x + (i % origin.columns) * (size.w + gap)
    item.operation.params.config.y = origin.y + Math.floor(i / origin.columns) * (size.h + gap)
    placedRects.push({ x: item.operation.params.config.x, y: item.operation.params.config.y, ...size })
  })
  const laidOut = layoutTargets(s, unplaced.map((item) => item.operation.params.config.id))
  if (laidOut.length > 1) {
    s.emit({
      id: 'place-new',
      actionType: 'manipulate',
      params: { operation: 'layout', targets: laidOut, params: { layout: 'grid', columns: origin.columns, gap } },
    }, null, 'placing the new items')
  }
  return placedRects
}

/** A new frame that gets new items finds free space of its own, clear of what was just placed. */
export function placeHosts(s, hosts, placedRects, viewport) {
  for (const host of hosts) {
    const taken = [...occupiedRects({ shapes: s.shapes }, [...s.deleted]), ...(s.composedRects || []), ...placedRects]
    const origin = freeGridOrigin({ count: 1, size: host.size, occupied: taken, viewport })
    host.operation.params.config.x = origin.x
    host.operation.params.config.y = origin.y
    placedRects.push({ x: origin.x, y: origin.y, ...host.size })
  }
}

function frameRectOf(s, frameId, made) {
  if (!made) return rectOfShape(s.shapes[frameId])
  const config = made.operation.params.config
  return { x: config.x ?? 0, y: config.y ?? 0, w: config.w ?? made.size.w, h: config.h ?? made.size.h }
}

/** The bottom of what a frame already holds, leaving out what is moving or deleted. Null when it holds nothing. */
function bottomOfKids(s, frameId, items) {
  const moving = new Set(items.map((item) => item.id))
  const kids = Object.values(s.shapes).filter((shape) => shape?.parentId === frameId && !moving.has(shape.id) && !s.deleted.has(shape.id) && shape.type !== 'arrow')
  return kids.length ? Math.max(...kids.map((shape) => (shape.y ?? 0) + (shape.h ?? 0))) : null
}

/**
 * Items going into a frame: a grid inside it, below what is already there,
 * the frame grown to hold them; the board then lays them out from real sizes.
 */
export function fillFrames(s) {
  for (const [frameId, items] of s.intoFrame) {
    const made = s.createdFrames.get(frameId)
    const flow = frameLayoutAfterBatch(s, frameId)
    const frameRect = frameRectOf(s, frameId, made)
    if (flow) {
      // A layout frame owns its geometry; seed provisional coords along its flow axis
      // so flowLayout preserves Em's exact order (and optional insertion index).
      placeIntoFlowFrame(s, frameId, flow, items, frameRect)
      continue
    }
    const size = groupSize(items)
    const grid = insideFrameGrid({ frame: frameRect, count: items.length, size, below: bottomOfKids(s, frameId, items), sized: true })
    items.forEach((item, i) => {
      const config = item.operation.params.config
      config.x = grid.x + (i % grid.columns) * (size.w + PLACE_GAP)
      config.y = grid.y + Math.floor(i / grid.columns) * (size.h + PLACE_GAP)
    })
    if (grid.grow && !made) {
      s.emit({ id: `grow-${frameId}`, actionType: 'update', params: { id: frameId, config: { ...grid.grow } } }, null, `growing frame "${frameId}" to hold its items`)
    }
    const filled = layoutTargets(s, items.map((item) => item.id))
    if (filled.length > 1) {
      s.emit({
        id: `fill-${frameId}`,
        actionType: 'manipulate',
        params: { operation: 'layout', targets: filled, params: { layout: 'grid', columns: grid.columns, gap: PLACE_GAP } },
      }, null, `placing items in frame "${frameId}"`)
    }
  }
}
