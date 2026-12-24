import { describe, expect, it, vi } from 'vitest'
import { handler } from './navigateCanvas.js'

function makeCtx() {
  const navigate = vi.fn(async () => {})
  const selectShapes = vi.fn(async () => {})
  const clearSelection = vi.fn(async () => {})
  return {
    clientBridge: { navigate, selectShapes, clearSelection },
    _navigate: navigate,
  }
}

describe('navigate_canvas — highlight_group', () => {
  it('bridges shapeIds + label + tone to the client highlight action', async () => {
    const ctx = makeCtx()
    const result = await handler(
      { action: 'highlight_group', shapeIds: ['a', 'b', 'c'], label: 'Risks?', tone: 'warm' },
      ctx,
    )

    expect(ctx._navigate).toHaveBeenCalledWith('highlight_group', {
      shape_ids: ['a', 'b', 'c'],
      label: 'Risks?',
      tone: 'warm',
    })
    expect(result).toEqual({ highlighted: 3, label: 'Risks?' })
  })

  it('returns an error (and does not call the bridge) when shapeIds is empty', async () => {
    const ctx = makeCtx()
    const result = await handler({ action: 'highlight_group', shapeIds: [] }, ctx)

    expect(result.error).toMatch(/shapeIds/)
    expect(ctx._navigate).not.toHaveBeenCalled()
  })

  it('omits a label when none is given', async () => {
    const ctx = makeCtx()
    const result = await handler({ action: 'highlight_group', shapeIds: ['x'] }, ctx)

    expect(ctx._navigate).toHaveBeenCalledWith('highlight_group', {
      shape_ids: ['x'],
      label: undefined,
      tone: undefined,
    })
    expect(result).toEqual({ highlighted: 1, label: null })
  })
})

describe('navigate_canvas — focus_on_shape framing a group', () => {
  it('frames a whole group when shapeIds is passed (zoom to the cluster you discuss)', async () => {
    const ctx = makeCtx()
    const result = await handler({ action: 'focus_on_shape', shapeIds: ['a', 'b', 'c'] }, ctx)

    expect(ctx._navigate).toHaveBeenCalledWith('camera_focus_on_shape', {
      shape_id: 'a',
      shape_ids: ['a', 'b', 'c'],
    })
    expect(result).toEqual({ navigated: 'focus_on_shape', count: 3 })
  })

  it('still supports a single shapeId', async () => {
    const ctx = makeCtx()
    const result = await handler({ action: 'focus_on_shape', shapeId: 'solo' }, ctx)

    expect(ctx._navigate).toHaveBeenCalledWith('camera_focus_on_shape', {
      shape_id: 'solo',
      shape_ids: ['solo'],
    })
    expect(result).toEqual({ navigated: 'focus_on_shape', count: 1 })
  })

  it('errors (no bridge call) when neither shapeId nor shapeIds is given', async () => {
    const ctx = makeCtx()
    const result = await handler({ action: 'focus_on_shape' }, ctx)

    expect(result.error).toMatch(/shapeId/)
    expect(ctx._navigate).not.toHaveBeenCalled()
  })
})
