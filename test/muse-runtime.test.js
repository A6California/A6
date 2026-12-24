import { afterEach, describe, expect, it } from 'vitest'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { createVaultKv } from '../src/runtime/vault-kv.js'
import { createSurfaceStore } from '../server/agent-v2/memory/surfaceStore.js'
import { saveCanvas } from '../src/storage/store.js'
import { vaultPaths } from '../src/lib/paths.js'
import { parseGridRef, gridRefToPixels, pixelsToGridRef } from '../src/lib/grid-ref.js'
import { getEmEngine, getEmEndpoint, isEmV2 } from '../src/services/museEngine.js'
import { collectCanvasContext, executeLocalAction, streamEm, watchBoardDuringTurn } from '../src/services/museLocalClient.js'
import { CORE_TOOLS } from '../server/agent-v2/tools/index.js'
import { buildBoardIndex } from '../shared/boardIndex.js'
import { buildStoreState } from '../src/runtime/store-state.js'
import { readTurnJournal } from '../src/runtime/turn-journal.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { rmTempRoot, tempCtx } from './helpers.js'
import { seedBoard } from './support/bridgeOnBoard.js'
import { localDateKey } from '../src/runtime/conversation-read.js'

async function readSse(port, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  const events = text
    .split('\n')
    .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
    .map((line) => {
      try { return JSON.parse(line.slice(6)) } catch { return { raw: line } }
    })
  return { status: res.status, events, text }
}

/** Read events as they arrive, so the test can answer the board's action requests. */
async function streamSse(port, body, onEvent) {
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/v2`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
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


// Every turn opens with the machine's local time; these tests check what follows it.
function afterLocalTime(content) {
  expect(content).toMatch(/^\[Local time: .+\]\n/)
  return content.replace(/^\[Local time: .+\]\n/, '')
}

describe('local Em v2 runtime', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  it('pins the client to Em v2 only', () => {
    expect(getEmEngine()).toBe('v2')
    expect(isEmV2()).toBe(true)
    expect(getEmEndpoint()).toBe('/api/muse/v2')
    expect(CORE_TOOLS.map((t) => t.function.name)).not.toContain('canvas_bash')
  })

  it('searches another saved canvas before answering a references-elsewhere question', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    await saveCanvas(t.vault, {
      kind: 'project', id: 'design-study', title: 'Design study',
      snapshot: { shapes: { n1: { id: 'n1', type: 'note', props: { content: 'Rams principles can evaluate a mature design.' } } } },
    }, t.ctx)
    let calls = 0
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      llm: async ({ messages, tools, toolChoice }) => {
        calls += 1
        if (calls === 1) {
          expect(toolChoice).toBe('required')
          expect(tools.map((tool) => tool.function.name)).toEqual(['canvas_bash'])
          return { content: '', toolCalls: [{
            id: 'local-search', name: 'canvas_bash', arguments: { command: 'grep -rnE "Rams|principles" /canvases' },
          }] }
        }
        expect(messages.some((message) => message.role === 'tool' && message.content.includes('Rams principles can evaluate'))).toBe(true)
        return { content: 'I found a Rams note on Design study.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())
    const stream = await readSse(started.port, '/api/muse/v2', {
      userMessage: 'Do I have other references to these principles elsewhere?',
      surfaceId: 'home', canvasContext: { shapes: [] },
    })
    expect(calls).toBe(2)
    expect(stream.events.some((event) => event.type === 'tool_invoked' && event.name === 'canvas_bash')).toBe(true)
    expect(stream.events.some((event) => event.type === 'done' && event.toolsUsed.includes('canvas_bash'))).toBe(true)
  })

  it('writes how often each loop correction fired to the journal row, and nowhere the person or Em reads', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const seen = []
    let calls = 0
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      llm: async ({ messages }) => {
        calls += 1
        seen.push(JSON.stringify(messages))
        if (calls === 1) return { content: '', toolCalls: [{ id: 'local-search', name: 'canvas_bash', arguments: { command: 'grep -rilE "principles" /canvases' } }] }
        return { content: calls === 2 ? 'Nothing else mentions them.' : 'Hello.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())
    // The ask is about earlier work, so the loop forces one evidence round and adds its note for Em.
    const first = await readSse(started.port, '/api/muse/v2', {
      userMessage: 'Do I have other references to these principles elsewhere?',
      surfaceId: 'home', canvasContext: { shapes: [] },
    })
    const second = await readSse(started.port, '/api/muse/v2', { userMessage: 'hello', surfaceId: 'home', canvasContext: { shapes: [] } })
    expect(calls).toBe(3)
    const rows = await readTurnJournal(t.vault, t.ctx)
    expect(rows.at(-2).corrections).toEqual({ workspace_evidence_round_forced: 1, earlier_work_note: 1 })
    // A turn where the loop stepped in nowhere still says so.
    expect(rows.at(-1).corrections).toEqual({})
    // Journal only: not in the events the panel gets, not in what Em is sent, not in the saved chat.
    const thread = await readFile(join(vaultPaths(t.vault).threads, 'home.jsonl'), 'utf8')
    for (const text of [first.text, second.text, thread, ...seen]) {
      expect(text).not.toContain('corrections')
      expect(text).not.toContain('workspace_evidence_round_forced')
    }
  })

  it('greps every saved board with canvas_bash and hands Em the lines', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    await saveCanvas(t.vault, {
      kind: 'project', id: 'pricing', title: 'Pricing',
      snapshot: { shapes: { p1: { id: 'p1', type: 'note', props: { content: 'Pro is $12 a month.' } } } },
    }, t.ctx)
    let calls = 0
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      llm: async ({ messages }) => {
        calls += 1
        if (calls === 1) {
          return { content: '', toolCalls: [{ id: 'bash-1', name: 'canvas_bash', arguments: { command: 'grep -rinE "price|a month" /canvases' } }] }
        }
        const tool = messages.find((message) => message.role === 'tool')
        expect(tool.content).toContain('/canvases/project-pricing.md')
        expect(tool.content).toContain('[p1 note] Pro is $12 a month.')
        return { content: 'Pricing has it: Pro is $12 a month.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())
    const stream = await readSse(started.port, '/api/muse/v2', {
      userMessage: 'What did I decide about pro pricing on other boards?',
      surfaceId: 'home', canvasContext: { shapes: [] },
    })
    expect(calls).toBe(2)
    expect(stream.events.some((event) => event.type === 'done' && event.toolsUsed.includes('canvas_bash'))).toBe(true)
    // The journal row says where the time went.
    const row = (await readTurnJournal(t.vault, t.ctx)).at(-1)
    expect(row.timing.modelCalls).toHaveLength(2)
    expect(row.timing.tools.canvas_bash.n).toBe(1)
    expect(row.timing.totalMs).toBeGreaterThanOrEqual(row.timing.modelMs + row.timing.toolMs)
  })

  it('edits the open board with canvas_bash and applies it as one batch', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const board = [
      { id: 'n1', type: 'note', x: 0, y: 0, w: 200, h: 200, props: { content: 'Pro is $10 a month' } },
      { id: 'n2', type: 'note', x: 300, y: 0, w: 200, h: 200, props: { content: 'Ship on Friday' } },
    ]
    const replies = []
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      jevFetch: async () => { throw new Error('offline') },
      llm: async ({ messages }) => {
        const tools = messages.filter((m) => m.role === 'tool')
        if (!tools.length) return { content: '', toolCalls: [{ id: 'b1', name: 'canvas_bash', arguments: { command: "sed -i 's/\\$10/$12/' home.md && a6-diff" } }] }
        if (tools.length === 1) {
          replies.push(tools[0].content)
          return { content: '', toolCalls: [{ id: 'a1', name: 'canvas_bash_apply', arguments: {} }] }
        }
        replies.push(tools[1].content)
        return { content: 'Pro is now $12 a month on the board.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())
    const post = (path, body) => fetch(`http://127.0.0.1:${started.port}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    const batches = []
    const events = await streamSse(started.port, { userMessage: 'Make pro $12', surfaceId: 'home', canvasContext: { shapes: board } }, async (event) => {
      if (event.type !== 'action_request') return
      if (event.actionType === 'batch') {
        batches.push(event.params.batch)
        board[0].props.content = 'Pro is $12 a month'
        await post('/api/muse/action-result', { actionId: event.actionId, result: { success: true, applied: 1, updatedIds: ['n1'] } })
      } else if (event.actionType === 'mcp_board_state') {
        await post('/api/muse/action-result', { actionId: event.actionId, result: { shapes: board } })
      } else {
        await post('/api/muse/action-result', { actionId: event.actionId, result: { success: true } })
      }
    })
    expect(replies[0]).toContain('+ Pro is $12 a month')
    expect(batches).toHaveLength(1)
    expect(batches[0].operations).toEqual([{ actionType: 'update', params: { id: 'n1', config: { content: 'Pro is $12 a month' } } }])
    expect(JSON.parse(replies[1])).toMatchObject({ applied: 1, confirmed: true })
    expect(events.some((event) => event.type === 'done' && event.toolsUsed.includes('canvas_bash_apply'))).toBe(true)
  })

  it('reads yesterday\'s board conversation in one tool round, with canvas_bash', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const now = new Date()
    const today = localDateKey(now)
    const yesterday = localDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
    await mkdir(vaultPaths(t.vault).threads, { recursive: true })
    await writeFile(join(vaultPaths(t.vault).threads, `daily-${yesterday}.jsonl`), [
      { role: 'user', content: 'update - end of day. How did the deck and the rest of the list shake out?' },
      { role: 'user', content: 'the deck and prototype presentations came together quite well, and I got to see the team hustle for it' },
      { role: 'assistant', content: 'Both can safely wait until Monday.' },
    ].map((row) => JSON.stringify(row)).join('\n'))
    let calls = 0
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      llm: async ({ messages, tools, toolChoice }) => {
        calls += 1
        if (calls === 1) {
          expect(toolChoice).toBe('required')
          expect(tools.map((tool) => tool.function.name)).toEqual(['canvas_bash'])
          return { content: '', toolCalls: [{ id: 'conv-1', name: 'canvas_bash', arguments: { command: `cat conversations/daily-${yesterday}.md` } }] }
        }
        const toolRow = messages.find((message) => message.role === 'tool')
        expect(toolRow.content).toContain('team hustle')
        expect(toolRow.content).toContain(`daily-${yesterday}`)
        return { content: 'Yes. Yesterday you said the deck came together well.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())
    const stream = await readSse(started.port, '/api/muse/v2', {
      userMessage: 'I think we also had some conversations yesterday. Is that right?',
      surfaceId: `daily-${today}`, canvasContext: { shapes: [] },
    })
    expect(calls).toBe(2)
    expect(stream.events.some((event) => event.type === 'done' && event.toolsUsed.includes('canvas_bash'))).toBe(true)
  })

  it('tells Em what changed on the board since its last reply, and nothing when nothing did', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const seen = []
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      llm: async ({ messages }) => {
        seen.push(afterLocalTime(messages[messages.length - 1].content))
        return { content: 'Noted.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())
    const note = (id, content, x = 0) => ({ id, type: 'note', x, y: 0, props: { content } })
    const before = [note('n1', 'Trip plan')]
    const after = [...before, note('n2', 'Ferry at 9'), note('n3', 'Book Del Mare'), note('n4', 'Blue tent')]
    const mark = (shapes) => fetch(`http://127.0.0.1:${started.port}/api/muse/board-mark`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ surfaceId: 'home', index: buildBoardIndex(buildStoreState({ shapes })) }),
    })

    expect((await mark(before)).status).toBe(200)
    await readSse(started.port, '/api/muse/v2', {
      userMessage: 'a few notes - just jotting down', surfaceId: 'home', canvasContext: { shapes: after },
    })
    expect(seen[0]).toBe([
      '[Observed on the board since your last reply]',
      '- Added "Ferry at 9", "Book Del Mare", "Blue tent"',
      '',
      'a few notes - just jotting down',
    ].join('\n'))

    await mark(after)
    await readSse(started.port, '/api/muse/v2', {
      userMessage: 'hi', surfaceId: 'home', canvasContext: { shapes: after },
    })
    expect(seen[1]).toBe('hi')

    const turns = await readTurnJournal(t.vault, t.ctx)
    expect(turns.map((row) => row.boardNote)).toEqual([
      { given: true, changes: 3, added: 3, connected: 0, removed: 0, edited: 0, moved: 0, selection: false, looking: false },
      { given: false, changes: 0, added: 0, connected: 0, removed: 0, edited: 0, moved: 0, selection: false, looking: false },
    ])
    expect(JSON.stringify(turns)).not.toContain('Ferry at 9')
    const history = await createSurfaceStore(createVaultKv(t.vault, t.ctx)).getConversation('local', 'home')
    expect(history.some((m) => /Observed on the board/.test(m.content || ''))).toBe(false)
  })

  it('treats a whitespace-only message as no message: no model call, no journal row, no saved history', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    let calls = 0
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      llm: async () => { calls += 1; return { content: 'Hello.', toolCalls: [] } },
    })
    clean.push(() => started.close())
    for (const blank of ['   ', '\n\t ', '\u200B']) {
      const stream = await readSse(started.port, '/api/muse/v2', { userMessage: blank, surfaceId: 'home', canvasContext: { shapes: [] } })
      expect(stream.events.find((event) => event.type === 'error')?.message).toBe('No message provided')
      expect(stream.events.at(-1)).toMatchObject({ type: 'done', conversationPersisted: false })
    }
    expect(calls).toBe(0)
    expect(await readTurnJournal(t.vault, t.ctx)).toEqual([])
    const history = await createSurfaceStore(createVaultKv(t.vault, t.ctx)).getConversation('local', 'home')
    expect(history || []).toEqual([])

    // A real message still runs, and is saved trimmed.
    await readSse(started.port, '/api/muse/v2', { userMessage: '  Happy Sunday \n', surfaceId: 'home', canvasContext: { shapes: [] } })
    expect(calls).toBe(1)
    const turns = await readTurnJournal(t.vault, t.ctx)
    expect(turns.map((row) => row.userPreview)).toEqual(['Happy Sunday'])
  })

  it('never posts a blank message from the client', async () => {
    const realFetch = globalThis.fetch
    const urls = []
    globalThis.fetch = async (url) => {
      urls.push(url)
      return new Response('{"ok":true}')
    }
    try {
      const editor = { store: { getState: () => ({ shapes: {}, selectedIds: [] }) } }
      for (const message of ['', '   ', '\n', '\u200B\u200D']) {
        expect(await streamEm({ message, surfaceId: 'home', editor })).toEqual({ content: '', skipped: 'blank' })
      }
    } finally {
      globalThis.fetch = realFetch
    }
    expect(urls).toEqual([])
  })

  it('marks the board after the reply stream ends, including what Em just added', async () => {
    const shapes = { n1: { id: 'n1', type: 'note', props: { content: 'Trip plan' } } }
    const editor = { store: { getState: () => ({ shapes, selectedIds: [] }) } }
    const posts = []
    const realFetch = globalThis.fetch
    globalThis.fetch = async (url, init) => {
      if (url === '/api/muse/board-mark') {
        posts.push(JSON.parse(init.body))
        return new Response('{"ok":true}')
      }
      shapes.m1 = { id: 'm1', type: 'note', props: { content: 'Em added this' } }
      return new Response('data: {"type":"content","content":"ok"}\n\ndata: [DONE]\n\n')
    }
    try {
      await streamEm({ message: 'hi', surfaceId: 'home', editor })
    } finally {
      globalThis.fetch = realFetch
    }
    expect(posts).toHaveLength(1)
    expect(posts[0].surfaceId).toBe('home')
    expect(Object.keys(posts[0].index.shapes)).toEqual(['n1', 'm1'])
  })

  it('tells Em which of its own edits from the last reply are not on the board, and nothing when all landed', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const seen = []
    const checks = []
    const plans = { 'add ferry and tent notes': ['Ferry at 9', 'Blue tent'], 'did that work?': ['Blue tent'] }
    let round = 0
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      jevFetch: async () => { throw new Error('offline') },
      llm: async ({ messages }) => {
        const last = messages[messages.length - 1]
        // The same turn's board check is a fact line, not the user's message.
        if (last.role === 'user' && last.content.startsWith('[Board check]')) checks.push(last.content)
        else if (last.role === 'user' && seen.at(-1) !== last.content) {
          seen.push(afterLocalTime(last.content))
          const notes = plans[last.content.split('\n').at(-1)] || []
          if (notes.length) {
            round += 1
            return { content: '', toolCalls: [{
              id: `create-${round}`, name: 'change_board', arguments: { changes: notes.map((text, i) => ({ op: 'create', type: 'note', x: 200 * i, y: 300, text })) },
            }] }
          }
        }
        return { content: 'Done.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())
    const board = { n1: { id: 'n1', type: 'note', x: 0, y: 0, props: { content: 'Trip plan' } } }
    const shapes = () => Object.values(board)
    // The canvas: creates everything except "Blue tent" on the first try. A step that is
    // not a create (making room, say) just lands.
    let refused = false
    const canvas = async (event) => {
      if (event.type !== 'action_request') return
      const answer = (result) => fetch(`http://127.0.0.1:${started.port}/api/muse/action-result`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ actionId: event.actionId, result }),
      })
      // Bringing the new notes into view, and the like: the board just does it.
      if (event.actionType !== 'batch') return answer({ success: true })
      const results = event.params.batch.operations.map((op) => {
        if (op.actionType !== 'create') return { success: true }
        const { id, content, x, y } = op.params.config
        const refuse = content === 'Blue tent' && !refused
        if (refuse) refused = true
        if (refuse) return { success: false, error: 'Canvas is read-only' }
        board[id] = { id, type: 'note', x, y, props: { content } }
        return { success: true, id }
      })
      await answer({
        success: true,
        applied: results.filter((r) => r.success).length,
        createdIds: results.filter((r) => r.id).map((r) => r.id),
        operationResults: results,
      })
    }
    const turn = async (userMessage) => {
      await streamSse(started.port, { userMessage, surfaceId: 'home', canvasContext: { shapes: shapes() } }, canvas)
      // What the client does when the reply stream ends.
      await fetch(`http://127.0.0.1:${started.port}/api/muse/board-mark`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ surfaceId: 'home', index: buildBoardIndex(buildStoreState({ shapes: shapes() })) }),
      })
    }

    await turn('add ferry and tent notes')
    await turn('did that work?')
    await turn('hi')

    expect(seen[1]).toBe([
      '[Observed on the board since your last reply]',
      // One change_board call: two notes, plus the step that makes room for them.
      '- From your last reply, 1 of your 3 edits is not on the board: "Blue tent" (1 of 3 changes) not applied (error: change 2 (create note "Blue tent"): Canvas is read-only)',
      '',
      'did that work?',
    ].join('\n'))
    expect(seen[2]).toBe('hi')
    // Within the first turn, before its reply, Em already had the same fact.
    expect(checks).toEqual(['[Board check] 2 of 3 edits landed. "Blue tent" (1 of 3 changes) not applied (error: change 2 (create note "Blue tent"): Canvas is read-only).'])

    const turns = await readTurnJournal(t.vault, t.ctx)
    expect(turns.map((row) => row.editsLanded || null)).toEqual([
      null,
      { given: true, attempted: 3, confirmed: 2, missing: 1 },
      { given: false, attempted: 1, confirmed: 1, missing: 0 },
    ])
    expect(JSON.stringify(turns)).not.toContain('Blue tent')
  })

  it('tells Em what the user changed while it worked, and never its own edits', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const rounds = []
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      jevFetch: async () => { throw new Error('offline') },
      llm: async ({ messages }) => {
        rounds.push(messages.map((m) => m.content || '').join('\n---\n'))
        if (rounds.length === 1) {
          return { content: '', toolCalls: [{ id: 'c1', name: 'change_board', arguments: { changes: [{ op: 'create', type: 'note', x: 900, y: 0, text: 'Ferry at 9' }] } }] }
        }
        return { content: 'Done.', toolCalls: [] }
      },
      // No browser answers the edit's picture request here, so it gives up fast and the edit answers without one.
      glanceTimeoutMs: 50,
    })
    clean.push(() => started.close())
    const sticky = (id, content, x, y, extra = {}) => ({ id, type: 'note', x, y, w: 200, h: 200, props: { content }, ...extra })
    const board = {
      f1: { id: 'f1', type: 'frame', x: 0, y: 0, w: 800, h: 600, props: { label: 'Trip' } },
      n1: sticky('n1', 'Budget', 2000, 0),
    }
    const index = () => buildBoardIndex(buildStoreState({ shapes: Object.values(board) }))
    const key = 'turn-key-1'
    const post = (path, body) => fetch(`http://127.0.0.1:${started.port}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })

    // No turn yet: a live index for this board is refused.
    expect((await post('/api/muse/board-live', { surfaceId: 'home', key, index: index() })).status).toBe(409)

    await streamSse(started.port, { userMessage: 'add the ferry', surfaceId: 'home', boardLiveKey: key, canvasContext: { shapes: Object.values(board) } }, async (event) => {
      if (event.type !== 'action_request' || event.actionType !== 'batch') return
      // Em's note lands, and meanwhile the user drops a note into the frame.
      board.real1 = sticky('real1', 'Ferry at 9', 900, 0)
      board.u1 = sticky('u1', 'Pack snacks', 100, 100, { parentId: 'f1' })
      expect((await post('/api/muse/board-live', { surfaceId: 'home', key: 'stale', index: index() })).status).toBe(409)
      expect((await post('/api/muse/board-live', { surfaceId: 'home', key, index: index() })).status).toBe(200)
      await post('/api/muse/action-result', { actionId: event.actionId, result: { success: true, applied: 1, createdIds: ['real1'], operationResults: [{ success: true, id: 'real1' }] } })
    })

    expect(rounds).toHaveLength(2)
    expect(rounds[0]).not.toContain('while you were working')
    expect(rounds[1]).toContain([
      '[Observed on the board while you were working]',
      '- Added "Pack snacks" in frame "Trip"',
    ].join('\n'))
    expect(rounds[1].split('while you were working')[1]).not.toContain('Ferry at 9')

    const turns = await readTurnJournal(t.vault, t.ctx)
    expect(turns.at(-1).boardWhileWorking).toEqual({ notes: 1, added: 1, connected: 0, removed: 0, edited: 0, moved: 0, selection: 0 })
    // The slot closes with the turn.
    expect((await post('/api/muse/board-live', { surfaceId: 'home', key, index: index() })).status).toBe(409)
    const history = await createSurfaceStore(createVaultKv(t.vault, t.ctx)).getConversation('local', 'home')
    expect(history.some((m) => /while you were working/.test(m.content || ''))).toBe(false)
  })

  it('tells Em next turn what her last reply moved, from where to where', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const asks = []
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      jevFetch: async () => { throw new Error('offline') },
      llm: async ({ messages }) => {
        const last = messages.filter((m) => m.role === 'user').at(-1)?.content || ''
        if (asks.length === 0) {
          asks.push(last)
          return { content: '', toolCalls: [{ id: 'm1', name: 'change_board', arguments: { changes: [{ op: 'move', ids: ['n1'], x: 400, y: 280 }] } }] }
        }
        if (/No, I meant/.test(last) && !asks.some((a) => /No, I meant/.test(a))) asks.push(last)
        return { content: 'Done.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())
    const shapes = [{ id: 'n1', type: 'note', x: 0, y: 280, w: 240, h: 240, props: { content: 'Buy milk' } }]
    // The window's own code runs the list, on a real board. A glance has no page to draw on here.
    seedBoard(shapes)
    const editor = createCanvasAdapter(null)
    const answer = async (event) => {
      if (event.type !== 'action_request') return
      const result = event.actionType === 'batch' ? await executeLocalAction(editor, 'batch', event.params) : { success: true }
      await fetch(`http://127.0.0.1:${started.port}/api/muse/action-result`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ actionId: event.actionId, result }),
      })
    }

    await streamSse(started.port, { userMessage: 'Move the notes to the right.', surfaceId: 'home', canvasContext: { shapes } }, answer)
    const moved = Object.values(useCanvasStore.getState().shapes)
    expect(moved).toMatchObject([{ id: 'n1', x: 400, y: 280 }])
    await streamSse(started.port, { userMessage: 'No, I meant the blue ones.', surfaceId: 'home', canvasContext: { shapes: moved } }, answer)

    expect(asks[0]).not.toContain('What your last reply moved')
    expect(asks[1]).toContain('[What your last reply moved or resized]')
    expect(asks[1]).toContain('"Buy milk" (n1): from pos(0,280) 240×240 to pos(400,280) 240×240')
  })

  it('sends the board index, not the shapes, when the user edits during a turn', async () => {
    const shapes = { n1: { id: 'n1', type: 'note', x: 0, y: 0, w: 200, h: 200, props: { content: 'Trip plan' } } }
    let state = { shapes, selectedIds: [] }
    const editor = { store: { getState: () => state } }
    const posts = []
    const realFetch = globalThis.fetch
    globalThis.fetch = async (url, init) => {
      if (url === '/api/muse/board-live') posts.push(JSON.parse(init.body))
      return new Response('{"ok":true}')
    }
    const stop = watchBoardDuringTurn({ surfaceId: 'home', key: 'k1', editor, intervalMs: 5 })
    try {
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(posts).toHaveLength(0)
      state = { shapes: { ...shapes, u1: { id: 'u1', type: 'note', x: 300, y: 0, props: { content: 'Mine' } } }, selectedIds: [] }
      await new Promise((resolve) => setTimeout(resolve, 40))
    } finally {
      stop()
      globalThis.fetch = realFetch
    }
    expect(posts).toHaveLength(1)
    expect(posts[0]).toMatchObject({ surfaceId: 'home', key: 'k1' })
    expect(Object.keys(posts[0].index.shapes)).toEqual(['n1', 'u1'])
    expect(posts[0]).not.toHaveProperty('canvasContext')
  })

  it('reads and writes grid references', () => {
    expect(parseGridRef('E-6')).toEqual({ col: 4, row: 5, address: 'E-6' })
    expect(gridRefToPixels('A-1')).toEqual({ x: 0, y: 0 })
    expect(pixelsToGridRef(1440, 960)).toBe('D-3')
  })

  it('health reports needs-key and SSE refuses without a model', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0 })
    clean.push(() => started.close())
    const health = await fetch(`http://127.0.0.1:${started.port}/health`)
    const json = await health.json()
    expect(json.ok).toBe(true)
    expect(json.muse).toBe('needs-key')

    const stream = await readSse(started.port, '/api/muse/v2', { userMessage: 'hello' })
    expect(stream.status).toBe(200)
    expect(stream.events.some((e) => e.type === 'error' && /Add a model key/.test(e.message))).toBe(true)
  })

  it('persists surface facts into vault memory/facts.jsonl and never writes keys to the vault', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const kv = createVaultKv(t.vault, t.ctx)
    const store = createSurfaceStore(kv)
    await store.saveFact('local', { id: 'f1', text: 'Prefers fountain pens', source: 'user' })
    const factsFile = vaultPaths(t.vault).facts
    const body = await readFile(factsFile, 'utf8')
    expect(body).toMatch(/Prefers fountain pens/)
    expect(existsSync(join(t.vault, 'secrets.toml'))).toBe(false)
    expect(existsSync(vaultPaths(t.vault).config)).toBe(true)
    const config = await readFile(vaultPaths(t.vault).config, 'utf8')
    expect(config).not.toMatch(/sk-|or-/i)
  })

  it('saves keys to app-data and flips health to ready', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0 })
    clean.push(() => started.close())
    const saved = await fetch(`http://127.0.0.1:${started.port}/api/muse/keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ openrouter: 'sk-test-not-real' }),
    })
    expect((await saved.json()).muse).toBe('ready')
    const health = await fetch(`http://127.0.0.1:${started.port}/health`).then((r) => r.json())
    expect(health.muse).toBe('ready')
    expect(existsSync(join(t.vault, 'secrets.toml'))).toBe(false)
  })

  it('keeps a saved OpenRouter key when Settings only posts model slugs', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0 })
    clean.push(() => started.close())
    await fetch(`http://127.0.0.1:${started.port}/api/muse/keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ openrouter: 'sk-or-v1-keep-me' }),
    })
    const modelsOnly = await fetch(`http://127.0.0.1:${started.port}/api/muse/keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        preferredModel: 'google/gemini-3.8-flash',
        visionModel: 'google/gemini-2.5-flash-lite',
      }),
    })
    const json = await modelsOnly.json()
    expect(json.muse).toBe('ready')
    expect(json.hasOpenRouter).toBe(true)
    expect(json.conversationModel).toBe('google/gemini-3.8-flash')
  })

  it('ignores a Gemini key: LLM calls go through OpenRouter', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0 })
    clean.push(() => started.close())
    const saved = await fetch(`http://127.0.0.1:${started.port}/api/muse/keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ gemini: 'AIza-test-not-real' }),
    })
    const status = await saved.json()
    expect(status.muse).toBe('needs-key')
    expect(status).not.toHaveProperty('hasGemini')
    expect(existsSync(join(t.vault, 'secrets.toml'))).toBe(false)
  })

  it('rehydrates conversation from vault threads after app-data kv is gone', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const kv = createVaultKv(t.vault, t.ctx)
    const store = createSurfaceStore(kv)
    await store.saveConversation('local', 'home', [
      { role: 'user', content: 'remember the orange note' },
      { role: 'assistant', content: 'I will keep that nearby.' },
    ])
    await rm(join(t.root, 'appdata'), {
      recursive: true,
      force: true,
      maxRetries: 8,
      retryDelay: 25,
    })
    const restored = createSurfaceStore(createVaultKv(t.vault, t.ctx))
    const history = await restored.getConversation('local', 'home')
    expect(history.some((m) => m.content === 'remember the orange note')).toBe(true)
  })

  it('serves persisted surface conversation over HTTP', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const kv = createVaultKv(t.vault, t.ctx)
    await createSurfaceStore(kv).saveConversation('local', 'home', [
      { role: 'user', content: 'keep this orange thread' },
      { role: 'assistant', content: 'I will keep that nearby.' },
    ])
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0 })
    clean.push(() => started.close())

    const missing = await fetch(`http://127.0.0.1:${started.port}/api/muse/surface-conversation`)
    expect(missing.status).toBe(400)

    const loaded = await fetch(`http://127.0.0.1:${started.port}/api/muse/surface-conversation?surfaceId=home`)
    expect(loaded.status).toBe(200)
    const body = await loaded.json()
    expect(body.surfaceId).toBe('home')
    expect(body.count).toBeGreaterThan(1)
    expect(body.messages.some((m) => m.content === 'keep this orange thread')).toBe(true)
  })

  it('lists and deletes memory over HTTP', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0 })
    clean.push(() => started.close())
    await fetch(`http://127.0.0.1:${started.port}/api/memory`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'facts', record: { id: 'm1', text: 'keep this' } }),
    })
    const listed = await fetch(`http://127.0.0.1:${started.port}/api/memory?kind=facts`).then((r) => r.json())
    expect(listed.items.some((row) => row.id === 'm1')).toBe(true)
    await fetch(`http://127.0.0.1:${started.port}/api/memory/m1`, { method: 'DELETE' })
    const after = await fetch(`http://127.0.0.1:${started.port}/api/memory?kind=facts`).then((r) => r.json())
    expect(after.items.some((row) => row.id === 'm1')).toBe(false)
  })

  it('collects canvas context when the store holds a Set of selected ids', () => {
    const ctx = collectCanvasContext({
      store: {
        getState: () => ({
          shapes: { n1: { id: 'n1', type: 'note', props: { text: 'hi' } } },
          selectedIds: new Set(['n1']),
          camera: { x: 0, y: 0, z: 1 },
          currentPageId: 'page-1',
          pages: { 'page-1': { name: 'Page 1' } },
        }),
      },
    })
    expect(ctx.selectedIds).toEqual(['n1'])
    expect(ctx.selectedShapes.map((shape) => shape.id)).toEqual(['n1'])
    expect(JSON.stringify(ctx.selectedIds)).toBe('["n1"]')
    expect(ctx).toHaveProperty('viewport')
  })

  it('completes an Em turn when selectedIds arrive as a serialized Set', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)

    const mock = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'hello from the board' } }],
      }))
    })
    await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve))
    clean.push(() => new Promise((resolve) => mock.close(resolve)))
    const mockPort = mock.address().port
    t.ctx.env.A6_BASE_URL = `http://127.0.0.1:${mockPort}/v1`

    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0 })
    clean.push(() => started.close())
    const stream = await readSse(started.port, '/api/muse/v2', {
      userMessage: 'describe this image',
      canvasContext: {
        shapes: [{
          id: 'image-1',
          type: 'image',
          x: 0,
          y: 0,
          w: 338,
          h: 600,
          meta: { visualSummary: 'A person peering over a tablet' },
        }],
        selectedIds: ['image-1'],
        camera: { x: 0, y: 0, z: 1 },
      },
    })
    expect(stream.events.some((event) => event.type === 'error' && /selectedIds\.map/.test(event.message || ''))).toBe(false)
    expect(stream.events.some((event) => event.type === 'content' && event.content.includes('hello from the board'))).toBe(true)
    expect(stream.events.some((event) => event.type === 'done')).toBe(true)
    const history = await createSurfaceStore(createVaultKv(t.vault, t.ctx)).getConversation('local', 'home')
    expect(history.some((m) => m.role === 'user' && m.content === 'describe this image')).toBe(true)
    expect(history.some((m) => /\[SELECTED/.test(m.content || ''))).toBe(false)
  })

  it('ignores hosted MUSE_MODEL=Muse and still completes a first-user turn', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)

    let requestedModel = ''
    const mock = createServer((req, res) => {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
        requestedModel = body.model
        if (String(body.model) === 'Muse') {
          res.writeHead(404, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'Muse is not a valid model ID' } }))
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: `hello via ${body.model}` } }],
        }))
      })
    })
    await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve))
    clean.push(() => new Promise((resolve) => mock.close(resolve)))
    const mockPort = mock.address().port
    t.ctx.env.A6_BASE_URL = `http://127.0.0.1:${mockPort}/v1`
    t.ctx.env.MUSE_MODEL = 'Muse'
    t.ctx.env.MUSE_V2_MODEL = 'Muse'
    await saveModelKeys(t.vault, { preferredModel: 'Muse' }, t.ctx)

    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0 })
    clean.push(() => started.close())
    const stream = await readSse(started.port, '/api/muse/v2', { userMessage: 'hi' })
    expect(requestedModel).toBe('llama3.2')
    expect(stream.events.some((event) => event.type === 'content' && event.content.includes('hello via llama3.2'))).toBe(true)
    expect(stream.text).not.toMatch(/not a valid model ID/)
    expect(stream.events.some((event) => event.type === 'done')).toBe(true)
  })
})
