/**
 * change_board on a board that no window shows, for both callers: an outside
 * agent over MCP (mcp.js) and Em, from a turn on another board
 * (em-other-board.js). They differ only in when a person is asked first and
 * where the card goes. closed-board-bridge.js reads and writes the file.
 */
import { buildEditResult, refusedEdit } from '../../server/agent-v2/scene/editResult.js'
import { withBulkApproval } from './bulk-approval.js'

// Em's tools load on first use, as they do for Em's own route, so boot stays light.
const emTools = () => import('../../server/agent-v2/tools/index.js')

/** Told with every change to a closed board: what the agent cannot count on. */
const BOARD_NOT_OPEN = 'The board was not open, so there is no undo, nothing was drawn or measured, and text sizes are estimates.'
/** Added when the change made or changed a diagram. */
const DRAWN_ON_OPEN = ' A diagram is drawn when the board is next opened: a mistake in its code shows only then.'

/**
 * Run one of Em's canvas tools on a board, asking first by `rule`
 * (bulk-approval.js; A6-631): one call is one step, and none of the board
 * counts as the caller's own, so it may ask more often than Em on her open
 * board, never less. The call holds while the card waits. `sse` is where the
 * card is sent.
 */
export async function runAskingFirst(name, toolArgs, {
  surfaceId, storeState, viewport = null, sse, clientBridge, rule, signal, onAsk,
}) {
  const { executeToolCall } = await emTools()
  const toolCtx = {
    clientBridge,
    getStoreState: () => storeState,
    viewport,
    camera: storeState.camera || null,
    surfaceId,
    userId: 'local',
    userEmail: 'local',
    sseWriter: sse,
    localRuntime: true,
  }
  const askFirst = withBulkApproval((call) => executeToolCall(call, toolCtx), { toolCtx, sseWriter: sse, rule, signal, onAsk })
  toolCtx.clientBridge = askFirst.guardBridge(clientBridge)
  return askFirst({ name, arguments: toolArgs })
}

/**
 * Run change_board on `board` (from withClosedBoard) and answer with the
 * tool's receipt, the board's id and, when it landed, the items read back.
 * `asking` is runAskingFirst's: rule, sse, signal, onAsk.
 */
export async function changeClosedBoard(toolArgs, board, { events, ...asking }) {
  const { surfaceId, storeState } = board
  const before = structuredClone(storeState.shapes)
  const receipt = await runAskingFirst('change_board', toolArgs, { ...board, ...asking })
  // As when a window saves: open windows then refresh their list of boards.
  if (board.saved) events?.emit({ type: 'board_saved', surfaceId })
  const answer = { board: surfaceId, ...receipt }
  if (refusedEdit(receipt)) return answer
  const result = buildEditResult({ before, after: storeState.shapes, receipt })
  return { ...answer, ...(result ? { result } : {}), boardNotOpen: `${BOARD_NOT_OPEN}${board.leftToDraw ? DRAWN_ON_OPEN : ''}` }
}
