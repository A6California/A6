import { afterEach, describe, expect, it, vi } from 'vitest'
import { startVoiceContextSync } from '../src/services/emVoiceContextSync.js'

function createFakeStore(initial) {
  let state = initial
  const listeners = new Set()
  return {
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    getState: () => state,
    setState(patch) {
      state = { ...state, ...patch }
      for (const fn of [...listeners]) fn(state)
    },
  }
}

function createFakeEditor(getState) {
  return {
    getViewportScreenBounds: () => ({ x: 0, y: 0, width: 1000, height: 800 }),
    getViewportPageBounds: () => {
      const cam = getState().camera
      const z = cam.z || 1
      return { x: -cam.x, y: -cam.y, w: 1000 / z, h: 800 / z }
    },
  }
}

describe('emVoiceContextSync', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('emits debounced selection, viewport, and board delta notes, and suppresses Em camera echo', async () => {
    vi.useFakeTimers()
    const store = createFakeStore({
      selectedIds: new Set(),
      camera: { x: 0, y: 0, z: 1 },
      shapes: {
        s1: { id: 's1', type: 'note', x: 100, y: 100, w: 200, h: 150, props: { content: 'First idea' } },
      },
    })
    const editor = createFakeEditor(store.getState)
    let workRunning = false
    const notes = []

    const sync = startVoiceContextSync({
      subscribe: store.subscribe,
      getState: store.getState,
      getEditor: () => editor,
      isWorkRunning: () => workRunning,
      onContextNote: (text) => notes.push(text),
      selectionDebounceMs: 100,
      viewportDebounceMs: 200,
      boardDebounceMs: 300,
    })

    // 1. User selects a shape
    store.setState({ selectedIds: new Set(['s1']) })
    await vi.advanceTimersByTimeAsync(120)
    expect(notes.at(-1)).toContain('[SELECTION UPDATE] User selected 1 item(s): s1 (note: "First idea")')

    // 2. User clears selection
    store.setState({ selectedIds: new Set() })
    await vi.advanceTimersByTimeAsync(120)
    expect(notes.at(-1)).toBe('[SELECTION UPDATE] Selection cleared.')

    // 3. Em moves camera -> suppressed
    sync.suppressCameraFor(500)
    store.setState({ camera: { x: -400, y: -200, z: 1.5 } })
    await vi.advanceTimersByTimeAsync(250)
    expect(notes.some((n) => n.startsWith('[VIEWPORT UPDATE]'))).toBe(false)

    // 4. Later, user pans/zooms -> emitted
    await vi.advanceTimersByTimeAsync(350)
    store.setState({ camera: { x: -800, y: -300, z: 1 } })
    await vi.advanceTimersByTimeAsync(250)
    expect(notes.some((n) => n.startsWith('[VIEWPORT UPDATE] User view is at 100% zoom'))).toBe(true)

    // 5. User adds and edits a shape while background work is idle
    store.setState({
      shapes: {
        s1: { id: 's1', type: 'note', x: 100, y: 100, w: 200, h: 150, props: { content: 'Revised idea' } },
        s2: { id: 's2', type: 'note', x: 350, y: 100, w: 200, h: 150, props: { content: 'Second idea' } },
      },
    })
    await vi.advanceTimersByTimeAsync(350)
    expect(notes.at(-1)).toContain('[BOARD UPDATE]')
    expect(notes.at(-1)).toContain('Added: s2')
    expect(notes.at(-1)).toContain('Edited: s1 ("Revised idea")')

    // 6. Em background work edits shapes -> suppressed so no duplicate board noise
    const countBeforeWork = notes.length
    workRunning = true
    store.setState({
      shapes: {
        ...store.getState().shapes,
        s3: { id: 's3', type: 'note', x: 600, y: 100, w: 200, h: 150, props: { content: 'Created by Em' } },
      },
    })
    await vi.advanceTimersByTimeAsync(350)
    expect(notes).toHaveLength(countBeforeWork)

    // 7. Immediate flushPendingSelection delivers selection right away on speech_started
    store.setState({ selectedIds: new Set(['s2']) })
    expect(notes.some((n) => n.startsWith('[SELECTION UPDATE]') && n.includes('s2 (note: "Second idea")'))).toBe(false)
    expect(sync.flushPendingSelection()).toBe(true)
    expect(notes.at(-1)).toContain('[SELECTION UPDATE] User selected 1 item(s): s2 (note: "Second idea")')

    sync.stop()
  })
})
