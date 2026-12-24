import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TOAST_DISMISS_EVENT,
  UNDO_FLUSH_COALESCE_MS,
  UNDO_TOAST_REPLACE_KEY,
  buildUndoToast,
  createCoalescedFlush,
  dismissUndoFeedback,
  dispatchUndoFeedback,
  formatUndoFeedback,
} from './undoFeedback.js'

afterEach(() => {
  vi.useRealTimers()
})

describe('formatUndoFeedback', () => {
  it('formats Em turns, shape commands, and custom labels cleanly', () => {
    expect(formatUndoFeedback('undo', 'Em turn')).toBe('Undid Em’s changes')
    expect(formatUndoFeedback('redo', 'Em turn')).toBe('Redid Em’s changes')
    expect(formatUndoFeedback('undo', 'Em job')).toBe('Undid Em’s work')
    expect(formatUndoFeedback('undo', 'Add note')).toBe('Undid add note')
    expect(formatUndoFeedback('undo', 'Add computed')).toBe('Undid add computed card')
    expect(formatUndoFeedback('undo', 'Update shapes')).toBe('Undid change')
    expect(formatUndoFeedback('undo', 'Delete shapes')).toBe('Undid delete')
    expect(formatUndoFeedback('undo', 'Duplicate')).toBe('Undid duplicate')
    expect(formatUndoFeedback('undo', 'Move pin')).toBe('Undid Move pin')
    expect(formatUndoFeedback('undo', '')).toBe('Undid last change')
    expect(formatUndoFeedback('redo', null)).toBe('Redid change')
  })

  it('ignores non-undo/redo history mutations', () => {
    expect(formatUndoFeedback('execute', 'Add note')).toBeNull()
    expect(formatUndoFeedback('push', 'Add note')).toBeNull()
    expect(formatUndoFeedback('clear', null)).toBeNull()
  })
})

describe('buildUndoToast', () => {
  it('builds a quiet single-slot toast with inverse action', () => {
    const history = { undo: vi.fn(), redo: vi.fn() }
    const undoToast = buildUndoToast({ type: 'undo', label: 'Em turn', history })
    expect(undoToast).toMatchObject({
      replaceKey: UNDO_TOAST_REPLACE_KEY,
      variant: 'info',
      title: 'Undid Em’s changes',
      actionTone: 'quiet',
    })
    expect(undoToast.action.label).toBe('Redo')
    undoToast.action.onClick()
    expect(history.redo).toHaveBeenCalledTimes(1)

    const redoToast = buildUndoToast({ type: 'redo', label: 'Em turn', history })
    expect(redoToast.title).toBe('Redid Em’s changes')
    expect(redoToast.action.label).toBe('Undo')
    redoToast.action.onClick()
    expect(history.undo).toHaveBeenCalledTimes(1)
  })
})

describe('dismissUndoFeedback & dispatchUndoFeedback', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('dispatches a6:toast-dismiss with UNDO_TOAST_REPLACE_KEY on dismiss and history clear', () => {
    const events = []
    vi.stubGlobal('window', {
      dispatchEvent: (event) => {
        events.push(event)
        return true
      },
    })

    expect(dismissUndoFeedback()).toBe(true)
    expect(events).toHaveLength(1)
    expect(events[0].type).toBe(TOAST_DISMISS_EVENT)
    expect(events[0].detail).toEqual({ replaceKey: UNDO_TOAST_REPLACE_KEY })

    const res = dispatchUndoFeedback({ type: 'clear', label: null, history: null })
    expect(res).toBeNull()
    expect(events).toHaveLength(2)
    expect(events[1].type).toBe(TOAST_DISMISS_EVENT)
    expect(events[1].detail).toEqual({ replaceKey: UNDO_TOAST_REPLACE_KEY })
  })

  it('dispatches a6:toast on undo and does not emit dismiss', () => {
    const events = []
    vi.stubGlobal('window', {
      dispatchEvent: (event) => {
        events.push(event)
        return true
      },
    })

    const detail = dispatchUndoFeedback({ type: 'undo', label: 'Add note', history: { undo() {}, redo() {} } })
    expect(detail?.title).toBe('Undid add note')
    expect(events).toHaveLength(1)
    expect(events[0].type).toBe('a6:toast')
    expect(events[0].detail.replaceKey).toBe(UNDO_TOAST_REPLACE_KEY)
  })
})

describe('createCoalescedFlush', () => {
  it('coalesces a rapid burst of undos into one disk flush', () => {
    vi.useFakeTimers()
    const flush = vi.fn()
    const scheduler = createCoalescedFlush(flush, UNDO_FLUSH_COALESCE_MS)

    scheduler.schedule()
    vi.advanceTimersByTime(100)
    scheduler.schedule()
    vi.advanceTimersByTime(100)
    scheduler.schedule()
    vi.advanceTimersByTime(100)
    scheduler.schedule()

    expect(flush).not.toHaveBeenCalled()
    expect(scheduler.isPending()).toBe(true)

    vi.advanceTimersByTime(UNDO_FLUSH_COALESCE_MS - 1)
    expect(flush).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(flush).toHaveBeenCalledTimes(1)
    expect(scheduler.isPending()).toBe(false)
  })

  it('flushes immediately on flushNow and skips when idle', () => {
    vi.useFakeTimers()
    const flush = vi.fn()
    const scheduler = createCoalescedFlush(flush, UNDO_FLUSH_COALESCE_MS)

    expect(scheduler.flushNow()).toBe(false)
    scheduler.schedule()
    expect(scheduler.flushNow()).toBe(true)
    expect(flush).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(UNDO_FLUSH_COALESCE_MS * 2)
    expect(flush).toHaveBeenCalledTimes(1)
  })

  it('cancels a pending flush without running it', () => {
    vi.useFakeTimers()
    const flush = vi.fn()
    const scheduler = createCoalescedFlush(flush, UNDO_FLUSH_COALESCE_MS)

    scheduler.schedule()
    scheduler.cancel()
    expect(scheduler.isPending()).toBe(false)
    vi.advanceTimersByTime(UNDO_FLUSH_COALESCE_MS * 2)
    expect(flush).not.toHaveBeenCalled()
  })
})
