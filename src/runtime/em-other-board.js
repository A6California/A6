/**
 * Em's change_board with `board`: from a turn on one board she adds to or
 * changes another board that is not open. It runs on that board's file, the
 * same way as an outside agent's change (closed-board-change.js), except that
 * the person is there to ask: the Apply card shows in the turn's own window.
 *
 * A board some window shows is never written here. The window holds its own
 * copy, and the two would disagree.
 */
import { readBoardAsk } from './board-ask-setting.js'
import { declinedBatch, requestApproval, summarizeBatch } from './bulk-approval.js'
import { buildFailedBatchResult } from './client-bridge-dispatch.js'
import { withClosedBoard } from './closed-board-bridge.js'
import { changeClosedBoard } from './closed-board-change.js'

/**
 * Whether the person is asked, on an Apply card, before Em changes this board
 * while it is not open. The board's own "When Em asks" choice decides
 * (board-ask-setting.js): 'never' is never, here too. The other two choices
 * both ask before what undo cannot fix, and no undo covers a change to a file:
 * so every change asks, one new item too.
 */
async function asksFirst(vaultRoot, surfaceId, ctx) {
  return (await readBoardAsk(vaultRoot, surfaceId, ctx)) !== 'never'
}

const openWords = (name) => `Board "${name}" is open in an A6 window, so it is changed from there. Ask the person to switch to it.`
const cannotTellWords = (name) => `A6 cannot tell whether board "${name}" is open in a window, so it was not changed. Ask the person to switch to it.`
// No <angle brackets>: the loop strips them from an error as if they were HTML.
const unknownWords = (name) => `There is no board "${name}". Board ids look like home, daily-2026-01-31 or project-my-plan: canvas_bash lists them.`

const notChanged = (error) => ({ error, confirmed: false, applied: 0 })

/** The other board a change_board call names, or null when it means the turn's own board. */
export function otherBoardNamed(toolCall, surfaceId) {
  if (toolCall.name !== 'change_board') return null
  const name = String(toolCall.arguments?.board ?? '').trim()
  return name && name !== surfaceId ? name : null
}

/** The turn's writer, with the card naming the board it is about. */
function cardWriter(sse, { surfaceId, title }) {
  return {
    write: (event) => sse.write(event?.type === 'approval_request' ? { ...event, board: { id: surfaceId, title } } : event),
  }
}

/**
 * The whole call as one list, for the card's count. A call can write more than
 * once (each text edit is its own write): an item that only has its text
 * edited counts as one changed item.
 */
function wholeChange({ goal, operations, textEdits }) {
  const inList = new Set(operations.flatMap(({ params = {} }) => [params.id, params.config?.id, ...(params.targets || [])]).map(String))
  const textOnly = [...new Set(textEdits.map((edit) => String(edit.id)))].filter((id) => !inList.has(id))
  return { goal, operations: [...operations, ...textOnly.map((id) => ({ actionType: 'update', params: { id } }))] }
}

/**
 * Sees the whole change before its first write (change_board calls
 * `beforeChange`). A list the board can never take is refused before the
 * card, so nobody approves something that is then refused. Then the person is
 * asked once, for everything the call will write.
 */
function askingOnce(clientBridge, { asks, storeState, sse, signal, onAsk }) {
  const bridge = Object.create(clientBridge)
  bridge.beforeChange = async (change) => {
    const refused = clientBridge.refuse(change)
    if (refused || !asks) return refused
    const summary = summarizeBatch(wholeChange(change), storeState)
    onAsk()
    const outcome = await requestApproval({ sseWriter: sse, summary, signal })
    return outcome === 'approved' ? null : declinedBatch(summary, outcome)
  }
  return bridge
}

/** The card can wait for minutes, so whether a window shows the board is checked again at the write. */
function writeOnlyWhileClosed(clientBridge, isOpen, name) {
  const bridge = Object.create(clientBridge)
  bridge.applyCanvasBatch = async (batch) => (isOpen() ? buildFailedBatchResult(openWords(name)) : clientBridge.applyCanvasBatch(batch))
  return bridge
}

/** Run a change_board call on the board `name`. `sse`, `signal` and `onAsk` are the turn's. */
export async function changeOtherBoard(name, { board: _name, ...toolArgs }, { vaultRoot, ctx, sse, signal, onAsk }) {
  const links = ctx.mcp?.links
  if (!links) return notChanged(cannotTellWords(name))
  const isOpen = () => Boolean(links.pick(name))
  if (isOpen()) return notChanged(openWords(name))
  const answer = await withClosedBoard(vaultRoot, name, ctx, async (board) => {
    const asks = await asksFirst(vaultRoot, board.surfaceId, ctx)
    const asking = { asks, storeState: board.storeState, sse: cardWriter(sse, board), signal, onAsk }
    return changeClosedBoard(toolArgs, board, {
      clientBridge: askingOnce(writeOnlyWhileClosed(board.clientBridge, isOpen, name), asking),
      // Asked once above, for the whole call; the open board's rule does not apply.
      rule: 'none',
      events: ctx.events,
    })
  })
  return answer || notChanged(unknownWords(name))
}
