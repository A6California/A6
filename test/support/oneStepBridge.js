/**
 * Test support: stand-ins for the client bridge, for a tool that sends one
 * change to the board as a one-step batch (server/agent-v2/tools/boardStep.js).
 *
 * Each answer has the shape the real bridge gives for that outcome.
 * test/em-board-step.test.js holds the real bridge to these shapes.
 */
import { vi } from 'vitest'

const NO_IDS = { createdIds: [], updatedIds: [], manipulatedIds: [], deletedIds: [] }

/** The board made the item. */
export const boardCreated = (id) => ({
  action: 'batch', requested: 1, applied: 1, confirmedCount: 1, ...NO_IDS, createdIds: [id],
  operationResults: [{ id: 'create-item', actionType: 'create', success: true, action: 'create', createdIds: [id] }],
  success: true, errors: [], warnings: [], confirmed: true,
})

/** The board answered, and did not take the step. */
export const boardRefused = (error) => ({
  action: 'batch', requested: 1, applied: 0, confirmedCount: 0, ...NO_IDS,
  operationResults: [{ id: 'create-item', actionType: 'create', success: false, action: 'create', createdIds: [], ...(error ? { error } : {}) }],
  success: false, errors: error ? [error] : [], warnings: [], confirmed: false,
})

/** The board never answered. */
export const boardSilent = () => ({
  confirmed: false, applied: 0, confirmedCount: 0, ...NO_IDS,
  errors: ['Canvas batch timed out before client confirmation.'], warnings: [], durationMs: 0,
})

/** The board set the props on the item. */
export const boardStyled = (id) => ({
  action: 'batch', requested: 1, applied: 1, confirmedCount: 1, ...NO_IDS, manipulatedIds: [id],
  operationResults: [{ id: 'item-props', actionType: 'manipulate', success: true, action: 'style', manipulatedIds: [id] }],
  success: true, errors: [], warnings: [], confirmed: true,
})

/** The item and props of a tool's own write of props (writeItemProps), or null when the batch is anything else. */
export function itemPropsWrite(batch) {
  const step = batch?.operations?.length === 1 ? batch.operations[0] : null
  if (step?.id !== 'item-props') return null
  return { id: step.params.targets[0], props: step.params.params }
}

/**
 * A bridge for a tool that writes props onto one item (an edit to its text).
 * `wrote(id, { props })` is called once per write with what the board was
 * asked to set, and the board answers that it set them.
 */
export function propsWriteBridge() {
  const wrote = vi.fn()
  const applyCanvasBatch = vi.fn(async (batch) => {
    const write = itemPropsWrite(batch)
    if (!write) throw new Error('propsWriteBridge: expected one write of props onto one item')
    wrote(write.id, { props: write.props })
    return boardStyled(write.id)
  })
  return { wrote, applyCanvasBatch }
}

/** A bridge whose `applyCanvasBatch` gives this answer; `sent()` is the one step it was given. */
export function oneStepBridge(answer) {
  const applyCanvasBatch = vi.fn(async () => (typeof answer === 'function' ? answer() : answer))
  return {
    applyCanvasBatch,
    sent: () => applyCanvasBatch.mock.calls[0]?.[0]?.operations?.[0] || null,
  }
}
