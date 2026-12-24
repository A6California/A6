/**
 * Parts a lock keeps on a page or tray that is drawn again: they stay as they
 * are, and in sight.
 *
 * - A held part stands in for the new part of the same slot, which is not
 *   drawn (standIns).
 * - A new part that would cover a held one goes below it in the stack, and one
 *   that lies on a held panel goes above it (stackPlaces).
 * - A frame that holds a held part is not deleted. It is drawn again over
 *   itself, under its own id, so the part never leaves it (framesThatStay).
 *   Where that would move the part or cut it off, the frame is deleted like any
 *   other, and the board sets the part free where it lies.
 *
 * Nothing here writes to a held part, or asks the board to. "Held" is what clearForRedraw.js leaves
 * on the board: a locked part, and all that a locked frame or group holds.
 */
import { getAncestorIds, isGroup } from '../../../src/canvas-engine/core/groups.js'
import { isPersonsCopy, isPersonsWork } from '../../../src/canvas-engine/core/ownership.js'
import { idsThatGo } from './clearForRedraw.js'

const words = (value) => String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
const wordsOf = ({ content, text, label } = {}) => words(content ?? text ?? label)
const isCreate = (op) => op.actionType === 'create'
const isDelete = (op) => op.params?.operation === 'delete'
const byId = (operations) => new Map(operations.filter(isCreate).map((op) => [op.params.config.id, op]))

/** Of the ids to clear, the parts that stay. */
export function heldIn(ids, shapes = {}) {
  const going = new Set(idsThatGo(ids, shapes))
  return ids.filter((id) => shapes[id] && !going.has(id)).map((id) => shapes[id])
}

/** Do two boxes share any room? */
export const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

const contains = (outer, inner) => inner.x >= outer.x - 1 && inner.y >= outer.y - 1
  && inner.x + inner.w <= outer.x + outer.w + 1 && inner.y + inner.h <= outer.y + outer.h + 1

const area = (box) => box.w * box.h

/** The area two boxes share. */
function common(a, b) {
  if (!overlap(a, b)) return 0
  return (Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * (Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
}

/** How much of the smaller box the two share, 0 to 1. */
const shared = (a, b) => common(a, b) / Math.max(1, Math.min(area(a), area(b)))

/** Is a shape inside this frame, however deep? Also when the frame itself is gone from the board. */
const isInside = (shape, id, shapes) => shape.parentId === id || getAncestorIds(shapes, shape.id).some((above) => above === id || shapes[above]?.parentId === id)

// ── Which new part a held one stands in for ───────────────────────────────────

const sameMark = (mark) => ({ meta }, held) => Boolean(meta?.[mark]) && meta[mark] === held.meta[mark]
const MARKS = ['key', 'name', 'slotId'].map(sameMark)

/** Is this part on an old page that is itself a person's copy? Then the copies on it are its own parts. */
const onCopiedPage = (shape, pages, shapes) => pages.some((page) => isPersonsCopy(page) && isInside(shape, page.id, shapes))

/** A held part A6 drew for a slot. A tray's items are not slots: the tray makes room for those (trayLocked.js). */
const hasSlot = (shape, pageIsCopy) => String(shape.meta?.source || '').startsWith('layout:')
  && shape.meta.role !== 'tray-item' && (pageIsCopy || !isPersonsCopy(shape))

/**
 * Pairs the held parts with the new parts of the same slot.
 *
 * Only within one page: `taken` maps a new page to the old one it is drawn
 * over, and a held part of any other page stands in for nothing.
 *
 * `pages` are the old pages: each says for itself if it is a person's copy.
 *
 * `byMark` goes by the part's key, name or slot. `byPlace` then goes by its
 * words, and last by its place: a part the person rewrote has no words in
 * common with the new one. `taken` also maps a new part to the old part whose id
 * it takes over; `byPlace` adds the frames around a pair to it, so the held part
 * is still in its frame.
 */
export function standIns(operations, { held, shapes = {}, pages = [], taken = new Map() }) {
  const ops = byId(operations)
  const pairs = new Map()
  const unpaired = new Set(held.filter((shape) => hasSlot(shape, onCopiedPage(shape, pages, shapes))))
  const heldIds = new Set(held.map((shape) => shape.id))
  const leftOut = (id) => Boolean(id) && (pairs.has(id) || leftOut(ops.get(id)?.params.config.parentId))
  const open = () => [...ops.values()].filter(({ params: { config } }) => config.parentId && !taken.has(config.id) && !leftOut(config.id))

  /** The frame a held part is in, looking through groups the person made. */
  const homeOf = ({ parentId }) => (isGroup(shapes[parentId]) ? homeOf(shapes[parentId]) : parentId)

  const pageOf = ({ id, parentId }) => (ops.has(parentId) ? pageOf(ops.get(parentId).params.config) : id)

  /** Is the new part on the page the held one is on, drawn again? */
  const onItsPage = (config, shape) => {
    const page = taken.get(pageOf(config))
    return page !== undefined && isInside(shape, page, shapes)
  }

  /**
   * Can the new part's frame be the one the held part is in, by their own key or
   * name? Names are numbered through the page, so a new card can hold the
   * "Lead 2" that was in the card after it.
   */
  const inLikeFrame = (config, shape) => {
    const [now, was] = [ops.get(config.parentId)?.params.config, shapes[homeOf(shape)]]
    if (!now?.parentId || taken.has(now.id)) return atHome(config, shape)
    return ['key', 'name'].every((mark) => !now.meta?.[mark] || !was?.meta?.[mark] || now.meta[mark] === was.meta[mark])
  }

  /** Is the new part in the frame the held one is in? A new frame that takes no old one's place may be. */
  const atHome = ({ parentId }, shape) => (taken.has(parentId) ? taken.get(parentId) === homeOf(shape) : ![...taken.values()].includes(homeOf(shape)))

  const pair = (config, shape) => {
    pairs.set(config.id, shape.id)
    unpaired.delete(shape)
  }

  /** The frames around a pair, from the inside out: a new one takes over the id of the old one. */
  const keepFrames = (config, shape) => {
    let [now, was] = [ops.get(config.parentId)?.params.config, shapes[homeOf(shape)]]
    while (now && was?.type === 'frame' && !heldIds.has(was.id) && !taken.has(now.id) && ![...taken.values()].includes(was.id)) {
      taken.set(now.id, was.id)
      ;[now, was] = [ops.get(now.parentId)?.params.config, shapes[homeOf(was)]]
    }
  }

  function byMark() {
    for (const same of MARKS) {
      for (const shape of [...unpaired]) {
        const marked = open().map((op) => op.params)
          .filter(({ type, config }) => type === shape.type && same(config, shape) && onItsPage(config, shape) && inLikeFrame(config, shape))
          .map(({ config }) => config)
        const [config] = marked.toSorted((a, b) => shared(b, shape) - shared(a, shape))
        if (config) pair(config, shape)
      }
    }
  }

  /** The new parts of a held part's kind in its frame. */
  const alike = (shape) => open().map((op) => op.params)
    .filter(({ type, config }) => type === shape.type && config.meta?.role === shape.meta.role && onItsPage(config, shape) && atHome(config, shape))
    .map(({ config }) => config)

  const pairWords = (shape) => {
    const said = wordsOf(shape.props)
    const twin = said && alike(shape).find((config) => wordsOf(config) === said)
    if (twin) pair(twin, shape)
  }

  /**
   * An auto-layout frame makes room for the held part itself. So there a new
   * part is only left out when it is sure whose slot it is.
   */
  const pairPlace = (shape, going) => {
    // A new part that says what another part of this frame said is that one drawn again.
    const goingWords = new Set(going.filter((each) => each.type === shape.type && homeOf(each) === homeOf(shape)).map((each) => wordsOf(each.props)).filter(Boolean))
    const twins = alike(shape).filter((config) => !goingWords.has(wordsOf(config)))
    const rivals = [...unpaired].filter((each) => each.type === shape.type && each.meta.role === shape.meta.role && homeOf(each) === homeOf(shape))
    if (shapes[homeOf(shape)]?.props?.layout && twins.length > rivals.length) return
    const [twin] = twins.filter((config) => shared(config, shape) > 0.5).toSorted((a, b) => shared(b, shape) - shared(a, shape))
    if (twin) pair(twin, shape)
  }

  function byPlace(goingIds = []) {
    const going = goingIds.map((id) => shapes[id]).filter(Boolean)
    for (const shape of [...unpaired]) pairWords(shape)
    for (const shape of [...unpaired]) pairPlace(shape, going)
    for (const [id, heldId] of pairs) keepFrames(ops.get(id).params.config, shapes[heldId])
  }

  return {
    byMark,
    byPlace,
    leftOut,
    /** The new parts without the ones a held part stands in for, and what those would hold. */
    drawn: () => operations.filter((op) => !isCreate(op) || !leftOut(op.params.config.id)),
    /** The held part that stands where this new one was planned, by id. */
    idFor: (id) => pairs.get(id),
    /** Each part left out, with the held part in its place. */
    pairs: () => [...pairs].map(([id, heldId]) => ({ config: ops.get(id).params.config, shape: shapes[heldId] })),
  }
}

/** The steps without the parts that held ones stand in for, for a page whose parts are otherwise all drawn anew. */
export function withoutTwins(operations, { held, shapes, going, pages, taken = new Map() }) {
  if (!held.length) return { operations, taken, idFor: () => undefined }
  const stand = standIns(operations, { held, shapes, pages, taken })
  stand.byMark()
  stand.byPlace(going)
  return { operations: stand.drawn(), taken, idFor: stand.idFor }
}

// ── In sight ──────────────────────────────────────────────────────────────────

const isDrawn = (shape) => String(shape.meta?.source || '').startsWith('layout:')

/**
 * A plain filled shape that parts of its page lay on: a panel. What is drawn on
 * it goes above it, as before. A picture is one only where A6 drew on it.
 */
export function isBackdrop(shape, shapes) {
  const isPicture = shape.type === 'image'
  if (!isPicture && (shape.type !== 'primitive' || wordsOf(shape.props))) return false
  return Object.values(shapes).some((each) => each.id !== shape.id && each.parentId === shape.parentId && (!isPicture || isDrawn(each))
    && (each.zIndex ?? 0) > (shape.zIndex ?? 0) && contains(shape, each))
}

const drawsFrame = (op) => isCreate(op) && op.params.type === 'frame'
const seenOf = (held) => held.filter((shape) => !isGroup(shape))

const samePlace = (a, b) => Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1

/** Does a frame drawn over an old one still show a part that lies in it? In an auto-layout frame, that its middle is in it will do. */
function shows(frame, shape) {
  if (!frame.layout) return contains(frame, shape)
  return contains(frame, { x: shape.x + shape.w / 2, y: shape.y + shape.h / 2, w: 0, h: 0 })
}

/**
 * Is a page drawn again where its held parts are? One that is drawn somewhere
 * else leaves them behind: they stand in for nothing on it, so it is drawn whole.
 */
export const pageStays = (config, page, held) => !page || samePlace(config, page) || seenOf(held).every((shape) => shows(config, shape))

/** The box around several. */
function around(boxes) {
  const x = Math.min(...boxes.map((box) => box.x))
  const y = Math.min(...boxes.map((box) => box.y))
  return { x, y, w: Math.max(...boxes.map((box) => box.x + box.w)) - x, h: Math.max(...boxes.map((box) => box.y + box.h)) - y }
}

/**
 * A frame that places nothing itself grows to hold the held parts in it: it
 * would cut off what sticks out. A page does so to the right and down only, and
 * where it was, as it stays at its own corner. A box in it grows around those
 * that are mostly in it, or that it held where it still is.
 */
function grownToHold(config, was, kids, isPage) {
  if (config.layout || !was || (isPage && !samePlace(config, was))) return config
  const fits = isPage ? (shape) => shape.x >= config.x - 1 && shape.y >= config.y - 1 : (shape) => shared(config, shape) >= 0.5 || (samePlace(config, was) && contains(was, shape))
  const boxes = kids.filter(fits)
  if (!boxes.length) return config
  const { x, y, w, h } = around([config, ...boxes])
  return isPage ? { ...config, w: Math.max(config.w, x + w - config.x), h: Math.max(config.h, y + h - config.y) } : { ...config, x, y, w, h }
}

/**
 * May this frame be drawn over the old one with these parts still in it? Not
 * when that cuts one off, or puts it in an auto layout that would move it. Nor
 * when a person rewrote or copied the frame: that one is deleted, so the Apply
 * card counts it.
 */
function mayHold(config, was, kids, isPage) {
  if (was?.type !== 'frame' || (!isPage && isPersonsWork(was))) return false
  // One that the person left sticking out of the frame is no worse off when the frame is where it was.
  if (!config.layout) return kids.every((shape) => contains(config, shape) || (samePlace(config, was) && !contains(was, shape)))
  return Boolean(was.props?.layout) && kids.every((shape) => shows(config, shape))
}

/**
 * The frames drawn, by id: as planned, or grown to hold the held parts in them.
 * A plain frame counts those in the plain frames in it too, as it would cut them
 * off as well. Not those in an auto layout, which places them itself, or in a
 * frame that cannot stay: they are loose on the board then.
 */
function framesDrawn(operations, held, shapes) {
  const configs = new Map(operations.filter(drawsFrame).map((op) => [op.params.config.id, op.params.config]))
  const frames = new Map()
  const isPlain = (id) => configs.has(id) && !configs.get(id).layout
  const isIn = (parentId, id) => parentId === id
    || (isPlain(id) && isPlain(parentId) && isIn(shapes[parentId]?.parentId, id) && frameOf(parentId).mayStay)
  const frameOf = (id) => {
    if (!frames.has(id)) frames.set(id, drawnFrame(id))
    return frames.get(id)
  }
  const drawnFrame = (id) => {
    const [config, was] = [configs.get(id), shapes[id]]
    const kids = held.filter((shape) => isIn(shape.parentId, id))
    const isPage = !configs.has(config.parentId)
    const grown = grownToHold(config, was, kids, isPage)
    return { config: grown, isPage, mayStay: mayHold(grown, was, kids, isPage) }
  }
  return new Map([...configs.keys()].map((id) => [id, frameOf(id)]))
}

/**
 * The frames that are drawn over themselves: every one around a held part, up
 * to the page. When one of them cannot stay, neither can what is in it, as
 * deleting it takes that along.
 */
function framesThatStay(frames, cleared, held, shapes) {
  const heldIds = new Set(held.map((shape) => shape.id))
  const staying = new Set()
  for (const { parentId } of held) {
    if (!parentId || heldIds.has(parentId)) continue
    const around = []
    let id = parentId
    while (frames.get(id)?.mayStay && !around.includes(id)) {
      around.push(id)
      id = shapes[id].parentId
    }
    if (!cleared.has(id) || staying.has(id)) for (const each of around) staying.add(each)
  }
  return staying
}

// ── The stack ─────────────────────────────────────────────────────────────────

const zOf = (shape) => shape.zIndex ?? 0
const hasBox = (box) => [box.x, box.y, box.w, box.h].every(Number.isFinite)

/** Where a new part lies. A link has no box of its own: it runs between its ends. Null when nothing says. */
function boxOf(config, ops, shapes) {
  if (hasBox(config)) return config
  const ends = [config.startBinding, config.endBinding].map((end) => ops.get(end?.shapeId)?.params.config || shapes[end?.shapeId])
  return ends.every((end) => end && hasBox(end)) ? around(ends) : null
}

/** Does the new part lie on this held panel? One that is bigger, or a panel itself, would hide it. */
const liesOn = (box, panel) => overlap(box, panel) && area(box) <= area(panel) && shared(box, panel) >= 0.5

/** The held panels a new part may go above: the ones it lies on, or only reaches over the edge of. */
function panelsUnder({ box, isPanel, config }, { seen, panels, shapes }) {
  if (!box || isPanel) return []
  return seen.filter((shape) => panels.has(shape) && overlap(box, shape) && !isInside(shape, config.id, shapes)
    && (liesOn(box, shape) || common(box, shape) <= area(shape) / 2))
}

/**
 * The held parts a new part goes above (`on`), and those it goes below
 * (`hidden`): all others it would cover, wherever they are in the stack. It
 * goes above a panel only when that is still below every one of those. Else a
 * locked part would be covered, so the new part goes below the panel too.
 */
function aroundHeld(part, stack) {
  const { config, box } = part
  const panels = panelsUnder(part, stack)
  const covered = stack.seen.filter((shape) => !panels.includes(shape) && (isInside(shape, config.id, stack.shapes) || !box || overlap(box, shape)))
  const lowest = Math.min(...covered.map(zOf))
  const on = panels.filter((shape) => zOf(shape) < lowest)
  return { on, hidden: [...covered, ...panels.filter((shape) => !on.includes(shape))] }
}

/** The highest free place at or under `ceiling` and above `floor`. When there is none, one that is in use: of two parts on one place, the one drawn last is on top. */
function freePlace(ceiling, floor, inUse) {
  for (let at = ceiling; at > floor; at -= 1) if (!inUse.has(at)) return at
  return Math.max(ceiling, floor)
}

/** What the places are worked out from: the held parts, those that are panels, and the places in use by what stays. */
function stackAround(operations, held, shapes) {
  const ops = byId(operations)
  const seen = seenOf(held)
  const goes = new Set([...ops.keys(), ...operations.filter(isDelete).flatMap((op) => op.params.targets)])
  for (const { id } of held) goes.delete(id)
  const staying = Object.values(shapes).filter((shape) => !goes.has(shape.id))
  return { ops, seen, shapes, panels: new Set(seen.filter((shape) => isBackdrop(shape, shapes))), inUse: new Set(staying.map(zOf)), bottom: Math.floor(Math.min(...staying.map(zOf))) }
}

/** A part to be drawn, as the stack sees it. */
function partOf(op, { ops, shapes }) {
  const { type, config } = op.params
  const box = boxOf(config, ops, shapes)
  const isPanel = type === 'primitive' && !wordsOf(config)
    && [...ops.values()].some(({ params }) => params.config !== config && params.config.parentId === config.parentId && hasBox(params.config) && contains(config, params.config))
  return { config, box, isPanel, isPage: type === 'frame' && !ops.has(config.parentId) }
}

/** The place a part needs, or null when it covers nothing that must be seen: then the board puts it on top. */
function placeFor(part, below, stack) {
  const { inUse, bottom, shapes } = stack
  const { config, box, isPage } = part
  const { on, hidden } = aroundHeld(part, stack)
  const floor = Math.max(...on.map((shape) => Math.floor(zOf(shape))))
  const covers = (other) => !box || !other || overlap(box, other)
  const later = below.filter((each) => each.config.parentId === config.id || covers(each.box))
  if (!hidden.length && !later.length) return null
  const ceiling = Math.min(...hidden.map((shape) => Math.ceil(zOf(shape)) - 1), ...later.map(({ at }) => at - (isPage ? 1 : 0)))
  // A page keeps its place where it can, so drawing it again and again does not take it ever further down.
  const start = isPage ? Math.min(ceiling, shapes[config.id] ? Math.floor(zOf(shapes[config.id])) : bottom - 1) : ceiling
  return freePlace(start, floor, inUse)
}

/**
 * The place in the stack for each new part that would otherwise cover a held
 * one: below it, and above the held panels it lies on. What is drawn under such
 * a part goes further down with it. All other parts go on top, as always.
 */
function stackPlaces(operations, held, shapes) {
  const stack = stackAround(operations, held, shapes)
  const below = []
  for (const op of operations.filter(isCreate).toReversed()) {
    const part = partOf(op, stack)
    const at = placeFor(part, below, stack)
    if (at === null) continue
    stack.inUse.add(at)
    below.push({ ...part, at })
  }
  return new Map(below.map(({ config, at }) => [config.id, at]))
}

// ── The steps ─────────────────────────────────────────────────────────────────

/** A clearing step without the frames that stay. None when only held parts are left in it. */
function clearing(op, staying, heldIds) {
  const targets = op.params.targets.filter((id) => !staying.has(id))
  return targets.some((id) => !heldIds.has(id)) ? [{ ...op, params: { ...op.params, targets } }] : []
}

/** A frame drawn over itself is still in the frame that it was in, when the redraw does not say. */
const inItsFrame = (config, was) => (config.parentId || !was?.parentId ? config : { ...config, parentId: was.parentId })

/**
 * The steps of a redraw with every held part left in sight (the rules at the
 * top of this file). The first new part names them all to the board, so the
 * answer says which locked ones were left alone, whatever else the redraw does.
 */
export function keepInSight(operations, { held, shapes = {} }) {
  if (!held.length) return operations
  const heldIds = new Set(held.map((shape) => shape.id))
  const frames = framesDrawn(operations, held, shapes)
  const cleared = new Set(operations.filter(isDelete).flatMap((op) => op.params.targets))
  const staying = framesThatStay(frames, cleared, held, shapes)
  const configOf = ({ config }) => (staying.has(config.id) ? inItsFrame(frames.get(config.id).config, shapes[config.id]) : config)
  const steps = operations.flatMap((op) => {
    if (isDelete(op)) return clearing(op, staying, heldIds)
    return isCreate(op) ? [{ ...op, params: { ...op.params, config: configOf(op.params) } }] : [op]
  })
  const places = stackPlaces(steps, held, shapes)
  const first = steps.find(isCreate)
  return steps.map((op) => {
    if (!isCreate(op)) return op
    const at = places.get(op.params.config.id)
    const stack = { ...(at === undefined ? {} : { at }), ...(op === first ? { kept: [...heldIds] } : {}) }
    return Object.keys(stack).length ? { ...op, params: { ...op.params, stack } } : op
  })
}
