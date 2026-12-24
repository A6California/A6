/**
 * Em writes to a board's journal before anyone has opened the Notes pane.
 *
 * A board has no journal until it is first needed. Em's tools take the id
 * `journal` for it, and her first write starts it: the same hidden document
 * the Notes pane makes, one per board. Her tools, the bridge, the window's
 * code and the pane's store are all the real ones here.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bridgeOnBoard, seedBoard } from './support/bridgeOnBoard.js'
import { rmTempRoot, tempCtx } from './helpers.js'
import { handler as changeBoard } from '../server/agent-v2/tools/changeBoard.js'
import { handler as editShapeContent } from '../server/agent-v2/tools/editShapeContent.js'
import { handler as readShapeContent } from '../server/agent-v2/tools/readShapeContent.js'
import { handler as observeCanvas } from '../server/agent-v2/tools/observeCanvas.js'
import { buildEditResult } from '../server/agent-v2/scene/editResult.js'
import { history } from '../src/canvas-engine/core/history.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { HIDDEN_PAGE_ID, JOURNAL_KIND, findJournal, isJournal } from '../src/canvas-engine/utils/writtenShapes.js'
import { initVault } from '../src/commands/init.js'
import { needsApproval, summarizeBatch } from '../src/runtime/bulk-approval.js'
import { withClosedBoard } from '../src/runtime/closed-board-bridge.js'
import { changeClosedBoard } from '../src/runtime/closed-board-change.js'
import { formatNotesPrompt } from '../src/runtime/notes-prompt.js'
import { ensureJournal, useNotesPane } from '../src/services/notesPane.js'
import { createProjectBoard, loadCanvas } from '../src/storage/store.js'

const BOARD = 'project-trip'
const NOTE = { id: 'n1', type: 'note', pageId: 'page-1', x: 300, y: 100, w: 240, h: 240, props: { content: 'Budget' } }
const HELLO = { goal: 'Journal', changes: [{ op: 'update', id: 'journal', append: 'hello' }] }

const shapesNow = () => useCanvasStore.getState().shapes
const journals = () => Object.values(shapesNow()).filter(isJournal)
const answersNotes = (content) => vi.fn(async () => ({ ok: true, json: async () => ({ board: BOARD, content }) }))

function em() {
  const { bridge, copy, answers } = bridgeOnBoard()
  return { ctx: { clientBridge: bridge, getStoreState: () => copy }, copy, answers }
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.stubGlobal('window', { innerWidth: 1200, innerHeight: 800 })
  vi.stubGlobal('fetch', answersNotes(''))
  seedBoard([NOTE])
  useNotesPane.setState({ open: false, side: 'right', focus: false, target: 'journal', board: BOARD })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('what Em is told about a journal that is not started', () => {
  const closed = { open: false, openId: null, journalId: null }

  it('says there is none yet, which names mean it, and how to start it', () => {
    expect(formatNotesPrompt({ shapes: { n1: NOTE } }, closed, { changeTool: 'change_board' }).split('\n').slice(2)).toEqual([
      'Board journal: this board has no journal yet. It is started the first time it is written to, as a document kept off the canvas. It is the person\'s running notes for this board. "Notes", "my notes" and "the notepad" mean it.',
      'Any name with "journal" in it (the journal, the board journal, the canvas journal, our main journal) means this document, unless the person names another item on the board by its own title. To start it, write to it with a `change_board` update and `append`, on the id `journal`.',
    ])
    expect(formatNotesPrompt({ shapes: {} }, closed)).toContain('with edit_shape_content and `append`, on the shape id `journal`')
  })

  it('leaves "my notes" to the shape the pane has open', () => {
    const open = formatNotesPrompt({ shapes: { n1: NOTE } }, { open: true, openId: 'n1', journalId: null })
    expect(open).toContain('this board has no journal yet')
    expect(open).not.toContain('"the notepad" mean it')
  })

  it('says nothing where the window has no Notes pane', () => {
    expect(formatNotesPrompt({ shapes: {} }, null)).toBe('')
  })
})

describe('Em writes to a journal that is not started', () => {
  it('makes the document the Notes pane would have made, field for field', async () => {
    const paneId = await ensureJournal(BOARD)
    const fromPane = structuredClone(shapesNow()[paneId])
    seedBoard([NOTE])

    const answer = await changeBoard(HELLO, em().ctx)
    const [fromEm] = journals()
    expect(fromEm).toEqual({ ...fromPane, id: fromEm.id, props: { ...fromPane.props, content: '<p>hello</p>' } })
    expect(fromEm).toMatchObject({ pageId: HIDDEN_PAGE_ID, meta: { a6Kind: JOURNAL_KIND } })
    expect(answer).toMatchObject({ confirmed: true, applied: 1, requested: 1, createdIds: [fromEm.id] })
    expect(answer.summary).toBe(`1 updated. One undo step. Started this board's journal ("Board journal", document ${fromEm.id}, kept off the canvas) and wrote this in it.`)
  })

  it('adds the next write to the same journal, by `journal` or by its id', async () => {
    const { ctx, copy } = em()
    const { createdIds: [id] } = await changeBoard(HELLO, ctx)
    expect(findJournal(copy.shapes)?.id).toBe(id)
    const second = await changeBoard({ changes: [{ op: 'update', id: 'journal', append: '- [ ] flights' }] }, ctx)
    await changeBoard({ changes: [{ op: 'update', id, append: 'bye' }] }, ctx)
    expect(second.summary).not.toContain('Started')
    expect(journals()).toHaveLength(1)
    expect(journals()[0].props.content).toMatch(/^<p>hello<\/p><ul data-type="taskList">.*flights.*<p>bye<\/p>$/)
  })

  it('takes two writes in one list as one journal and one undo step', async () => {
    await changeBoard({ changes: [...HELLO.changes, { op: 'update', id: 'journal', append: 'again' }] }, em().ctx)
    expect(journals().map((shape) => shape.props.content)).toEqual(['<p>hello</p><p>again</p>'])
    history.undo()
    expect(Object.keys(shapesNow())).toEqual(['n1'])
  })

  it('brings the board\'s older notes along, before her words', async () => {
    vi.stubGlobal('fetch', answersNotes('# Trip'))
    await changeBoard(HELLO, em().ctx)
    expect(journals()[0].props.content).toBe('<h1>Trip</h1><p>hello</p>')
  })

  it('changes nothing when the older notes cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    const answer = await changeBoard({ changes: [...HELLO.changes, { op: 'create', type: 'note', text: 'x' }] }, em().ctx)
    expect(answer).toMatchObject({ confirmed: false, applied: 0 })
    expect(answer.error).toContain('the board journal could not be started just now')
    expect(Object.keys(shapesNow())).toEqual(['n1'])
  })

  it('changes nothing when another board opens while it starts', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      useNotesPane.setState({ board: 'project-other' })
      return { ok: true, json: async () => ({ content: '' }) }
    }))
    expect((await changeBoard(HELLO, em().ctx)).confirmed).toBe(false)
    expect(journals()).toHaveLength(0)
  })

  it('refuses a write with no words, or with a look, and says what to send', async () => {
    const { ctx } = em()
    for (const change of [{ op: 'update', id: 'journal' }, { op: 'update', id: 'journal', append: 'a', color: 'blue' }]) {
      expect((await changeBoard({ changes: [change] }, ctx)).error).toContain('this board has no journal yet, and it starts with words: give only append')
    }
    expect(journals()).toHaveLength(0)
  })

  it('works the same through edit_shape_content', async () => {
    const { ctx } = em()
    expect((await editShapeContent({ shapeId: 'journal', edits: [{ search: 'a', replace: 'b' }] }, ctx)).error).toContain('no journal yet')
    const first = await editShapeContent({ shapeId: 'journal', append: 'hello' }, ctx)
    const [journal] = journals()
    expect(first).toMatchObject({ updated: journal.id, confirmed: true, createdIds: [journal.id], note: expect.stringContaining('Started this board\'s journal') })
    expect(await editShapeContent({ shapeId: 'journal', append: 'bye' }, ctx)).toMatchObject({ updated: journal.id, mode: 'append' })
    expect(journals().map((shape) => shape.props.content)).toEqual(['<p>hello</p><p>bye</p>'])
  })

  it('leaves an item whose own id is journal alone', async () => {
    seedBoard([{ ...NOTE, id: 'journal' }])
    await changeBoard(HELLO, em().ctx)
    expect(journals()).toHaveLength(0)
    expect(shapesNow().journal.props.content).toContain('hello')
  })

  it('reports no problem with the items the hidden journal happens to lie over', async () => {
    const { ctx, copy } = em()
    const before = structuredClone(copy.shapes)
    const receipt = await changeBoard(HELLO, ctx)
    expect(buildEditResult({ before, after: copy.shapes, receipt }).problems).toBeUndefined()
  })
})

describe('one journal per board', () => {
  it('the pane opened afterwards shows hers and makes no second', async () => {
    const { createdIds: [id] } = await changeBoard(HELLO, em().ctx)
    expect(await ensureJournal(BOARD)).toBe(id)
    expect(journals()).toHaveLength(1)
  })

  it.each([['Em first', true], ['the pane first', false]])('both at the same moment end with one, %s', async (_name, emFirst) => {
    const { ctx } = em()
    const starts = [() => changeBoard(HELLO, ctx), () => ensureJournal(BOARD)]
    const [a, b] = await Promise.all((emFirst ? starts : starts.reverse()).map((start) => start()))
    expect((emFirst ? a : b).confirmed).toBe(true)
    expect(journals()).toHaveLength(1)
    expect(journals()[0].props.content).toBe('<p>hello</p>')
  })

  it('goes with one undo, comes back with one redo', async () => {
    await changeBoard(HELLO, em().ctx)
    history.undo()
    expect(journals()).toHaveLength(0)
    expect(history.canUndo()).toBe(false)
    history.redo()
    expect(journals().map((shape) => shape.props.content)).toEqual(['<p>hello</p>'])
  })

  it('a redo joins the journal the pane made after the undo, and keeps what was written there', async () => {
    await changeBoard(HELLO, em().ctx)
    history.undo()
    const paneId = await ensureJournal(BOARD)
    useCanvasStore.getState().updateShape(paneId, { props: { content: '<p>mine</p>' } })
    history.redo()
    expect(journals().map((shape) => shape.props.content)).toEqual(['<p>hello</p><p>mine</p>'])
  })
})

describe('a redo of another change', () => {
  it('leaves a copy the person made of a pinned journal alone', async () => {
    const paneId = await ensureJournal(BOARD)
    useCanvasStore.getState().addShape({ ...structuredClone(shapesNow()[paneId]), id: 'copy', pageId: 'page-1' })
    await changeBoard({ changes: [{ op: 'move', id: 'n1', dx: 50, dy: 0 }] }, em().ctx)
    history.undo()
    history.redo()
    expect(journals()).toHaveLength(2)
  })
})

describe('asking and reading', () => {
  it('does not ask under any rule: it is a new item', async () => {
    const sent = []
    const ctx = { getStoreState: () => ({ shapes: { n1: NOTE } }), clientBridge: { applyCanvasBatch: async (batch) => { sent.push(batch); return {} } } }
    await changeBoard(HELLO, ctx)
    const summary = summarizeBatch(sent[0], { shapes: { n1: NOTE } })
    expect(summary).toMatchObject({ total: 0, counts: { create: 1, update: 0 }, labels: ['hello'] })
    expect(['bulk', 'deletes', 'none'].map((rule) => needsApproval(summary, rule))).toEqual([false, false, false])
  })

  it('reads as empty and not started, and as itself once there', async () => {
    const { ctx } = em()
    const empty = { started: false, content: '', note: expect.stringContaining('no journal yet, so it is empty') }
    expect(await readShapeContent({ shapeId: 'journal' }, ctx)).toMatchObject({ shapeId: 'journal', ...empty })
    expect((await observeCanvas({ shapeIds: ['n1', 'journal'] }, ctx)).items).toEqual([expect.objectContaining({ id: 'n1' }), expect.objectContaining({ id: 'journal', ...empty })])
    expect(journals()).toHaveLength(0)
    const { createdIds: [id] } = await changeBoard(HELLO, ctx)
    expect(await readShapeContent({ shapeId: 'journal' }, ctx)).toMatchObject({ shapeId: id, content: '<p>hello</p>' })
    expect((await observeCanvas({ shapeIds: ['journal'] }, ctx)).items[0]).toMatchObject({ id, content: 'hello', where: 'kept off the canvas' })
  })
})

describe('a board that is not open', () => {
  let t
  beforeEach(async () => {
    t = await tempCtx()
    await initVault(t.vault, t.ctx)
    await createProjectBoard(t.vault, { title: 'Trip' }, t.ctx)
  })
  afterEach(() => rmTempRoot(t.root))

  const change = (args) => withClosedBoard(t.vault, BOARD, t.ctx, (board) => changeClosedBoard(args, board, { rule: 'deletes' }))
  const inFile = async () => Object.values((await loadCanvas(t.vault, 'project', 'trip', t.ctx)).document.shapes).filter(isJournal)

  it('starts the journal in the file, with its older notes, and adds to the same one next time', async () => {
    await mkdir(join(t.vault, 'notes'), { recursive: true })
    await writeFile(join(t.vault, 'notes', `${BOARD}.md`), '# Old\n', 'utf8')
    const first = await change(HELLO)
    expect(first).toMatchObject({ confirmed: true, summary: expect.stringContaining('Started this board\'s journal') })
    expect(first.summary).not.toContain('undo')
    await change({ changes: [{ op: 'update', id: 'journal', append: 'bye' }] })
    const [journal, ...more] = await inFile()
    expect(more).toEqual([])
    expect(journal).toMatchObject({ id: first.createdIds[0], type: 'document', pageId: HIDDEN_PAGE_ID, w: 440, h: 600, props: { title: 'Board journal', content: '<h1>Old</h1><p>hello</p><p>bye</p>', fontFamily: 'sans' } })
  })

  it('reads its older notes before it is started', async () => {
    await mkdir(join(t.vault, 'notes'), { recursive: true })
    await writeFile(join(t.vault, 'notes', `${BOARD}.md`), '# Old\n', 'utf8')
    const read = await readShapeContent({ shapeId: 'journal' }, { vaultRoot: t.vault, surfaceId: BOARD, getStoreState: () => ({ shapes: {} }) })
    expect(read).toMatchObject({ started: false, content: '# Old', note: expect.stringContaining('older notes') })
    expect(await inFile()).toEqual([])
  })
})
