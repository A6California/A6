/**
 * The board's journal by its fixed name, for Em's tools.
 *
 * Every board has room for one journal, a document kept off the canvas
 * (src/canvas-engine/utils/writtenShapes.js). It is made the first time it is
 * needed, so until then there is no id to give. `journal` stands for it: the
 * tools read it as the journal's id once there is one, and the first write to
 * it starts the journal. The board engine makes it (applyJournal in
 * boardEngine.js), the same document the Notes pane makes.
 */
import { JOURNAL_TITLE, findJournal } from '../../../src/canvas-engine/utils/writtenShapes.js'
import { isNotesBoardId, readBoardNotes } from '../../../src/vault/board-notes.js'
import { commitBoardStep } from './boardStep.js'

export const JOURNAL_TARGET = 'journal'

/** The id a tool's target stands for: the journal's own id for `journal`, any other id as given. */
export function targetId(shapes, id) {
  if (id !== JOURNAL_TARGET || shapes?.[id]) return id
  return findJournal(shapes)?.id || id
}

/** True when the target is the journal of a board that has none yet. */
export const isUnstartedJournal = (shapes, id) => id === JOURNAL_TARGET && targetId(shapes, id) === id && !shapes?.[id]

/** The board step that adds `html` to the journal, and starts it when the board has none. */
export const journalStep = (id, html) => ({
  id,
  actionType: 'create',
  params: { type: 'document', config: { journal: true, content: html } },
})

/** The journals a list of steps started, from the board's lines: their ids. */
export const startedJournalIds = (lines) => (lines || []).filter((line) => line?.success && line.journal?.started).map((line) => line.journal.id)

/** What Em is told when her write started it, so she can say so. */
export const startedJournalWords = (id) => `Started this board's journal ("${JOURNAL_TITLE}", document ${id}, kept off the canvas) and wrote this in it.`

/** Write `html` as the journal's first words, for a tool that edits one item. */
export async function startJournal(ctx, html) {
  const { line, error } = await commitBoardStep(ctx, journalStep('start-journal', html), { goal: 'Em board journal', label: 'Board journal' })
  if (error) return { ok: false, landed: false, reason: error, shapeId: JOURNAL_TARGET, confirmed: false, error }
  const { id, started } = line.journal
  return {
    updated: id,
    mode: 'append',
    confirmed: true,
    preview: html.slice(0, 200),
    ...(started ? { createdIds: [id], note: startedJournalWords(id) } : {}),
  }
}

/** The board's older notes (notes/<board>.md), which go into the journal when it starts. '' when it has none. */
async function olderNotes({ vaultRoot, surfaceId } = {}) {
  if (!vaultRoot || !isNotesBoardId(surfaceId)) return ''
  return (await readBoardNotes(vaultRoot, surfaceId)).content.trim()
}

/** What reading the journal answers before it exists: a plain empty document, never a failure. */
export async function readUnstartedJournal(ctx) {
  const content = await olderNotes(ctx)
  return {
    type: 'document',
    title: JOURNAL_TITLE,
    started: false,
    totalChars: content.length,
    content,
    note: content
      ? 'This board has no journal yet. These are its older notes: they go into the journal when it is started, the first time it is written to.'
      : 'This board has no journal yet, so it is empty. It is started the first time it is written to.',
  }
}
