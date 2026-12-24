/**
 * Em, in a turn on one board, changes another board that is not open: the
 * change goes into that board's file after an Apply card in the turn's window.
 * Every test runs a real turn (POST /api/muse/v2) with a scripted model.
 */
import { readFile } from 'node:fs/promises'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { EmInlineApproval } from '../src/components/MuseTaskChecklist.jsx'
import { readEditLedger } from '../src/runtime/board-mark.js'
import { saveBoardAsk } from '../src/runtime/board-ask-setting.js'
import { APPROVAL_TIMEOUT_MS } from '../src/runtime/bulk-approval.js'
import { stagedChanges } from '../src/runtime/canvas-bash-script.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { listMcpTools } from '../src/runtime/mcp.js'
import { startServer } from '../src/runtime/serve.js'
import { createProjectBoard, loadCanvas, saveCanvas } from '../src/storage/store.js'
import { rmTempRoot, sampleDocument, tempCtx } from './helpers.js'

const OTHER = 'project-shared-plan'
const OTHER_FILE = { kind: 'project', id: 'shared-plan' }
const NOT_OPEN = 'The board was not open, so there is no undo, nothing was drawn or measured, and text sizes are estimates.'
const OPEN = `Board "${OTHER}" is open in an A6 window, so it is changed from there. Ask the person to switch to it.`

const note = (id, content, x = 0) => ({
  id, type: 'note', pageId: 'page-1', parentId: null, x, y: 0, w: 240, h: 240, rotation: 0, locked: false, zIndex: 1, props: { content }, meta: {},
})
const HOME_SHAPES = { mine: note('mine', 'On the open board') }
const addNote = (text) => ({ op: 'create', type: 'note', text })
const elsewhere = (...changes) => ({ name: 'change_board', arguments: { board: OTHER, changes } })

describe('Em changes a board that is not open', () => {
  const clean = []
  let t

  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    await createProjectBoard(t.vault, { title: 'Shared plan' }, t.ctx)
    await saveShapes({ kind: 'home', id: 'home' }, HOME_SHAPES)
    await saveShapes(OTHER_FILE, { n1: note('n1', 'Note one'), n2: note('n2', 'Note two', 300), n3: note('n3', 'Note three', 600) })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    for (const fn of clean.splice(0).reverse()) await fn()
  })

  async function saveShapes(file, shapes) {
    const loaded = await loadCanvas(t.vault, file.kind, file.id, t.ctx)
    await saveCanvas(t.vault, { ...file, snapshot: { ...(loaded?.document || sampleDocument()), shapes }, expectedRev: loaded?.contentRev ?? null }, t.ctx)
  }
  const otherShapes = async () => (await loadCanvas(t.vault, OTHER_FILE.kind, OTHER_FILE.id, t.ctx)).document.shapes
  const bytes = async (file) => readFile((await loadCanvas(t.vault, file.kind, file.id, t.ctx)).path, 'utf8')
  const words = (shapes) => JSON.stringify(Object.values(shapes).map((shape) => shape.props))

  /**
   * One turn on Home. `calls`: Em's tool calls, one a round; a function gets the answers so far.
   * `onCard(event, base)`: true applies, false cancels, null leaves the card alone.
   */
  async function turn(calls, { onCard = () => true, env = {} } = {}) {
    const answers = []
    let round = 0
    const started = await startServer(t.vault, {
      ...t.ctx, env: { ...t.ctx.env, ...env }, skipVite: true, port: 0, jobRunner: false, emActionTimeoutMs: 200, emBatchTimeoutMs: 200,
      jevFetch: async () => { throw new Error('offline') },
      llm: async ({ messages }) => {
        const last = messages.filter((message) => message.role === 'tool').at(-1)
        if (round > 0 && last) answers.push(readAnswer(last.content))
        const next = calls[round]
        round += 1
        if (!next) return { content: 'Done.', toolCalls: [] }
        return { content: '', toolCalls: [{ id: `call-${round}`, ...(typeof next === 'function' ? next(answers) : next) }] }
      },
    })
    const base = `http://127.0.0.1:${started.port}`
    const emitted = vi.spyOn(started.events, 'emit')
    const post = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const show = (surfaceId) => post('/api/mcp/presence', { windowId: `win-${surfaceId}`, surfaceId, focused: true })
    try {
      const events = await stream(await post('/api/muse/v2', {
        userMessage: 'Update the shared plan', surfaceId: 'home', canvasContext: { shapes: Object.values(HOME_SHAPES) },
      }), async (event) => {
        if (event.type !== 'approval_request') return
        const approved = await onCard(event, show)
        if (approved !== null) await post('/api/muse/approve', { approvalId: event.approvalId, approved })
      })
      return {
        answers,
        cards: events.filter((event) => event.type === 'approval_request'),
        // What the turn asked of the window it is in: the open board.
        askedOfWindow: events.filter((event) => event.type === 'action_request'),
        emitted: emitted.mock.calls.map(([event]) => event),
      }
    } finally {
      await started.close()
    }
  }

  /** A tool answer as the model reads it; the loop gives an error as `reason`. */
  function readAnswer(content) {
    const text = typeof content === 'string' ? content : content.find((part) => part.type === 'text').text
    return text.startsWith('{') ? JSON.parse(text) : text
  }

  async function stream(res, onEvent) {
    const events = []
    const decoder = new TextDecoder()
    let buffer = ''
    for await (const chunk of res.body) {
      buffer += decoder.decode(chunk, { stream: true })
      const parts = buffer.split('\n\n')
      buffer = parts.pop()
      for (const part of parts) {
        if (!part.startsWith('data: ') || part === 'data: [DONE]') continue
        const event = JSON.parse(part.slice(6))
        events.push(event)
        await onEvent(event)
      }
    }
    return events
  }

  it('adds the item to the file once the person applies, and leaves the open board alone', async () => {
    const home = await bytes({ kind: 'home', id: 'home' })
    const { answers, cards, askedOfWindow, emitted } = await turn([
      elsewhere(addNote('From Em')),
      { name: 'canvas_bash', arguments: { command: 'cat /canvases/home.md' } },
    ])

    const [answer, openBoard] = answers
    expect(answer).toMatchObject({ board: OTHER, confirmed: true, applied: 1, boardNotOpen: NOT_OPEN })
    expect(JSON.stringify(answer.result)).toContain('From Em')
    expect(JSON.stringify(answer.result)).toContain(answer.createdIds[0])
    expect(answer).not.toHaveProperty('visualReceipt')
    expect((await otherShapes())[answer.createdIds[0]].props.content).toContain('From Em')
    expect(cards).toHaveLength(1)
    expect(emitted.filter((event) => event.type === 'board_saved')).toEqual([{ type: 'board_saved', surfaceId: OTHER }])

    // The open board: not read back or drawn, the same in Em's copy and in its file, no edit counted on it.
    expect(askedOfWindow).toEqual([])
    expect(openBoard.stdout).toContain('On the open board')
    expect(openBoard.stdout).not.toContain('From Em')
    expect(await bytes({ kind: 'home', id: 'home' })).toBe(home)
    expect((await readEditLedger(t.vault, 'home', t.ctx)).entries).toEqual([])
  }, 20000)

  it('asks in the turn\'s own window, naming the board, even for one new item', async () => {
    const { cards, emitted } = await turn([elsewhere(addNote('From Em'))])
    expect(cards).toEqual([expect.objectContaining({ counts: { create: 1, update: 0, move: 0, delete: 0 }, board: { id: OTHER, title: 'Shared plan' } })])
    expect(emitted).toContainEqual(expect.objectContaining({ type: 'turn_attention', reason: 'approval', surfaceId: 'home' }))
    expect(emitted.some((event) => event.type === 'mcp_approval')).toBe(false)
  }, 20000)

  it('counts the whole call on the card, text edits too, and asks once', async () => {
    const { answers, cards } = await turn([elsewhere(
      addNote('From Em'),
      { op: 'update', id: 'n1', text: 'Fresh words' },
      { op: 'update', id: 'n1', append: 'and more' },
      { op: 'update', id: 'n2', append: 'and more' },
      { op: 'update', id: 'n3', append: 'and more' },
    )])
    // n1 is changed twice and is one item; n2 and n3 only have their text edited.
    expect(cards).toEqual([expect.objectContaining({ total: 3, counts: { create: 1, update: 3, move: 0, delete: 0 }, labels: expect.arrayContaining(['Note one', 'Note two', 'Note three']) })])
    expect(answers[0]).toMatchObject({ confirmed: true, applied: 5 })
    const after = words(await otherShapes())
    expect(after).toContain('Fresh words')
    expect(after.match(/and more/g)).toHaveLength(3)
  }, 20000)

  it('asks by the changed board\'s own "When Em asks" choice: never is never, the others ask', async () => {
    // The choice of the board the turn is on does not reach the other board.
    await saveBoardAsk(t.vault, 'home', 'never', t.ctx)
    expect((await turn([elsewhere(addNote('Asked'))])).cards).toHaveLength(1)
    await saveBoardAsk(t.vault, OTHER, 'undo', t.ctx)
    expect((await turn([elsewhere(addNote('Asked again'))])).cards).toHaveLength(1)

    await saveBoardAsk(t.vault, OTHER, 'never', t.ctx)
    const { answers, cards, emitted } = await turn([elsewhere(addNote('Not asked'), { op: 'update', id: 'n1', append: 'and more' })])
    expect(cards).toEqual([])
    expect(emitted.some((event) => event.type === 'turn_attention')).toBe(false)
    expect(answers[0]).toMatchObject({ board: OTHER, confirmed: true, applied: 2, boardNotOpen: NOT_OPEN })
    expect(words(await otherShapes())).toContain('Not asked')

    // What a board that is not open can never take is still refused.
    const refused = await turn([elsewhere({ op: 'delete', ids: ['n1'] })])
    expect(refused.answers[0].reason).toContain('nothing on it can be deleted')
  }, 60000)

  it('writes nothing when the person cancels, and asks once for a call that writes twice', async () => {
    const before = await bytes(OTHER_FILE)
    const { answers, cards, emitted } = await turn([elsewhere(
      { op: 'update', id: 'n1', append: 'and more' },
      { op: 'update', id: 'n2', append: 'and more' },
    )], { onCard: () => false })
    expect(cards).toHaveLength(1)
    expect(answers[0]).toMatchObject({ declined: true, outcome: 'declined', confirmed: false, applied: 0, summary: expect.stringContaining('The user chose not to apply these changes.') })
    expect(answers[0]).not.toHaveProperty('boardNotOpen')
    expect(await bytes(OTHER_FILE)).toBe(before)
    expect(emitted.some((event) => event.type === 'board_saved')).toBe(false)
  }, 20000)

  it('writes nothing when nobody answers the card', async () => {
    const real = globalThis.setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn, ms, ...rest) => real(fn, ms === APPROVAL_TIMEOUT_MS ? 20 : ms, ...rest))
    const before = await bytes(OTHER_FILE)
    const { answers, cards } = await turn([elsewhere(addNote('Too late'))], { onCard: () => null })
    expect(cards).toHaveLength(1)
    expect(answers[0]).toMatchObject({ declined: true, outcome: 'timeout', summary: expect.stringContaining('The user did not answer the approval card.') })
    expect(await bytes(OTHER_FILE)).toBe(before)
  }, 20000)

  it('refuses a delete, and what came with it, before any card', async () => {
    const before = await bytes(OTHER_FILE)
    const { answers, cards } = await turn([elsewhere(addNote('Sent along'), { op: 'delete', ids: ['n1', 'n2', 'n3'] })])
    expect(cards).toEqual([])
    expect(answers[0].reason).toBe(`Nothing was changed: the board did not take the list (board "${OTHER}" is not open in A6, so nothing on it can be deleted. Open the board in A6 and try again).`)
    expect(await bytes(OTHER_FILE)).toBe(before)
  }, 20000)

  it('saves a diagram to be drawn when the board opens, and tells Em so', async () => {
    const { answers, cards } = await turn([elsewhere({ op: 'create', type: 'mermaid', source: 'flowchart LR\n  A --> B' })])
    expect(cards).toHaveLength(1)
    expect(answers[0]).toMatchObject({ board: OTHER, confirmed: true, boardNotOpen: `${NOT_OPEN} A diagram is drawn when the board is next opened: a mistake in its code shows only then.` })
    const diagram = Object.values(await otherShapes()).find((shape) => shape.type === 'computed')
    expect(diagram.props.source).toBe('flowchart LR\n  A --> B')
    expect(diagram.meta.computed.drawWhenShown).toEqual({ fit: true })
  }, 20000)

  it('refuses a board a window shows, before any card', async () => {
    const before = await bytes(OTHER_FILE)
    const { answers, cards } = await turn([
      // The first card is only the moment to open the board in a window.
      elsewhere(addNote('First')),
      elsewhere(addNote('Second')),
    ], { onCard: async (_event, show) => { await show(OTHER); return false } })
    expect(cards).toHaveLength(1)
    expect(answers[1]).toMatchObject({ ok: false, reason: OPEN, confirmed: false, applied: 0 })
    expect(await bytes(OTHER_FILE)).toBe(before)
  }, 20000)

  it('writes nothing when the board was opened while the card waited', async () => {
    const before = await bytes(OTHER_FILE)
    const { answers } = await turn([elsewhere(addNote('Behind the window'))], { onCard: async (_event, show) => { await show(OTHER); return true } })
    expect(answers[0].reason).toContain(OPEN)
    expect(await bytes(OTHER_FILE)).toBe(before)
  }, 20000)

  it('refuses when A6 cannot tell which boards are open', async () => {
    const before = await bytes(OTHER_FILE)
    const { answers, cards } = await turn([elsewhere(addNote('Blind'))], { env: { A6_MCP: '0' } })
    expect(cards).toEqual([])
    expect(answers[0].reason).toBe(`A6 cannot tell whether board "${OTHER}" is open in a window, so it was not changed. Ask the person to switch to it.`)
    expect(await bytes(OTHER_FILE)).toBe(before)
  }, 20000)

  it.each(['project-nowhere', 'shared-plan'])('says what an id looks like when there is no board "%s"', async (board) => {
    const { answers, cards } = await turn([{ name: 'change_board', arguments: { board, changes: [addNote('Nowhere')] } }])
    expect(cards).toEqual([])
    expect(answers[0]).toMatchObject({ ok: false, reason: `There is no board "${board}". Board ids look like home, daily-2026-01-31 or project-my-plan: canvas_bash lists them.`, confirmed: false, applied: 0 })
  }, 20000)

  it('takes the turn\'s own board, or an empty one, as the open board', async () => {
    const change = { changes: [{ op: 'update', id: 'gone', text: 'x' }] }
    const add = { changes: [addNote('Here')] }
    const run = async (extra) => {
      const { answers, cards, askedOfWindow } = await turn([change, add].map((args) => ({ name: 'change_board', arguments: { ...args, ...extra } })))
      expect(cards).toEqual([])
      // No window answers in this test, so the add is sent and reported as not confirmed. Ids are made up each time.
      return { answers: answers.map(({ createdIds, ...answer }) => ({ ...answer, made: createdIds?.length })), sent: askedOfWindow.map((event) => event.actionType) }
    }
    const plain = await run({})
    expect(plain.sent).toContain('batch')
    expect(await run({ board: 'home' })).toEqual(plain)
    expect(await run({ board: '' })).toEqual(plain)
  }, 40000)

  it('lets a second step use what the first one made, with a card for each', async () => {
    const { answers, cards } = await turn([
      elsewhere(addNote('Start')),
      ([first]) => elsewhere({ op: 'connect', from: first.createdIds[0], to: 'n1' }, { op: 'update', id: first.createdIds[0], text: 'Start here' }),
    ])
    expect(cards).toHaveLength(2)
    expect(answers[1]).toMatchObject({ board: OTHER, confirmed: true })
    const shapes = await otherShapes()
    expect(shapes[answers[0].createdIds[0]].props.content).toContain('Start here')
    expect(JSON.stringify(Object.values(shapes).find((shape) => shape.type === 'arrow'))).toContain(answers[0].createdIds[0])
    expect(words(shapes)).toContain('Note one')
  }, 20000)
})

describe('around it', () => {
  it('the card names a board that is not open, and no other card changes', () => {
    const card = (extra) => renderToStaticMarkup(createElement(EmInlineApproval, { approval: { approvalId: 'a', total: 0, counts: { create: 1 }, labels: [], ...extra }, onAnswer: () => {} }))
    expect(card({ board: { id: OTHER, title: 'Shared plan' } })).toContain('On “Shared plan”, a board that is not open.')
    expect(card({})).not.toContain('a board that is not open')
  })

  it('an outside agent keeps MCP\'s own words for `board`', async () => {
    const tools = await listMcpTools()
    const board = (name) => tools.find((tool) => tool.name === name).inputSchema.properties.board
    expect(board('change_board')).toEqual(board('observe_canvas'))
  })

  it('a staged change list that names a board is refused, not put on the open board', () => {
    expect(stagedChanges(JSON.stringify({ board: OTHER, changes: [addNote('x')] })).error).toContain('changes the open board only')
    expect(stagedChanges(JSON.stringify({ changes: [addNote('x')] })).args.changes).toHaveLength(1)
  })
})
