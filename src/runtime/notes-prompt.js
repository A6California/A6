/**
 * Em and the Notes pane (src/services/notesPane.js).
 *
 * The pane opens the board's written shapes and edits them in place, so Em
 * reads and changes them with the shape tools. The board journal is a
 * document kept off the canvas, outside the scene graph, so its id and text
 * come in here. A board has none until it is first written to; then this says
 * so, and how Em writes to it (server/agent-v2/tools/boardJournal.js).
 */
import { findJournal, isHiddenShape, shapePlain, shapeTitle } from '../canvas-engine/utils/writtenShapes.js'

export const NOTES_PROMPT_CHARS = 4_000

const PANE_LINE = {
  edit_shape_content: 'A pane beside the canvas opens the board\'s docs, cards, stickies and text and edits them in place. Read what it holds with read_shape_content and change it with edit_shape_content on the shape id; `append` adds to the end.',
  change_board: 'A pane beside the canvas opens the board\'s docs, cards, stickies and text and edits them in place. Read what it holds with read_shape_content and change it with a `change_board` update on the shape id; `append` adds to the end. This works whether the shape is on the canvas or kept off it.',
}

/** The tool that edits a shape's text for a profile's tool list (null: every tool). Lean profiles have change_board only. */
export function notesChangeTool(tools) {
  return Array.isArray(tools) && !tools.includes('edit_shape_content') ? 'change_board' : 'edit_shape_content'
}

const NAMES_WORDS = ' "Notes", "my notes" and "the notepad" mean it.'
// People name it loosely ("our main canvas journal", "the board notes"): one journal per board, so any of these is this one.
const ANY_JOURNAL_NAME = 'Any name with "journal" in it (the journal, the board journal, the canvas journal, our main journal) means this document, unless the person names another item on the board by its own title.'

const START_LINE = {
  edit_shape_content: 'To start it, write to it with edit_shape_content and `append`, on the shape id `journal`.',
  change_board: 'To start it, write to it with a `change_board` update and `append`, on the id `journal`.',
}

/** The journal's lines before there is one: that it is not started, the names that mean it, and how a write starts it. */
function unstartedJournalLines(open, changeTool) {
  return [
    `Board journal: this board has no journal yet. It is started the first time it is written to, as a document kept off the canvas. It is the person's running notes for this board.${open ? '' : NAMES_WORDS}`,
    `${ANY_JOURNAL_NAME} ${START_LINE[changeTool] || START_LINE.edit_shape_content}`,
  ]
}

/** The journal's lines: its id, where it is, the names that mean it, and its text. */
function journalLines(journal, open) {
  const where = isHiddenShape(journal) ? 'kept off the canvas' : 'pinned on the canvas'
  const openIsJournal = open?.id === journal.id
  const names = open && !openIsJournal ? '' : NAMES_WORDS
  const lines = [
    `Board journal: document id ${journal.id}, ${where}${openIsJournal ? ', and open in the pane now' : ''}. It is the person's running notes for this board.${names}`,
    `${ANY_JOURNAL_NAME} Write to it by its id; there is no other journal to open.`,
  ]
  const text = shapePlain(journal)
  if (!text) lines.push('The journal is empty.')
  else if (text.length > NOTES_PROMPT_CHARS) {
    lines.push(`Journal (first ${NOTES_PROMPT_CHARS} of ${text.length} characters; read_shape_content shows the rest):`, '<journal>', text.slice(0, NOTES_PROMPT_CHARS), '</journal>')
  } else {
    lines.push('Journal:', '<journal>', text, '</journal>')
  }
  return lines
}

const openLine = (open) => `Open in the pane now: "${shapeTitle(open)}" (${open.type}, id ${open.id}). "This", "what I'm looking at" and "my notes" mean this shape.`

/** The journal and the shape the pane has open, each null when there is none. */
function notesOnBoard(shapes, notes) {
  return {
    journal: shapes[notes?.journalId] || findJournal(shapes),
    open: (notes?.open && shapes[notes.openId]) || null,
  }
}

/**
 * The `## Notes pane` block for the system prompt; '' when the window has no Notes pane (it sends no
 * `notes`) and the board has no journal either.
 * `changeTool` names the tool that edits a shape's text on this profile (notesChangeTool).
 */
export function formatNotesPrompt(storeState, notes = null, { changeTool = 'edit_shape_content' } = {}) {
  if (!storeState?.shapes) return ''
  const { journal, open } = notesOnBoard(storeState.shapes, notes)
  if (!journal && !notes) return ''

  const lines = ['## Notes pane', PANE_LINE[changeTool] || PANE_LINE.edit_shape_content]
  if (open) lines.push(openLine(open))
  lines.push(...(journal ? journalLines(journal, open) : unstartedJournalLines(open, changeTool)))
  return lines.join('\n')
}
