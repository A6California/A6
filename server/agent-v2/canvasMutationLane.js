/**
 * Canvas mutation lane for Em v2 tool rounds.
 *
 * Same-round canvas mutations run with concurrency 1 so the browser's serial
 * SSE action consumer cannot create false acknowledgement timeouts.
 * Canvas reads stay parallel.
 *
 * Large homogeneous absolute point-move storms are coalesced into one batch
 * operation (single client action + one undo transaction). Coalescing only
 * joins *contiguous* point-move runs so intervening mutations keep their
 * original order.
 *
 * The lane is the single execution coordinator — tools are never run twice.
 */

export const POINT_MOVE_STORM_THRESHOLD = 8

/**
 * @param {object} tc
 * @returns {{ id: string, x?: number, y?: number } | null}
 */
export function extractAbsolutePointMove(tc) {
  if (tc?.name !== 'update_shape') return null
  const args = tc.arguments && typeof tc.arguments === 'object' ? tc.arguments : null
  if (!args?.id || args.operation) return null
  if (Array.isArray(args.targets) && args.targets.length > 0) return null

  let props = args.props
  if (typeof props === 'string') {
    try {
      props = JSON.parse(props)
    } catch {
      return null
    }
  }
  if (!props || typeof props !== 'object' || Array.isArray(props)) return null

  const keys = Object.keys(props)
  if (!keys.length || !keys.every((key) => key === 'x' || key === 'y')) return null

  const x = props.x == null ? undefined : Number(props.x)
  const y = props.y == null ? undefined : Number(props.y)
  if (x !== undefined && !Number.isFinite(x)) return null
  if (y !== undefined && !Number.isFinite(y)) return null
  if (x === undefined && y === undefined) return null

  return { id: String(args.id), ...(x !== undefined ? { x } : {}), ...(y !== undefined ? { y } : {}) }
}

/**
 * Collect contiguous absolute point-move runs that meet the storm threshold.
 * Any non-point-move tool call (mutation or read) breaks a run so coalescing
 * cannot jump over interleaved work and reorder the turn.
 *
 * @param {Array<object>} toolCalls
 * @param {(tc: object) => boolean} isBlocked
 * @returns {Array<Array<{ tc: object, id: string, x?: number, y?: number }>>}
 */
export function collectContiguousPointMoveStorms(toolCalls, isBlocked = () => false) {
  const storms = []
  let current = []

  const flush = () => {
    if (current.length >= POINT_MOVE_STORM_THRESHOLD) {
      storms.push(current)
    }
    current = []
  }

  for (const tc of toolCalls || []) {
    if (isBlocked(tc)) {
      flush()
      continue
    }
    const move = extractAbsolutePointMove(tc)
    if (move) {
      current.push({ tc, ...move })
    } else {
      flush()
    }
  }
  flush()
  return storms
}

/**
 * @deprecated Prefer collectContiguousPointMoveStorms. Returns a flat list of
 * moves from contiguous storms only (same coalescing eligibility).
 */
export function collectPointMoveStorm(toolCalls, isBlocked = () => false) {
  return collectContiguousPointMoveStorms(toolCalls, isBlocked).flat()
}

/**
 * Build a constrained per-id absolute move batch for the client bridge.
 * @param {Array<{ id: string, x?: number, y?: number }>} moves
 * @param {string} [batchId]
 */
export function buildPointMoveBatch(moves, batchId = `em-tx-point-moves-${Date.now()}`) {
  return {
    id: batchId,
    transactionId: batchId,
    goal: 'Coalesced absolute point moves',
    operations: moves.map((move, index) => ({
      id: `point-move-${index}`,
      actionType: 'manipulate',
      params: {
        operation: 'move',
        targets: [move.id],
        params: {
          ...(move.x !== undefined ? { toX: move.x } : {}),
          ...(move.y !== undefined ? { toY: move.y } : {}),
        },
      },
    })),
  }
}

/**
 * Execute one tool-call round with a serial mutation lane.
 *
 * Capability blocks win first, and results keep the original call order.
 *
 * @param {object} options
 * @param {Array<object>} options.toolCalls
 * @param {(tc: object) => string|null|undefined} options.getBlockReason
 * @param {(name: string) => boolean} options.isMutationTool
 * @param {(tc: object) => Promise<any>} options.execute
 * @param {(moves: Array<{tc: object, id: string, x?: number, y?: number}>) => Promise<Map<string, any>>} [options.coalescePointMoves]
 * @param {{ mutationActive?: number, maxMutationConcurrency?: number }|null} [options.probe]
 */
export async function executeToolCallsWithCanvasLane({
  toolCalls,
  getBlockReason = () => null,
  isMutationTool,
  execute,
  coalescePointMoves,
  probe = null,
}) {
  const calls = Array.isArray(toolCalls) ? toolCalls : []
  const storms = typeof coalescePointMoves === 'function'
    ? collectContiguousPointMoveStorms(calls, (tc) => Boolean(getBlockReason(tc)))
    : []

  /** @type {Map<string, { moves: Array<object>, promise: Promise<Map<string, any>>|null, results: Map<string, any>|null }>} */
  const stormByToolCallId = new Map()
  for (const moves of storms) {
    const group = { moves, promise: null, results: null }
    for (const move of moves) {
      stormByToolCallId.set(move.tc.id, group)
    }
  }

  let mutationTail = Promise.resolve()

  const trackMutation = async (fn) => {
    if (probe) {
      probe.mutationActive = (probe.mutationActive || 0) + 1
      probe.maxMutationConcurrency = Math.max(
        probe.maxMutationConcurrency || 0,
        probe.mutationActive,
      )
    }
    try {
      return await fn()
    } finally {
      if (probe) {
        probe.mutationActive = Math.max(0, (probe.mutationActive || 1) - 1)
      }
    }
  }

  const enqueueMutation = (fn) => {
    const run = mutationTail.then(() => trackMutation(fn))
    mutationTail = run.then(() => {}, () => {})
    return run
  }

  const ensureStorm = (group) => {
    if (!group.promise) {
      // Enqueue at first encounter so intervening mutations scheduled later in
      // this map pass still chain after this batch (order-preserving).
      group.promise = enqueueMutation(async () => {
        group.results = await coalescePointMoves(group.moves)
        return group.results
      })
    }
    return group.promise
  }

  return Promise.all(calls.map(async (tc) => {
    const blockReason = getBlockReason(tc)
    if (blockReason) {
      return {
        tc,
        blocked: true,
        result: {
          error: blockReason,
          code: 'CAPABILITY_CONTRACT_VIOLATION',
        },
      }
    }

    const stormGroup = stormByToolCallId.get(tc.id)
    if (stormGroup) {
      await ensureStorm(stormGroup)
      const result = stormGroup.results?.get(tc.id) || {
        updated: extractAbsolutePointMove(tc)?.id,
        confirmed: false,
        error: 'Coalesced point-move batch did not return a result for this shape.',
      }
      return { tc, result }
    }

    if (isMutationTool(tc.name)) {
      return enqueueMutation(async () => {
        const result = await execute(tc)
        return { tc, result }
      })
    }

    const result = await execute(tc)
    return { tc, result }
  }))
}
