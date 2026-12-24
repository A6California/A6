import { describe, expect, it } from 'vitest'
import {
  MAX_TURN_MILESTONES,
  buildSteerStatusReply,
  isConfirmedMilestoneResult,
  isUnconfirmedOrPartialResult,
  milestoneTextForToolResult,
  nextMilestoneEvent,
} from './milestones.js'

describe('milestones (A6-304)', () => {
  it('accepts only fully confirmed eligible tool results', () => {
    expect(isConfirmedMilestoneResult('create_shape', { id: 's1', type: 'note', confirmed: true })).toBe(true)
    expect(isConfirmedMilestoneResult('create_shape', { error: 'nope' })).toBe(false)
    expect(isConfirmedMilestoneResult('observe_canvas', { shapes: [] })).toBe(false)
    expect(isConfirmedMilestoneResult('update_shape', { success: false })).toBe(false)
  })

  it('rejects unconfirmed, partial, queued, and provisional results', () => {
    expect(isUnconfirmedOrPartialResult({ confirmed: false, applied: 1 })).toBe(true)
    expect(isUnconfirmedOrPartialResult({ partial: true, id: 's1' })).toBe(true)
    expect(isUnconfirmedOrPartialResult({ jobId: 'job-1', status: 'queued' })).toBe(true)
    expect(isUnconfirmedOrPartialResult({ _synthetic: true, id: 'created' })).toBe(true)
    expect(isUnconfirmedOrPartialResult({ requested: 3, applied: 1, confirmed: true })).toBe(true)
    expect(isUnconfirmedOrPartialResult({ failed: 1, applied: 2 })).toBe(true)

    expect(isConfirmedMilestoneResult('execute_canvas_program', {
      confirmed: false,
      applied: 1,
      confirmedCount: 1,
      createdIds: ['shape:1'],
      errors: ['one create failed'],
    })).toBe(false)

    expect(isConfirmedMilestoneResult('create_shape', {
      id: 'created',
      confirmed: false,
      note: 'ID is provisional',
    })).toBe(false)

    expect(isConfirmedMilestoneResult('create_canvas_image', {
      jobId: 'img_1',
      status: 'queued',
    })).toBe(false)

    expect(milestoneTextForToolResult('create_canvas_image', { jobId: 'img_1', status: 'queued' })).toBeNull()
  })

  it('builds result-backed milestone copy only for confirmed stages', () => {
    expect(milestoneTextForToolResult('create_shape', { id: 's1', type: 'note', confirmed: true }))
      .toBe('Added a note to the canvas.')
    expect(milestoneTextForToolResult('execute_canvas_program', {
      confirmed: true,
      ids: ['a', 'b'],
      confirmedCount: 2,
      applied: 2,
    })).toBe('Applied a canvas update (2 changes).')
    expect(milestoneTextForToolResult('execute_canvas_program', {
      confirmed: false,
      applied: 2,
      confirmedCount: 2,
    })).toBeNull()
    expect(milestoneTextForToolResult('observe_canvas', { shapes: [] })).toBeNull()
  })

  it('caps milestones and does not dedupe solely by tool name', () => {
    const first = nextMilestoneEvent({
      toolName: 'create_shape',
      result: { id: 's1', type: 'note', confirmed: true },
      existing: [],
    })
    expect(first).toMatchObject({
      type: 'milestone',
      id: 'ms-1',
      sequence: 1,
      confirmed: true,
      toolName: 'create_shape',
      text: 'Added a note to the canvas.',
    })

    // Same tool, different stage outcome — still eligible until the turn cap.
    const secondSameTool = nextMilestoneEvent({
      toolName: 'create_shape',
      result: { id: 's2', type: 'document', confirmed: true },
      existing: [first],
    })
    expect(secondSameTool).toMatchObject({
      sequence: 2,
      toolName: 'create_shape',
      text: 'Added a document to the canvas.',
    })

    // Identical chapter text is skipped (echo), not tool-name identity.
    const echo = nextMilestoneEvent({
      toolName: 'create_shape',
      result: { id: 's3', type: 'note', confirmed: true },
      existing: [first],
    })
    expect(echo).toBeNull()

    const overCap = nextMilestoneEvent({
      toolName: 'update_shape',
      result: { id: 's4', confirmed: true },
      existing: [first, secondSameTool],
    })
    expect(MAX_TURN_MILESTONES).toBe(2)
    expect(overCap).toBeNull()
  })

  it('builds truthful status replies from confirmed milestones', () => {
    const reply = buildSteerStatusReply({
      milestones: [{ text: 'Added a note to the canvas.' }],
      stillRunning: true,
    })
    expect(reply).toContain('Here is where we are:')
    expect(reply).toContain('Added a note to the canvas.')
    expect(reply).toContain('continuing')
  })
})
