/**
 * A6-585 phase 1: the lesson log.
 *
 * Two kinds of row, both things Em should learn from later:
 *   ignored     a receipt said a word was not applied (with the reason)
 *   person_fix  the person changed a shape's look within 60 seconds of Em
 *               editing it, i.e. Em's edit was probably not what they wanted
 *
 * This is one table on this device for now (localStorage, capped). Reading
 * it back into Em's guidance is the next issue; recording it starts here so
 * there is history to learn from.
 *
 * Em's own writes are marked with withEmWrite(), so the watcher can tell
 * them apart from the person's. Layout re-solves only move x/y, and the
 * watcher compares props only, so a reflow never counts as a fix.
 *
 * @module canvas-engine/ai/lessonLog
 */

import { LOOK } from '../shapes/shapeLook.js'

export const LESSON_STORAGE_KEY = 'a6:em-lessons'
export const LESSON_WINDOW_MS = 60_000
export const LESSON_CAP = 200

let rows = null
let emWriting = 0
let clockNow = () => Date.now()
const emEdits = new Map() // shapeId -> { at, keys }

function storage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function load() {
  if (rows) return rows
  try {
    rows = JSON.parse(storage()?.getItem(LESSON_STORAGE_KEY) || '[]')
    if (!Array.isArray(rows)) rows = []
  } catch {
    rows = []
  }
  return rows
}

function save() {
  try {
    storage()?.setItem(LESSON_STORAGE_KEY, JSON.stringify(rows))
  } catch {
    // Full or blocked storage loses lessons, never the edit.
  }
}

/** Add one lesson row. Oldest rows fall off past the cap. */
export function recordLesson(row, now = Date.now()) {
  const list = load()
  list.push({ at: new Date(now).toISOString(), ...row })
  if (list.length > LESSON_CAP) list.splice(0, list.length - LESSON_CAP)
  save()
}

export function listLessons() {
  return [...load()]
}

/** Record every ignored or not_supported word from a style receipt. */
export function recordIgnoredWords(ignored = [], typeOf = () => null, now = Date.now()) {
  for (const item of ignored) {
    if (!item?.word) continue
    recordLesson({
      kind: 'ignored',
      shapeId: item.id ?? null,
      type: typeOf(item.id) ?? null,
      word: item.word,
      state: item.state || 'ignored',
      reason: item.reason || null,
    }, now)
  }
}

/** Run Em's write; the watcher will not count it as the person's fix. */
export function withEmWrite(fn) {
  emWriting += 1
  try {
    return fn()
  } finally {
    emWriting -= 1
  }
}

/** Note that Em just edited these props on a shape. */
export function markEmEdit(shapeId, keys = [], now = clockNow()) {
  if (!shapeId) return
  emEdits.set(shapeId, { at: now, keys: [...keys] })
}

// Only look props count as a fix. Typing into a note Em just coloured is
// the person writing, not correcting Em's look.
const LOOK_PROPS = new Set(Object.values(LOOK).flatMap(table => Object.values(table)))

function changedPropKeys(before = {}, after = {}) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)].filter(key => LOOK_PROPS.has(key)))
  return [...keys].filter(key => JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null))
}

/**
 * Watch the store for the person changing a shape Em edited in the last
 * minute. Returns the stop function.
 */
export function startLessonWatch(store, { clock = () => Date.now() } = {}) {
  clockNow = clock
  let last = store.getState().shapes || {}
  const unsubscribe = store.subscribe((state) => {
    const shapes = state.shapes || {}
    const prev = last
    last = shapes
    if (emWriting || shapes === prev || !emEdits.size) return
    const now = clock()
    for (const [id, edit] of emEdits) {
      if (now - edit.at > LESSON_WINDOW_MS) {
        emEdits.delete(id)
        continue
      }
      const before = prev[id]
      const after = shapes[id]
      if (!before || !after || before === after) continue
      const keys = changedPropKeys(before.props, after.props)
      if (!keys.length) continue
      recordLesson({
        kind: 'person_fix',
        shapeId: id,
        type: after.type,
        keys,
        emKeys: edit.keys,
        afterMs: now - edit.at,
      }, now)
      emEdits.delete(id)
    }
  })
  return () => {
    unsubscribe()
    if (clockNow === clock) clockNow = () => Date.now()
  }
}

/** Tests only. */
export function __resetLessonLogForTests() {
  rows = null
  emWriting = 0
  clockNow = () => Date.now()
  emEdits.clear()
  try {
    storage()?.removeItem(LESSON_STORAGE_KEY)
  } catch {
    // ignore
  }
}
