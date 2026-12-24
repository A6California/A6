/**
 * A6 Canvas Engine — History (Undo/Redo)
 *
 * Command pattern. Each command is an object with `do` and `undo` functions
 * that mutate the store directly. The history is stored outside the Zustand
 * store to avoid re-render on undo stack changes.
 */

const MAX_HISTORY = 100

class HistoryManager {
  constructor() {
    this.stack = []
    this.pointer = -1
    this._listeners = new Set()
    /** @type {Set<(event: { type: string, label: string|null, canUndo: boolean, canRedo: boolean }) => void>} */
    this._mutationListeners = new Set()
    /** @type {{ label: string, entry: object|null }|null} */
    this._group = null
  }

  /**
   * Execute a command and push it onto the stack.
   * @param {{ apply: () => void, revert: () => void, label?: string }} command
   */
  execute(command) {
    // Trim any future that was undone
    this.stack = this.stack.slice(0, this.pointer + 1)
    command.apply()
    this._record(command)
    this._notify()
    this._notifyMutation('execute', command?.label)
  }

  /**
   * Push a pre-applied command onto the stack without calling apply() again.
   * Use this when the effect has already happened (e.g. optimistic eraser deletes).
   */
  push(command) {
    this.stack = this.stack.slice(0, this.pointer + 1)
    this._record(command)
    this._notify()
    this._notifyMutation('push', command?.label)
  }

  /**
   * A group gathers every command recorded while it runs (runInGroup) into
   * one undo step, so one Cmd+Z takes back all of it and one redo puts it
   * all back. Em's turn is one group: every change it makes in one reply.
   * @param {string} [label]
   * @returns {{ label: string, entry: object|null }}
   */
  createGroup(label = 'Group') {
    return { label, entry: null }
  }

  /**
   * Run fn with group open. A sync fn closes the group when it returns; an
   * async one when its promise settles. Commands join the group's step while
   * that step is still the newest one; if something else was recorded or the
   * step was undone in between, the group starts a fresh step.
   * @template T
   * @param {{ label: string, entry: object|null }} group
   * @param {() => T} fn
   * @returns {T}
   */
  runInGroup(group, fn) {
    const previous = this._group
    this._group = group
    let result
    try {
      result = fn()
    } catch (error) {
      this._group = previous
      throw error
    }
    if (result && typeof result.then === 'function') {
      return result.finally(() => { this._group = previous })
    }
    this._group = previous
    return result
  }

  /** Run fn as one undo step labelled `label` (a multi-shape paste, a duplicate). */
  transact(label, fn) {
    return this.runInGroup(this.createGroup(label), fn)
  }

  _record(command) {
    const group = this._group
    const top = this.stack[this.pointer]
    if (group?.entry && top === group.entry) {
      group.entry.commands.push(command)
      return
    }
    const entry = group ? (group.entry = groupEntry(group.label, [command])) : command
    this.stack.push(entry)
    if (this.stack.length > MAX_HISTORY) {
      this.stack.shift()
    } else {
      this.pointer++
    }
  }

  /** An undo asked for from inside the open group takes back only its last command. */
  _undoInsideGroup() {
    const entry = this._group?.entry
    if (!entry || this.stack[this.pointer] !== entry || entry.commands.length < 2) return false
    const command = entry.commands.pop()
    command.revert()
    this._notify()
    this._notifyMutation('undo', command?.label)
    return true
  }

  undo() {
    if (this.pointer < 0) return
    if (this._undoInsideGroup()) return
    const label = this.stack[this.pointer]?.label
    this.stack[this.pointer].revert()
    this.pointer--
    this._notify()
    this._notifyMutation('undo', label)
  }

  redo() {
    if (this.pointer >= this.stack.length - 1) return
    this.pointer++
    const label = this.stack[this.pointer]?.label
    this.stack[this.pointer].apply()
    this._notify()
    this._notifyMutation('redo', label)
  }

  canUndo() { return this.pointer >= 0 }
  canRedo() { return this.pointer < this.stack.length - 1 }

  clear() {
    this.stack = []
    this.pointer = -1
    this._notify()
    this._notifyMutation('clear', null)
  }

  subscribe(fn) {
    this._listeners.add(fn)
    return () => this._listeners.delete(fn)
  }

  /**
   * Subscribe to store-mutating history events (after apply/revert completes).
   * CanvasRoot uses undo/redo events to flush cloud persistence promptly so a
   * reload cannot resurrect an undone mind map (A6-234).
   * @param {(event: { type: string, label: string|null, canUndo: boolean, canRedo: boolean }) => void} fn
   */
  subscribeMutations(fn) {
    this._mutationListeners.add(fn)
    return () => this._mutationListeners.delete(fn)
  }

  _notify() {
    for (const fn of this._listeners) fn({ canUndo: this.canUndo(), canRedo: this.canRedo() })
  }

  _notifyMutation(type, label) {
    const event = {
      type,
      label: label ?? null,
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
    }
    for (const fn of this._mutationListeners) fn(event)
  }
}

/** One undo step made of several commands: undo prepares snapshots, then reverts newest first. */
function groupEntry(label, commands) {
  return {
    label,
    commands,
    apply() {
      for (const command of commands) command.apply()
    },
    revert() {
      // Snapshot intact shapes (e.g. group membership) before earlier deletes dissolve groups.
      for (let i = commands.length - 1; i >= 0; i -= 1) commands[i].prepareRevert?.()
      for (let i = commands.length - 1; i >= 0; i -= 1) commands[i].revert()
    },
  }
}

export const history = new HistoryManager()

// ── Command factories ──────────────────────────────────────────────────────────

function cloneHistoryValue(value) {
  if (!value) return value
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return { ...value, props: { ...(value.props || {}) }, meta: { ...(value.meta || {}) } }
  }
}

function readLiveShape(store, id) {
  if (typeof store?.getState === 'function') return store.getState()?.shapes?.[id] ?? null
  if (typeof store?.getShape === 'function') return store.getShape(id) ?? null
  return store?.shapes?.[id] ?? null
}

/**
 * Create a command that adds a shape, with undo deleting it.
 * After apply(), the generated id is available via command.id
 */
export function addShapeCommand(store, shapeData) {
  let id
  let latestShapeSnapshot = null
  let prepared = false
  const cmd = {
    label: `Add ${shapeData.type}`,
    prepareRevert() {
      if (!id) return
      latestShapeSnapshot = cloneHistoryValue(readLiveShape(store, id)) || latestShapeSnapshot
      prepared = true
    },
    apply() {
      // Redo brings the shape back under the same id, so later steps that
      // name it still find it.
      const payload = latestShapeSnapshot
        ? cloneHistoryValue(latestShapeSnapshot)
        : (id ? { ...shapeData, id } : shapeData)
      id = store.addShape(payload)
      cmd.id = id
    },
    revert() {
      if (!id) return
      if (!prepared) {
        latestShapeSnapshot = cloneHistoryValue(readLiveShape(store, id)) || latestShapeSnapshot
      }
      prepared = false
      store.deleteShape(id)
    },
    id: null,
  }
  return cmd
}

/**
 * Create a command that updates shape(s), with undo restoring prior values.
 */
export function updateShapesCommand(store, updates) {
  const prevValues = []
  return {
    label: 'Update shapes',
    apply() {
      prevValues.length = 0
      for (const u of updates) {
        const s = readLiveShape(store, u.id)
        if (!s) continue
        const prev = {}
        for (const k of Object.keys(u)) {
          if (k === 'id') continue
          prev[k] = s[k]
        }
        prevValues.push(cloneHistoryValue({ id: u.id, ...prev }))
      }
      store.updateShapes(updates)
    },
    revert() {
      if (prevValues.length) store.updateShapes(prevValues)
    },
  }
}

/** What is open and selected now, for an undo that puts it back (`view` in the store's restoreShapes). */
export const viewOf = ({ currentPageId, selectedIds, activeGroupId }) => ({ pageId: currentPageId, selectedIds: [...selectedIds], activeGroupId })

/**
 * Create a command that deletes shape(s) and everything inside them, with undo
 * restoring them all. `store` is the store's state as the person sees it now.
 * Undo of a delete that took a frame also puts the selection back.
 */
export function deleteShapesCommand(store, ids) {
  const view = viewOf(store)
  let deleted = { shapes: [], step: null }
  return {
    label: 'Delete shapes',
    apply() {
      deleted = store.deleteWithContents(ids)
    },
    revert() {
      store.restoreDeleted(deleted, deleted.shapes.some((shape) => shape.type === 'frame') ? view : null)
    },
  }
}
