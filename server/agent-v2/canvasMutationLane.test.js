/**
 * @vitest-environment node
 */
import { describe, it, expect, vi } from 'vitest'
import {
  POINT_MOVE_STORM_THRESHOLD,
  extractAbsolutePointMove,
  collectPointMoveStorm,
  collectContiguousPointMoveStorms,
  buildPointMoveBatch,
  executeToolCallsWithCanvasLane,
} from './canvasMutationLane.js'

function pointMove(id, x, y, toolCallId = id) {
  return {
    id: toolCallId,
    name: 'update_shape',
    arguments: { id, props: { x, y } },
  }
}

function styleUpdate(id, toolCallId = `style-${id}`) {
  return {
    id: toolCallId,
    name: 'update_shape',
    arguments: { id, props: { color: 'red' } },
  }
}

describe('extractAbsolutePointMove', () => {
  it('accepts position-only update_shape calls', () => {
    expect(extractAbsolutePointMove(pointMove('a', 10, 20))).toEqual({ id: 'a', x: 10, y: 20 })
  })

  it('rejects style mixes and bulk operations', () => {
    expect(extractAbsolutePointMove({
      name: 'update_shape',
      arguments: { id: 'a', props: { x: 1, y: 2, color: 'red' } },
    })).toBeNull()
    expect(extractAbsolutePointMove({
      name: 'update_shape',
      arguments: { targets: ['a', 'b'], operation: 'move', params: { dx: 1, dy: 1 } },
    })).toBeNull()
  })
})

describe('executeToolCallsWithCanvasLane', () => {
  it('keeps max mutation concurrency at 1 for a same-round 27-move storm', async () => {
    const toolCalls = Array.from({ length: 27 }, (_, i) => pointMove(`shape-${i}`, i * 10, i * 20, `tc-${i}`))
    const probe = { mutationActive: 0, maxMutationConcurrency: 0 }
    let inFlight = 0
    let maxInFlight = 0
    let acks = 0

    const execute = vi.fn(async () => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((r) => setTimeout(r, 5))
      inFlight -= 1
      acks += 1
      return { confirmed: true }
    })

    const results = await executeToolCallsWithCanvasLane({
      toolCalls,
      isMutationTool: (name) => name === 'update_shape',
      execute,
      probe,
    })

    expect(results).toHaveLength(27)
    expect(results.every((item) => item.result?.confirmed)).toBe(true)
    expect(acks).toBe(27)
    expect(maxInFlight).toBe(1)
    expect(probe.maxMutationConcurrency).toBe(1)
    expect(execute).toHaveBeenCalledTimes(27)
  })

  it('allows canvas reads to run in parallel with each other', async () => {
    const toolCalls = [
      { id: 'r1', name: 'observe_canvas', arguments: {} },
      { id: 'r2', name: 'read_shape_content', arguments: { shapeId: 'a' } },
      { id: 'r3', name: 'glance', arguments: { target: 'shapeIds', shapeIds: ['a'] } },
    ]
    let inFlight = 0
    let maxInFlight = 0
    const execute = async () => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((r) => setTimeout(r, 20))
      inFlight -= 1
      return { ok: true }
    }

    await executeToolCallsWithCanvasLane({
      toolCalls,
      isMutationTool: () => false,
      execute,
    })

    expect(maxInFlight).toBeGreaterThan(1)
  })

  it('coalesces large homogeneous point-move storms into one batch', async () => {
    const toolCalls = Array.from({ length: POINT_MOVE_STORM_THRESHOLD }, (_, i) => (
      pointMove(`shape-${i}`, 100 + i, 200 + i, `tc-${i}`)
    ))
    const execute = vi.fn(async () => ({ confirmed: true }))
    const coalescePointMoves = vi.fn(async (moves) => {
      const map = new Map()
      for (const move of moves) {
        map.set(move.tc.id, { updated: move.id, confirmed: true, coalesced: true })
      }
      return map
    })
    const probe = { mutationActive: 0, maxMutationConcurrency: 0 }

    const results = await executeToolCallsWithCanvasLane({
      toolCalls,
      isMutationTool: (name) => name === 'update_shape',
      execute,
      coalescePointMoves,
      probe,
    })

    expect(coalescePointMoves).toHaveBeenCalledTimes(1)
    expect(execute).not.toHaveBeenCalled()
    expect(results.every((item) => item.result?.coalesced && item.result?.confirmed)).toBe(true)
    expect(probe.maxMutationConcurrency).toBe(1)
    expect(collectPointMoveStorm(toolCalls)).toHaveLength(POINT_MOVE_STORM_THRESHOLD)
  })

  it('preserves order when point moves are interleaved with other mutations', async () => {
    const firstStorm = Array.from({ length: POINT_MOVE_STORM_THRESHOLD }, (_, i) => (
      pointMove(`a-${i}`, i, i, `a-${i}`)
    ))
    const middleStyle = styleUpdate('styled', 'style-mid')
    const secondStorm = Array.from({ length: POINT_MOVE_STORM_THRESHOLD }, (_, i) => (
      pointMove(`b-${i}`, 100 + i, 100 + i, `b-${i}`)
    ))
    const toolCalls = [...firstStorm, middleStyle, ...secondStorm]

    const storms = collectContiguousPointMoveStorms(toolCalls)
    expect(storms).toHaveLength(2)
    expect(storms[0]).toHaveLength(POINT_MOVE_STORM_THRESHOLD)
    expect(storms[1]).toHaveLength(POINT_MOVE_STORM_THRESHOLD)

    const order = []
    const execute = vi.fn(async (tc) => {
      order.push(`exec:${tc.id}`)
      return { confirmed: true, styled: true }
    })
    const coalescePointMoves = vi.fn(async (moves) => {
      order.push(`batch:${moves[0].tc.id}->${moves[moves.length - 1].tc.id}`)
      const map = new Map()
      for (const move of moves) {
        map.set(move.tc.id, { updated: move.id, confirmed: true, coalesced: true })
      }
      return map
    })

    const results = await executeToolCallsWithCanvasLane({
      toolCalls,
      isMutationTool: (name) => name === 'update_shape',
      execute,
      coalescePointMoves,
    })

    expect(order).toEqual([
      `batch:a-0->a-${POINT_MOVE_STORM_THRESHOLD - 1}`,
      'exec:style-mid',
      `batch:b-0->b-${POINT_MOVE_STORM_THRESHOLD - 1}`,
    ])
    expect(coalescePointMoves).toHaveBeenCalledTimes(2)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(results[POINT_MOVE_STORM_THRESHOLD].result).toMatchObject({ styled: true })
    expect(results[0].result.coalesced).toBe(true)
    expect(results[results.length - 1].result.coalesced).toBe(true)
  })

  it('does not coalesce point moves split below threshold by an intervening mutation', async () => {
    const toolCalls = [
      ...Array.from({ length: 5 }, (_, i) => pointMove(`a-${i}`, i, i, `a-${i}`)),
      styleUpdate('styled', 'style-mid'),
      ...Array.from({ length: 5 }, (_, i) => pointMove(`b-${i}`, i, i, `b-${i}`)),
    ]
    expect(collectContiguousPointMoveStorms(toolCalls)).toEqual([])

    const order = []
    const coalescePointMoves = vi.fn(async (moves) => {
      order.push(`batch:${moves.length}`)
      return new Map(moves.map((move) => [move.tc.id, { confirmed: true, coalesced: true }]))
    })
    const execute = vi.fn(async (tc) => {
      order.push(`exec:${tc.id}`)
      return { confirmed: true }
    })

    await executeToolCallsWithCanvasLane({
      toolCalls,
      isMutationTool: (name) => name === 'update_shape',
      execute,
      coalescePointMoves,
    })

    expect(coalescePointMoves).not.toHaveBeenCalled()
    expect(order).toEqual([
      'exec:a-0', 'exec:a-1', 'exec:a-2', 'exec:a-3', 'exec:a-4',
      'exec:style-mid',
      'exec:b-0', 'exec:b-1', 'exec:b-2', 'exec:b-3', 'exec:b-4',
    ])
  })

  it('builds a constrained per-id absolute move batch', () => {
    const batch = buildPointMoveBatch([
      { id: 'a', x: 10, y: 20 },
      { id: 'b', x: 30, y: 40 },
    ], 'em-tx-test')
    expect(batch.operations).toHaveLength(2)
    expect(batch.operations[0].params).toEqual({
      operation: 'move',
      targets: ['a'],
      params: { toX: 10, toY: 20 },
    })
  })

  it('serializes mutations, keeps capability blocks and call order, and runs each call once (A6-302)', async () => {
    const moves = Array.from({ length: 10 }, (_, i) => pointMove(`shape-${i}`, i * 10, i * 20, `move-${i}`))
    const reads = Array.from({ length: 4 }, (_, i) => ({ id: `read-${i}`, name: 'read_shape_content', arguments: { shapeId: `doc-${i}` } }))
    const blockedRead = { id: 'read-blocked', name: 'read_shape_content', arguments: { shapeId: 'doc-blocked' } }
    const observe = { id: 'obs-1', name: 'observe_canvas', arguments: {} }
    // Interleave: observe, a blocked read, moves, then more reads.
    const toolCalls = [observe, blockedRead, ...moves, ...reads]

    const probe = { mutationActive: 0, maxMutationConcurrency: 0 }
    const executeCounts = new Map()
    let mutationInFlight = 0
    let maxMutationInFlight = 0

    const execute = vi.fn(async (tc) => {
      executeCounts.set(tc.id, (executeCounts.get(tc.id) || 0) + 1)
      if (tc.name === 'update_shape') {
        mutationInFlight += 1
        maxMutationInFlight = Math.max(maxMutationInFlight, mutationInFlight)
        await new Promise((r) => setTimeout(r, 4))
        mutationInFlight -= 1
        return { confirmed: true, updated: tc.arguments.id }
      }
      return { ok: true, observed: true }
    })

    const results = await executeToolCallsWithCanvasLane({
      toolCalls,
      getBlockReason: (tc) => (tc.id === 'read-blocked' ? 'reference not inspected yet' : null),
      isMutationTool: (name) => name === 'update_shape',
      execute,
      probe,
    })

    // Original order preserved (including the capability block).
    expect(results.map((r) => r.tc.id)).toEqual(toolCalls.map((tc) => tc.id))

    // Capability block preserved and did not execute.
    expect(results[1]).toMatchObject({
      blocked: true,
      result: { code: 'CAPABILITY_CONTRACT_VIOLATION' },
    })
    expect(executeCounts.has('read-blocked')).toBe(false)

    // Mutations serialized.
    expect(maxMutationInFlight).toBe(1)
    expect(probe.maxMutationConcurrency).toBe(1)
    expect(moves.every((m) => executeCounts.get(m.id) === 1)).toBe(true)

    // Every call that was not blocked ran exactly once.
    expect([...executeCounts.values()].every((count) => count === 1)).toBe(true)
    expect(executeCounts.size).toBe(1 /* observe */ + 10 /* moves */ + 4 /* reads */)
  })
})
