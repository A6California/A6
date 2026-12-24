import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import {
  __resetActionRegistryForTests,
  isBoardAway,
  registerPendingAction,
  resolvePendingAction,
  setBoardAway,
  startPendingActionDeadline,
} from '../src/runtime/action-registry.js'
import { __resetOpenBoardForTests, getOpenBoard, isBoardOpen, setOpenBoard, whenBoardOpen } from '../src/services/emTurnBoard.js'
import { BOARD_CLOSED_ERROR, waitForTurnBoard } from '../src/services/museLocalClient.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

describe('the open board (emTurnBoard)', () => {
  beforeEach(() => __resetOpenBoardForTests())

  it('guards nothing until a board view reports, then only the open board counts', () => {
    expect(isBoardOpen('project-a')).toBe(true)
    setOpenBoard('project-a')
    expect(getOpenBoard()).toBe('project-a')
    expect(isBoardOpen('project-a')).toBe(true)
    expect(isBoardOpen('project-b')).toBe(false)
    // Loading the next board: none is open.
    setOpenBoard(null)
    expect(isBoardOpen('project-a')).toBe(false)
  })

  it('wakes a waiter when its board opens, not when another one does', async () => {
    setOpenBoard('project-b')
    let woke = null
    const waiting = whenBoardOpen('project-a').then((open) => { woke = open })
    setOpenBoard(null)
    setOpenBoard('project-c')
    await wait(0)
    expect(woke).toBe(null)
    setOpenBoard('project-a')
    await waiting
    expect(woke).toBe(true)
  })

  it('gives up when the turn ends or the wait runs out', async () => {
    setOpenBoard('project-b')
    const controller = new AbortController()
    const aborted = whenBoardOpen('project-a', { signal: controller.signal })
    controller.abort()
    expect(await aborted).toBe(false)
    expect(await whenBoardOpen('project-a', { timeoutMs: 10 })).toBe(false)
  })
})

describe('a turn edit waits for its own board (waitForTurnBoard)', () => {
  const posts = []
  beforeEach(() => {
    __resetOpenBoardForTests()
    posts.length = 0
    vi.stubGlobal('fetch', async (url, init) => {
      posts.push({ url, body: JSON.parse(init.body) })
      return new Response('{}')
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('runs at once on the turn\'s board, with no hold', async () => {
    setOpenBoard('project-a')
    const editor = { id: 'editor' }
    expect(await waitForTurnBoard('project-a', { editor })).toEqual({ open: true, editor })
    expect(posts).toEqual([])
  })

  it('holds while another board is open and runs when the turn\'s board is back', async () => {
    setOpenBoard('project-b')
    const events = []
    const editor = { id: 'editor' }
    const waiting = waitForTurnBoard('project-a', { editor, onEvent: (event) => events.push(event.type) })
    await wait(0)
    expect(posts.map((p) => p.body)).toEqual([{ surfaceId: 'project-a', away: true }])
    expect(events).toEqual(['board_wait'])
    setOpenBoard('project-a')
    expect(await waiting).toEqual({ open: true, editor })
    expect(posts.map((p) => p.body)).toEqual([{ surfaceId: 'project-a', away: true }, { surfaceId: 'project-a', away: false }])
    expect(posts.every((p) => p.url === '/api/muse/board-away')).toBe(true)
    expect(events).toEqual(['board_wait', 'board_back'])
  })

  it('never lands on the other board: a wait that runs out reports the board closed', async () => {
    setOpenBoard('project-b')
    const result = await waitForTurnBoard('project-a', { editor: {}, waitMs: 10 })
    expect(result.open).toBe(false)
    expect(posts.at(-1).body).toEqual({ surfaceId: 'project-a', away: false })
    expect(BOARD_CLOSED_ERROR).toMatch(/closed/)
  })
})

describe('board-away holds a board\'s action deadlines (action-registry)', () => {
  afterEach(() => __resetActionRegistryForTests())

  it('an away board\'s action does not time out; back, it gets a fresh deadline', async () => {
    const pending = registerPendingAction('a1', 30, { surfaceId: 'project-a' })
    const other = registerPendingAction('b1', 30, { surfaceId: 'project-b' })
    startPendingActionDeadline('a1')
    startPendingActionDeadline('b1')
    setBoardAway('project-a', true)
    expect(isBoardAway('project-a')).toBe(true)
    expect(await other).toMatchObject({ timedOut: true })
    await wait(60)
    // Still waiting: resolve it as the window would once the board is back.
    setBoardAway('project-a', false)
    await resolvePendingAction('a1', { success: true })
    expect(await pending).toEqual({ result: { success: true }, error: null, timedOut: false })
  })

  it('an action sent while its board is away waits too, and times out once back', async () => {
    setBoardAway('project-a', true)
    const pending = registerPendingAction('a2', 20, { surfaceId: 'project-a' })
    startPendingActionDeadline('a2')
    await wait(50)
    setBoardAway('project-a', false)
    expect(await pending).toMatchObject({ timedOut: true })
  })
})

async function streamSse(port, body, onEvent) {
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/v2`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  const events = []
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let end
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const line = buffer.slice(0, end).trim()
      buffer = buffer.slice(end + 2)
      if (!line.startsWith('data: ') || line === 'data: [DONE]') continue
      const event = JSON.parse(line.slice(6))
      events.push(event)
      await onEvent?.(event)
    }
  }
  return events
}

/** The canvas's answer to Em's action: a batch says how many steps landed and the new ids. */
function landed(event) {
  const ops = event.params?.batch?.operations
  if (!ops) return { id: 'real-1', success: true }
  return { success: true, applied: ops.length, createdIds: ops.filter((op) => op.actionType === 'create').map((op) => op.params.config.id), operationResults: ops.map(() => ({ success: true })) }
}

describe('Em\'s edit waits while you are on another board (runtime)', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  async function server() {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    let calls = 0
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      emActionTimeoutMs: 200,
      emBatchTimeoutMs: 200,
      jevFetch: async () => { throw new Error('offline') },
      llm: async () => {
        calls += 1
        if (calls === 1) return { content: '', toolCalls: [{ id: 'c1', name: 'change_board', arguments: { changes: [{ op: 'create', type: 'note', text: 'Mercury' }] } }] }
        return { content: 'Added Mercury.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())
    const post = (path, body) => fetch(`http://127.0.0.1:${started.port}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }).then((res) => res.json())
    return { port: started.port, post }
  }

  it('away: the create lands after the deadline would have passed; Em sees it landed', async () => {
    const s = await server()
    expect(await s.post('/api/muse/board-away', { surfaceId: 'project-a', away: true })).toEqual({ held: false })
    let held = false
    const events = await streamSse(s.port, { userMessage: 'add a Mercury note', surfaceId: 'project-a', canvasContext: { shapes: [] } }, async (event) => {
      if (event.type !== 'action_request') return
      if (event.actionType === 'batch' && !held) {
        held = true
        expect(await s.post('/api/muse/board-away', { surfaceId: 'project-a', away: true })).toEqual({ held: true })
        await wait(500)
        await s.post('/api/muse/board-away', { surfaceId: 'project-a', away: false })
      }
      await s.post('/api/muse/action-result', { actionId: event.actionId, result: landed(event) })
    })
    expect(held).toBe(true)
    expect(events).toContainEqual({ type: 'em_reaction', on: 'user', reaction: 'done' })
  }, 20000)

  it('without the hold the same wait times out and nothing is counted as landed', async () => {
    const s = await server()
    let late = false
    const events = await streamSse(s.port, { userMessage: 'add a Mercury note', surfaceId: 'project-a', canvasContext: { shapes: [] } }, async (event) => {
      if (event.type !== 'action_request') return
      if (event.actionType === 'batch' && !late) {
        late = true
        await wait(500)
      }
      await s.post('/api/muse/action-result', { actionId: event.actionId, result: landed(event) })
    })
    expect(late).toBe(true)
    expect(events.some((e) => e.type === 'em_reaction' && e.reaction === 'done')).toBe(false)
  }, 20000)
})
