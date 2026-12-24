/**
 * change_board over MCP on a named board that no window shows: it adds and
 * changes items in the board's file, and refuses what a person must approve.
 */
import { readFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { resolvePendingAction } from '../src/runtime/action-registry.js'
import { resolveApproval } from '../src/runtime/bulk-approval.js'
import { createBoardLinks } from '../src/runtime/mcp-boards.js'
import { createMcpTools } from '../src/runtime/mcp.js'
import { startServer } from '../src/runtime/serve.js'
import { createProjectBoard, loadCanvas, saveCanvas } from '../src/storage/store.js'
import { rmTempRoot, tempCtx } from './helpers.js'

// The real store. A test can set `afterLoad` to act once the test's board has been read.
const gate = vi.hoisted(() => ({ afterLoad: null }))
vi.mock('../src/storage/store.js', async (importOriginal) => {
  const store = await importOriginal()
  return {
    ...store,
    loadCanvas: async (...args) => {
      const file = await store.loadCanvas(...args)
      if (gate.afterLoad && args[2] === FILE.id) await gate.afterLoad()
      return file
    },
  }
})

const FILE = { kind: 'project', id: 'shared-plan' }
const BOARD = 'project-shared-plan'
const NOT_OPEN = `Board "${BOARD}" is not open in A6. Call list_boards to see open boards.`

const note = (id, content, x) => ({
  id, type: 'note', pageId: 'page-1', parentId: null, x, y: 0, w: 240, h: 240, rotation: 0, locked: false, zIndex: 1, props: { content }, meta: {},
})
const NOTES = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`n${i}`, note(`n${i}`, `Note ${i}`, i * 300)]))
const addNote = (text) => ({ op: 'create', type: 'note', text })
const recolourAll = Object.keys(NOTES).map((id) => ({ op: 'update', id, color: 'blue' }))

describe('change_board on a board no window shows', () => {
  const clean = []
  let vault
  let ctx
  let links
  let events

  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    vault = t.vault
    ctx = t.ctx
    links = createBoardLinks()
    events = { emit: vi.fn() }
    await initVault(vault, ctx)
    await createProjectBoard(vault, { title: 'Shared plan' }, ctx)
    await saveShapes(NOTES)
  })

  afterEach(async () => {
    gate.afterLoad = null
    vi.restoreAllMocks()
    for (const fn of clean.splice(0).reverse()) await fn()
  })

  const fileNow = () => loadCanvas(vault, FILE.kind, FILE.id, ctx)
  const shapesNow = async () => (await fileNow()).document.shapes
  const bytesNow = async () => readFile((await fileNow()).path, 'utf8')
  const texts = (shapes) => Object.values(shapes).map((shape) => shape.props?.content)

  async function saveShapes(shapes) {
    const file = await fileNow()
    await saveCanvas(vault, { ...FILE, snapshot: { ...file.document, shapes: { ...file.document.shapes, ...shapes } }, expectedRev: file.contentRev }, ctx)
  }

  async function call(name, args, options = {}) {
    const answer = await createMcpTools({ links, events, vaultRoot: vault, ctx, actionTimeoutMs: 1000, ...options }).call(name, args)
    const text = answer.content[0].text
    return { isError: answer.isError, text, body: text.startsWith('{') ? JSON.parse(text) : null }
  }
  const change = (changes, options) => call('change_board', { board: BOARD, changes }, options)

  it('leaves locked items alone and tells the agent which', async () => {
    await saveShapes({ n1: { ...NOTES.n1, locked: true } })
    const some = await change([{ op: 'move', ids: ['n0', 'n1'], dx: 0, dy: 50 }])
    expect(some.isError).toBe(false)
    expect(some.body.summary).toBe('1 moved. Left alone because locked: n1 note "Note 1". Nothing to fix or send again; the person can unlock it.')
    expect(some.body.locked).toEqual(['n1 note "Note 1"'])

    const all = await change([{ op: 'move', id: 'n1', dx: 0, dy: 50 }])
    expect(all.isError).toBe(true)
    expect(all.body.error).toBe('Nothing was changed. Left alone because locked: n1 note "Note 1". Nothing to fix or send again; the person can unlock it.')
    const now = await shapesNow()
    expect([now.n0.y, now.n1.y]).toEqual([50, 0])
  })

  it('adds an item to the file and answers with the board read back', async () => {
    const { isError, body } = await change([addNote('From an agent')])

    expect(isError).toBe(false)
    const made = (await shapesNow())[body.createdIds[0]]
    expect(made.props.content).toContain('From an agent')
    expect(body).toMatchObject({ board: BOARD, confirmed: true, applied: 1 })
    expect(body.result.items).toEqual([expect.objectContaining({ id: made.id, text: 'From an agent', x: Math.round(made.x), y: Math.round(made.y) })])
    expect(body.boardNotOpen).toBe('The board was not open, so there is no undo, nothing was drawn or measured, and text sizes are estimates.')
    expect(events.emit.mock.calls).toEqual([[{ type: 'board_saved', surfaceId: BOARD }]])
  })

  it('works through the runtime\'s own MCP endpoint', async () => {
    const started = await startServer(vault, { ...ctx, skipVite: true, port: 0, jobRunner: false })
    clean.push(() => started.close())
    const res = await fetch(`http://127.0.0.1:${started.port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'change_board', arguments: { board: BOARD, changes: [addNote('Over HTTP')] } } }),
    })
    expect((await res.json()).result.isError).toBe(false)
    expect(texts(await shapesNow()).join()).toContain('Over HTTP')
  })

  it('lets a later change use what an earlier one made, also across the two writes a text edit takes', async () => {
    const { isError, body } = await change([
      { ...addNote('Start'), ref: 'a' },
      { ...addNote('Finish'), ref: 'b' },
      { op: 'connect', from: 'a', to: 'b' },
      { op: 'update', id: 'n1', text: 'Fresh words' },
      { op: 'update', id: 'n1', append: 'and more' },
    ])

    expect(body.errors).toBeUndefined()
    expect(isError).toBe(false)
    const shapes = await shapesNow()
    const arrow = Object.values(shapes).find((shape) => shape.type === 'arrow')
    const idOf = (ref) => body.created.find((item) => item.ref === ref).id
    expect(JSON.stringify(arrow)).toContain(idOf('a'))
    expect(JSON.stringify(arrow)).toContain(idOf('b'))
    expect(JSON.stringify(shapes.n1.props)).toContain('Fresh words')
    expect(JSON.stringify(shapes.n1.props)).toContain('and more')
  })

  it('saves a diagram with its code and a mark to draw it when the board opens, and says so', async () => {
    const { isError, body } = await change([addNote('With a diagram'), { op: 'create', type: 'mermaid', source: 'flowchart LR\n  A --> B' }])
    expect(isError).toBe(false)
    expect(body.confirmed).toBe(true)
    expect(body.boardNotOpen).toBe('The board was not open, so there is no undo, nothing was drawn or measured, and text sizes are estimates. A diagram is drawn when the board is next opened: a mistake in its code shows only then.')
    const diagram = Object.values(await shapesNow()).find((shape) => shape.type === 'computed')
    expect(diagram.props).toMatchObject({ source: 'flowchart LR\n  A --> B', lastGoodOutput: '' })
    expect(diagram.meta.computed.drawWhenShown).toEqual({ fit: true })
    expect(texts(await shapesNow()).join()).toContain('With a diagram')

    // A change with no diagram in it does not speak of one.
    const plain = await change([addNote('No diagram')])
    expect(plain.body.boardNotOpen).not.toMatch(/diagram/)
  })

  it('does not speak of undo steps, since the file keeps none', async () => {
    const board = await change([addNote('No undo here')])
    expect(board.body.summary).toBe('1 created.')
    const text = await change([{ op: 'update', id: 'n1', append: 'and more' }])
    expect(text.body.summary).not.toMatch(/undo/i)
  })

  it('says a view cannot be moved, and still adds the item', async () => {
    const { body } = await change([{ ...addNote('Look here'), ref: 'a' }, { op: 'show', ids: ['a'] }])
    expect(body).toMatchObject({ confirmed: false, applied: 1, errors: [expect.stringContaining('the board cannot move the view from here')] })
    expect((await shapesNow())[body.createdIds[0]]).toBeTruthy()
  })

  it('refuses a delete, and everything sent with it', async () => {
    const before = await bytesNow()
    const { isError, body } = await change([addNote('With a delete'), { op: 'delete', ids: ['n1'] }])
    expect(isError).toBe(true)
    expect(body.error).toBe(`Nothing was changed: the board did not take the list (board "${BOARD}" is not open in A6, so nothing on it can be deleted. Open the board in A6 and try again).`)
    expect(await bytesNow()).toBe(before)
    expect(events.emit).not.toHaveBeenCalled()
  })

  const NOBODY = `Board "${BOARD}" is not open in A6, so nobody can approve this change there. Open the board in A6 and try again.`

  it('refuses what the asking rule would show a card for', async () => {
    const before = await bytesNow()
    expect(await change([{ op: 'delete', ids: ['n1', 'n2', 'n3'] }])).toMatchObject({ isError: true, text: NOBODY })
    expect(await change(recolourAll, { approvalRule: 'bulk' })).toMatchObject({ isError: true, text: NOBODY })
    expect(await bytesNow()).toBe(before)
    // The same nine edits need no card under the default rule.
    expect((await change(recolourAll)).isError).toBe(false)
  })

  it('answers as before when there is nothing to change by file', async () => {
    const add = [addNote('Nowhere')]
    const before = await bytesNow()
    expect(await call('change_board', { board: 'project-nowhere', changes: add })).toEqual({ isError: true, body: null, text: 'Board "project-nowhere" is not open in A6. Call list_boards to see open boards.' })
    // Another spelling of the id: a window may show the board under its real one.
    expect((await call('change_board', { board: 'shared-plan', changes: add })).text).toBe('Board "shared-plan" is not open in A6. Call list_boards to see open boards.')
    expect(await call('change_board', { changes: add })).toMatchObject({ isError: true, text: 'No A6 board is open. Ask the person to open a board in A6 (in the app or at the local address), then try again.' })
    expect(await call('see_board', { board: BOARD })).toMatchObject({ isError: true, text: NOT_OPEN })
    expect(await call('edit_shape_content', { board: BOARD, shapeId: 'n1', append: 'x' })).toMatchObject({ isError: true, text: NOT_OPEN })
    expect(await change(add, { vaultRoot: undefined })).toMatchObject({ isError: true, text: NOT_OPEN })
    expect(await bytesNow()).toBe(before)
  })

  it('sends the change to the window when one shows the board, and leaves the file alone', async () => {
    links.report({ windowId: 'win-1', surfaceId: BOARD, focused: true })
    const sent = []
    events.emit = ({ actionId, actionType }) => {
      sent.push(actionType)
      const answer = actionType === 'mcp_board_state' ? { allShapes: Object.values(NOTES) } : { success: true, applied: 1, createdIds: [] }
      queueMicrotask(() => resolvePendingAction(actionId, answer))
    }
    const before = await bytesNow()
    const { isError, body } = await change([addNote('In the window')])
    expect(isError).toBe(false)
    expect(sent).toContain('batch')
    expect(body).not.toHaveProperty('boardNotOpen')
    expect(await bytesNow()).toBe(before)
  })

  it('still shows the card in the window when one shows the board', async () => {
    links.report({ windowId: 'win-1', surfaceId: BOARD, focused: true })
    const cards = []
    events.emit = (event) => {
      if (event.step === 'approval_request') {
        cards.push(event)
        resolveApproval(event.approvalId, false)
      } else if (event.actionType === 'mcp_board_state') {
        queueMicrotask(() => resolvePendingAction(event.actionId, { allShapes: Object.values(NOTES) }))
      }
    }
    const { isError, body } = await change([{ op: 'delete', ids: ['n1', 'n2', 'n3'] }])
    expect(cards).toEqual([expect.objectContaining({ type: 'mcp_approval', windowId: 'win-1', surfaceId: BOARD, total: 3 })])
    expect(isError).toBe(true)
    expect(body).toMatchObject({ declined: true, summary: expect.stringContaining('The user chose not to apply these changes.') })
  })

  it('writes nothing when the file changed after it was read', async () => {
    gate.afterLoad = async () => {
      gate.afterLoad = null
      await saveShapes({ mine: note('mine', 'From the window', 3000) })
    }
    const { isError, body } = await change([addNote('Too late')])
    expect(isError).toBe(true)
    expect(body.error).toBe(`Nothing was changed: the board did not take the list (board "${BOARD}" changed while this was being applied, so this was not written. Try again).`)
    const shapes = await shapesNow()
    expect(Object.keys(shapes).sort()).toEqual(['mine', ...Object.keys(NOTES)].sort())
    expect(events.emit).not.toHaveBeenCalled()
  })

  it('runs two calls on one board one after the other', async () => {
    const start = (await fileNow()).contentRev
    const answers = await Promise.all([
      change([{ op: 'update', id: 'n1', text: 'First' }, addNote('One')]),
      change([{ op: 'update', id: 'n1', text: 'Second' }, addNote('Two')]),
    ])
    expect(answers.map((answer) => answer.isError)).toEqual([false, false])
    const file = await fileNow()
    expect(file.contentRev).toBe(start + 2)
    expect(texts(file.document.shapes).join()).toMatch(/One.*Two|Two.*One/)
    expect(JSON.stringify(file.document.shapes.n1.props)).toContain('Second')
  })
})
