import { afterEach, describe, expect, it, vi } from 'vitest'
import { history } from '../core/history.js'
import { useCanvasStore } from '../core/store.js'
import { installCanvasBenchDevHooks, isCanvasBenchTestMode } from './devHooks.js'

describe('isCanvasBenchTestMode', () => {
  it('is on for ?test=1 and ?playwright=1', () => {
    expect(isCanvasBenchTestMode('?test=1')).toBe(true)
    expect(isCanvasBenchTestMode('?test=true')).toBe(true)
    expect(isCanvasBenchTestMode('?playwright=1')).toBe(true)
  })

  it('is off for the default bench URL', () => {
    expect(isCanvasBenchTestMode('')).toBe(false)
    expect(isCanvasBenchTestMode('?canvasId=grid-a')).toBe(false)
  })
})

describe('__executeEmAction', () => {
  afterEach(() => vi.unstubAllGlobals())

  it("sends a mind map action the way Em does, and gives that action's own answer", async () => {
    useCanvasStore.getState().reset()
    history.clear()
    vi.stubGlobal('window', { innerWidth: 1200, innerHeight: 800 })
    const uninstall = installCanvasBenchDevHooks()

    const made = await window.__executeEmAction('create_map', { label: 'Root', labels: ['A', 'B'], x: 100, y: 520 })
    expect(made).toMatchObject({ action: 'create_map', success: true, mapId: expect.any(String) })
    expect(made.ids).toHaveLength(2)
    const moved = await window.__executeEmAction('move_map', { mapId: made.mapId, x: 700, y: 40 })
    expect(moved).toMatchObject({ success: true, moved: 3, bounds: { x: 700, y: 40 } })
    expect(history.pointer).toBe(1)
    const refused = await window.__executeEmAction('move_map', { mapId: 'none', x: 0, y: 0 })
    expect(refused).toMatchObject({ action: 'move_map', success: false, error: expect.any(String) })

    uninstall()
  })
})
