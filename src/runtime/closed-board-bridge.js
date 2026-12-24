/**
 * What a board tool needs to work on a board that no window shows: the board
 * as its file holds it, and a bridge whose batches go to that file
 * (closed-board-write.js) instead of to a window.
 *
 * The bridge has only `applyCanvasBatch`. There is no window to select in, move
 * the view of, measure or draw, and the tool says so where it finds no such
 * method. A list that deletes is refused whole: nobody is there to approve
 * it. A diagram is not drawn here: the file marks it, and the window that next
 * opens the board draws it (`board.leftToDraw` tells the answer there are some).
 */
import { parseProductCanvasId, productProjectSlug } from '../lib/canvas-id.js'
import { loadCanvas, productCanvasId } from '../storage/store.js'
import { boardDisplayTitle } from './board-title.js'
import { resolveApproval } from './bulk-approval.js'
import { finalizeBatchResult } from './client-bridge.js'
import { buildFailedBatchResult } from './client-bridge-dispatch.js'
import { applyBatchToClosedBoard } from './closed-board-write.js'
import { buildStoreState } from './store-state.js'

/** The last call on each closed board. The next one waits for it. */
const lastCall = new Map()

function inTurn(key, work) {
  const run = (lastCall.get(key) || Promise.resolve()).then(work)
  lastCall.set(key, run.catch(() => {}))
  return run
}

/**
 * The board an id names, or null when it is not a board id exactly as A6 writes
 * it. Another spelling reaches the same file, but may be open under its real id.
 */
function boardNamed(name) {
  if (typeof name !== 'string') return null
  const surfaceId = name.trim()
  const { kind, id: rawId } = parseProductCanvasId(surfaceId)
  const id = kind === 'project' ? productProjectSlug(rawId) : rawId
  return surfaceId && productCanvasId(kind, id) === surfaceId ? { kind, id, surfaceId } : null
}

/** Nobody can answer a card on a closed board, so each one is answered no at once. Em's turn brings its own writer (em-other-board.js). */
const noOneToAsk = {
  write(event) {
    if (event?.type === 'approval_request') resolveApproval(event.approvalId, false)
  },
  end() {},
}

/** True for a step that deletes what the person has on the board: a delete, or a mind map branch taken away. */
function deletesItems(step) {
  if (step?.actionType === 'mindmap') return step.params?.action === 'confirm_delete'
  return step?.actionType === 'manipulate' && step.params?.operation === 'delete'
}

/** What a list asks for that only an open board can do, in words, or null. */
function needsAnOpenBoard(batch) {
  const operations = Array.isArray(batch?.operations) ? batch.operations : []
  return operations.some(deletesItems) ? 'nothing on it can be deleted' : null
}

function openFile(vaultRoot, { kind, id, surfaceId }, loaded, ctx) {
  const { shapes, currentPageId, pages } = loaded.document
  const storeState = buildStoreState({ shapes, currentPageId, pages })
  const title = boardDisplayTitle(kind, loaded.document.title, kind === 'daily' ? id : undefined)
  const board = { surfaceId, title, storeState, sse: noOneToAsk, saved: false, leftToDraw: 0 }
  let file = loaded

  async function writeBatch(batch) {
    const written = await applyBatchToClosedBoard(vaultRoot, { kind, id, batch, loaded: file }, ctx)
    if (written.saved) {
      // The next batch of the call starts from what this one saved.
      file = { ...file, rev: written.rev, contentRev: written.contentRev, document: { ...file.document, shapes: written.shapes } }
      storeState.shapes = buildStoreState({ shapes: written.shapes }).shapes
      board.saved = true
      board.leftToDraw += written.leftToDraw.length
    }
    return written.answer
  }

  /** The answer to a list this board can never take, or null. Writes nothing, so a caller can check before it asks anyone. */
  function refuse(batch) {
    const refused = needsAnOpenBoard(batch)
    return refused ? buildFailedBatchResult(`board "${surfaceId}" is not open in A6, so ${refused}. Open the board in A6 and try again`) : null
  }

  board.clientBridge = {
    refuse,
    // The tool leaves undo out of its receipt: no undo list holds a change to a file.
    keepsUndo: false,
    async applyCanvasBatch(batch) {
      const refused = refuse(batch)
      if (refused) return refused
      try {
        return finalizeBatchResult(await writeBatch(batch), {}, Array.isArray(batch?.operations) ? batch.operations.length : 0)
      } catch (error) {
        return buildFailedBatchResult(error?.code === 'STALE_REV'
          ? `board "${surfaceId}" changed while this was being applied, so this was not written. Try again`
          : error?.message || 'the board file could not be written')
      }
    },
  }
  return board
}

/**
 * Run `work` on the board file `name` stands for, after any earlier call on the
 * same board: the writer's own lock covers only its save. Returns null, without
 * running it, when there is no such file.
 */
export async function withClosedBoard(vaultRoot, name, ctx, work) {
  const named = boardNamed(name)
  if (!named) return null
  return inTurn(`${vaultRoot} ${named.surfaceId}`, async () => {
    const loaded = await loadCanvas(vaultRoot, named.kind, named.id, ctx)
    return loaded ? work(openFile(vaultRoot, named, loaded, ctx)) : null
  })
}
