/**
 * The Notes pane: open or closed, which side it docks on, focus mode, and what
 * it shows — 'list', 'journal', or a written shape's id.
 *
 * The pane edits canvas shapes in place, so the board's own save is the only
 * save. The journal is a hidden document shape (src/canvas-engine/utils/writtenShapes.js),
 * made the first time a board needs one, by the pane or by Em; older boards bring their notes/<board>.md along.
 */
import { create } from 'zustand'
import { useCanvasStore } from '../canvas-engine/core/store.js'
import {
  HIDDEN_PAGE_ID, WRITTEN_FONTS, findJournal, isJournal, markdownToWrittenHtml, newJournal, propsWithMore, shapeHtml, shapeTitle, writtenKind, writtenProps,
} from '../canvas-engine/utils/writtenShapes.js'
import {
  DEFAULT_GAP, alignedRelativeRect, expandToPlacementView, findFreeRect, rectCenter, rectInside, rectsIntersect, unionRects,
} from '../../server/agent-v2/tools/placement/geometry.js'

const KEY = 'a6:notes-pane'

function readSaved() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}')
    return { open: saved.open === true, side: saved.side === 'left' ? 'left' : 'right' }
  } catch {
    return { open: false, side: 'right' }
  }
}

/** `board` is the canvas whose shapes are loaded, or null while one loads. */
export const useNotesPane = create(() => ({ ...readSaved(), focus: false, target: 'journal', board: null }))

useNotesPane.subscribe(({ open, side }) => {
  try { localStorage.setItem(KEY, JSON.stringify({ open, side })) } catch { /* ignore */ }
})

const pane = useNotesPane.getState
const setPane = useNotesPane.setState
const canvas = () => useCanvasStore.getState()

export function selectedWrittenId() {
  const { selectedIds, shapes } = canvas()
  if (selectedIds.size !== 1) return null
  const [id] = selectedIds
  return writtenKind(shapes[id]) ? id : null
}

const DOC_W = 440
const DOC_H = 600

/**
 * The canvas's own size; the panes beside it are not part of what the camera
 * shows. `opening` takes off the room the Notes pane is about to take.
 */
function canvasSize({ opening = false } = {}) {
  const el = globalThis.document?.querySelector('.nce-root')
  const size = el?.clientWidth ? { w: el.clientWidth, h: el.clientHeight } : { w: window.innerWidth, h: window.innerHeight }
  if (opening && !pane().open && el) {
    const css = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--notes-pane-width')) || 420
    size.w -= Math.min(css, size.w / 2)
  }
  return size
}

function centeredBox(w = DOC_W, h = DOC_H) {
  const { w: vw, h: vh } = canvasSize()
  const center = canvas().getViewportCenter(vw, vh)
  return { x: center.x - w / 2, y: center.y - h / 2, w, h }
}

/**
 * Where a w×h doc lands on the current page, by Em's placement rules: clear of
 * every shape by the document gap, in a free spot of the view or beside what
 * is already there, nearest the middle of the view. Beside the right-most
 * shape is always clear, so there is always an answer.
 */
export function placeOnBoard(w, h, { excludeId = null, size = canvasSize() } = {}) {
  const store = canvas()
  const { w: vw, h: vh } = size
  const view = store.getViewport(vw, vh)
  const region = expandToPlacementView(view)
  const occupied = Object.values(store.shapes)
    .filter((s) => s.id !== excludeId && (s.pageId || store.currentPageId) === store.currentPageId && s.w > 0 && s.h > 0)
  const gap = DEFAULT_GAP.document
  const anchor = rectCenter(view)
  const candidates = [
    findFreeRect(region, { w, h }, occupied, gap, anchor),
    ...occupied.flatMap((s) => ['right', 'below', 'left', 'above'].map((side) => alignedRelativeRect(s, side, 'top', gap, { w, h }))),
  ]
  const cost = (rect) => (rectInside(region, rect) ? 0 : 1e6) + Math.hypot(rectCenter(rect).x - anchor.x, rectCenter(rect).y - anchor.y)
  const [best] = candidates
    .filter((rect) => !occupied.some((s) => rectsIntersect(rect, s, gap)))
    .sort((a, b) => cost(a) - cost(b))
  return { x: Math.round(best.x), y: Math.round(best.y), w, h }
}

const MIN_REVEAL_ZOOM = 0.05

function isRectInView(shape, view) {
  return shape.x >= view.x && shape.y >= view.y && shape.x + shape.w <= view.x + view.w && shape.y + shape.h <= view.y + view.h
}

/** Ease the camera out just enough to show the shape, when it is not already in view. */
export function reveal(id, size = canvasSize()) {
  const store = canvas()
  const shape = store.shapes[id]
  if (!shape) return
  const pad = 80
  const { w: vw, h: vh } = size
  if (!(vw > pad * 2 && vh > pad * 2)) return
  const view = store.getViewport(vw, vh)
  if (isRectInView(shape, view)) return
  const box = unionRects([view, shape])
  if (!(box.w > 0 && box.h > 0)) return
  const fitZ = Math.min(store.camera.z, (vw - pad * 2) / box.w, (vh - pad * 2) / box.h)
  const z = Math.max(MIN_REVEAL_ZOOM, fitZ)
  if (!Number.isFinite(z) || z <= 0) return
  store.animateToViewportRect(vw / 2 / z - (box.x + box.w / 2), vh / 2 / z - (box.y + box.h / 2), z, undefined, vw, vh)
}

/** The pane target for a shape: the journal opens as 'journal', pinned or not. */
const targetFor = (id) => (isJournal(canvas().shapes[id]) ? 'journal' : id)

export const notesPane = {
  open(target = 'journal') { setPane({ open: true, target: targetFor(target) }) },
  close() { setPane({ open: false, focus: false }) },
  /**
   * ⌘J: open on the selected written shape, else the journal. While open, a
   * different selection on the board switches to it in one press; the same
   * shape, no selection, or a press from inside the pane closes.
   */
  toggle() {
    const selected = selectedWrittenId()
    if (!pane().open) return notesPane.open(selected || 'journal')
    const fromPane = globalThis.document?.activeElement?.closest?.('#notes-pane')
    if (selected && !fromPane && selected !== openShapeId(canvas().shapes)) notesPane.open(selected)
    else notesPane.close()
  },
  showList() { setPane({ target: 'list' }) },
  flipSide() { setPane({ side: pane().side === 'left' ? 'right' : 'left' }) },
  toggleFocus() { setPane({ open: true, focus: !pane().focus }) },

  newDoc() {
    const store = canvas()
    const size = canvasSize({ opening: true })
    const id = store.addShape({ type: 'document', ...placeOnBoard(DOC_W, DOC_H, { size }), props: { title: null, content: '', fontFamily: 'sans' } })
    store.setSelection([id])
    notesPane.open(id)
    reveal(id, size)
    return id
  },

  showOnBoard(id) {
    const store = canvas()
    if (!store.shapes[id] || store.shapes[id].pageId === HIDDEN_PAGE_ID) return
    store.setSelection([id])
    const { w, h } = canvasSize()
    store.zoomToShapes([id], w, h)
  },

  /** 'sans' | 'serif' | 'mono', saved on the shape so the board sets it the same way. */
  setFont(id, font) {
    if (!WRITTEN_FONTS.includes(font) || !canvas().shapes[id]) return
    canvas().updateShape(id, { props: { fontFamily: font } })
  },

  setPinned(id, pinned) {
    const store = canvas()
    const shape = store.shapes[id]
    if (!shape) return
    if (pinned) {
      store.updateShape(id, { pageId: store.currentPageId, ...placeOnBoard(shape.w, shape.h, { excludeId: id }) })
      store.bringToFront([id])
      store.setSelection([id])
      reveal(id)
    } else {
      store.setSelection([])
      store.updateShape(id, { pageId: HIDDEN_PAGE_ID })
    }
  },
}

/** The pane action a key press asks for: ⌘J, ⌥⌘J, ⇧⌘J, ⇧⌘N, or Esc out of focus. */
export function notesShortcut(event) {
  if (event.key === 'Escape') return pane().focus ? notesPane.toggleFocus : null
  if (!event.metaKey && !event.ctrlKey) return null
  // ⌥ changes event.key on a Mac, so match the physical key too.
  const is = (letter) => event.key?.toLowerCase() === letter || event.code === `Key${letter.toUpperCase()}`
  const { shiftKey: shift, altKey: alt } = event
  if (is('n')) return shift && !alt && pane().board ? notesPane.newDoc : null
  if (!is('j') || (shift && alt)) return null
  return alt ? notesPane.flipSide : shift ? notesPane.toggleFocus : notesPane.toggle
}

/** Store `html` as the shape's body; returns the body as the shape now holds it. */
export function writeShapeHtml(id, html) {
  const store = canvas()
  const shape = store.shapes[id]
  if (!shape) return null
  store.updateShape(id, { props: writtenProps(shape, html) })
  return shapeHtml(canvas().shapes[id])
}

export function appendMarkdown(id, markdown) {
  const shape = canvas().shapes[id]
  const text = String(markdown || '').trim()
  if (!shape || !text) return false
  canvas().updateShape(id, { props: propsWithMore(shape, markdownToWrittenHtml(text)) })
  return true
}

let lastJournalId = null

/** Cached lookup for the board's journal shape; O(1) once found. */
export function findJournalFast(shapes) {
  if (!shapes) return null
  if (lastJournalId) {
    const cached = shapes[lastJournalId]
    if (isJournal(cached)) return cached
  }
  const found = findJournal(shapes)
  lastJournalId = found?.id || null
  return found
}

/** The shape the pane has open, or null on the list or while closed. */
function openShapeId(shapes) {
  const { open, target } = pane()
  if (!open || target === 'list') return null
  return target === 'journal' ? findJournalFast(shapes)?.id || null : shapes[target] ? target : null
}

export function useOpenNoteTitle() {
  const open = useNotesPane((s) => s.open)
  const target = useNotesPane((s) => s.target)
  return useCanvasStore((s) => {
    if (!open || target === 'list') return null
    const shape = target === 'journal' ? findJournalFast(s.shapes) : s.shapes[target]
    return shape ? shapeTitle(shape) : null
  })
}

/** What Em is told about the pane at the start of a turn. Talking to Em never makes a journal; Em writing to it does (journalStart below). */
export function notesForEm() {
  const { shapes } = canvas()
  return { open: pane().open, openId: openShapeId(shapes), journalId: findJournalFast(shapes)?.id || null }
}

/** "Add to notes": onto the shape the pane has open, else the journal. */
export async function addToNotes(board, markdown) {
  const id = openShapeId(canvas().shapes) || await ensureJournal(board)
  if (!id || !appendMarkdown(id, markdown)) return false
  if (!pane().open) notesPane.open(id)
  return true
}

const pending = new Map()

/** The open board's journal id, made (and filled from notes/<board>.md) on first use. */
export function ensureJournal(board, { fetchImpl = (...args) => globalThis.fetch(...args) } = {}) {
  const found = findJournalFast(canvas().shapes)
  if (found) return Promise.resolve(found.id)
  if (!board || pane().board !== board) return Promise.resolve(null)
  if (!pending.has(board)) {
    pending.set(board, createJournal(fetchImpl).finally(() => pending.delete(board)))
  }
  return pending.get(board)
}

async function fetchLegacyNotes(board, fetchImpl) {
  try {
    const res = await fetchImpl(`/api/notes?board=${encodeURIComponent(board)}`)
    if (!res) return null
    if (res.ok) {
      const data = await res.json()
      return data?.content?.trim() ? markdownToWrittenHtml(data.content) : ''
    }
    return res.status === 404 ? '' : null
  } catch {
    return null
  }
}

/**
 * What the open board's journal starts with: its older notes, and a box in the
 * middle of the view. Null when it cannot start now: no board is open, its
 * older notes could not be read, or another board opened meanwhile. Whoever
 * asked looks for a journal once more before making one: the pane and Em can
 * both be starting it.
 */
export async function journalStart(fetchImpl = (...args) => globalThis.fetch(...args)) {
  const { board } = pane()
  if (!board) return null
  const older = await fetchLegacyNotes(board, fetchImpl)
  if (older === null || pane().board !== board) return null
  return { older, box: centeredBox() }
}

async function createJournal(fetchImpl) {
  const start = await journalStart(fetchImpl)
  if (!start) return null
  const existing = findJournalFast(canvas().shapes)
  if (existing) return existing.id
  const id = canvas().addShape(newJournal({ content: start.older, box: start.box }))
  if (id) lastJournalId = id
  return id
}
