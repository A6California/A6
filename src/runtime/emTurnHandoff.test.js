import { describe, expect, it, vi } from 'vitest'
import { startTurnHandoff } from '../services/emTurnHandoff.js'

const editor = (camera = { x: 0, y: 0, z: 1 }, shapes = ['a', 'b']) => ({
  camera,
  getCamera() { return this.camera },
  getShape: (id) => (shapes.includes(id) ? { id } : null),
})

describe('turn-end camera handoff', () => {
  it('brings new work into view when it landed out of sight', () => {
    const frame = vi.fn(() => ({ framed: true, reason: 'changed-work-occluded' }))
    const ed = editor()
    const turn = startTurnHandoff(ed, { frame })
    turn.note('batch', {}, { success: true, createdIds: ['a', 'b'] })
    expect(turn.finish()).toEqual({ moved: true, reason: 'changed-work-occluded' })
    expect(frame).toHaveBeenCalledWith(ed, ['a', 'b'], { force: false })
  })

  it('does nothing when work is already in view', () => {
    const frame = vi.fn(() => ({ framed: false, reason: 'already-visible' }))
    const turn = startTurnHandoff(editor(), { frame })
    turn.note('batch', {}, { success: true, createdIds: ['a'] })
    expect(turn.finish()).toEqual({ moved: false, reason: 'already-visible' })
  })

  it('counts a map\'s root and its node ids', () => {
    const frame = vi.fn(() => ({ framed: true, reason: 'x' }))
    const turn = startTurnHandoff(editor(), { frame })
    turn.note('mind_map', {}, { success: true, mapId: 'm', rootId: 'a', ids: ['b'] })
    turn.finish()
    expect(frame.mock.calls[0][1]).toEqual(['a', 'b'])
  })

  it('does not fight a person who moved the camera during the turn', () => {
    const frame = vi.fn()
    const ed = editor()
    const turn = startTurnHandoff(ed, { frame })
    turn.note('batch', {}, { success: true, createdIds: ['a'] })
    ed.camera = { x: -400, y: 50, z: 0.5 }
    expect(turn.finish()).toEqual({ moved: false, reason: 'person-moved-camera' })
    expect(frame).not.toHaveBeenCalled()
  })

  it('accepts the camera Em itself moved to', () => {
    const frame = vi.fn(() => ({ framed: false, reason: 'already-visible' }))
    const ed = editor()
    const turn = startTurnHandoff(ed, { frame })
    turn.note('navigate', { operation: 'camera_focus_on_shape', gentle: true }, { success: true, moved: true, visualHandoff: { camera: { x: -900, y: 0, z: 0.5 } } })
    turn.note('batch', {}, { success: true, createdIds: ['a'] })
    ed.camera = { x: -900, y: 0, z: 0.5 }
    turn.finish()
    expect(frame).toHaveBeenCalled()
  })

  it('leaves Em\'s own zoom alone when nothing changed after it', () => {
    const frame = vi.fn()
    const turn = startTurnHandoff(editor(), { frame })
    turn.note('batch', {}, { success: true, createdIds: ['a'] })
    turn.note('navigate', { operation: 'zoom_to_selection' }, { success: true })
    expect(turn.finish()).toEqual({ moved: false, reason: 'em-navigated' })
    expect(frame).not.toHaveBeenCalled()
  })

  it('ignores a turn with no new work and work that is gone', () => {
    const frame = vi.fn()
    const turn = startTurnHandoff(editor(), { frame })
    expect(turn.finish().reason).toBe('no-new-work')
    turn.note('batch', {}, { success: true, createdIds: ['deleted'] })
    expect(turn.finish().reason).toBe('no-new-work')
    turn.note('batch', {}, { success: false, createdIds: ['a'] })
    expect(frame).not.toHaveBeenCalled()
  })
})
