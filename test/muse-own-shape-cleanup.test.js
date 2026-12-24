import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { executeLocalAction } from '../src/services/museLocalClient.js'
import { rmTempRoot, tempCtx } from './helpers.js'
import { seedBoard } from './support/bridgeOnBoard.js'

// Without an Apply click a turn waits on the card for APPROVAL_TIMEOUT_MS
// (10 min); give up long before that so a regression fails fast.
const TURN_DEADLINE_MS = 8000

async function streamSse(port, body, onEvent) {
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/v2`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TURN_DEADLINE_MS),
  })
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  const events = []
  let buffer = ''
  try {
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
        onEvent?.(event)
      }
    }
  } catch (error) {
    if (error?.name !== 'TimeoutError') throw error
    events.push({ type: 'test_deadline' })
  }
  return events
}

const userNotes = [
  { id: 'n1', type: 'note', x: 120, y: 420, props: { content: 'Trip ideas for spring' } },
  { id: 'n2', type: 'note', x: 400, y: 420, props: { content: 'Call Anna about the venue' } },
  { id: 'n3', type: 'note', x: 680, y: 420, props: { content: 'Moodboard: warm light' } },
]

// Em's change_board calls. A round is a list of calls, or a function of the last tool result
// (Em reads the new ids from what change_board returned, as she does on the real board).
const make = (id, ...texts) => ({ id, name: 'change_board', arguments: { changes: texts.map((text) => ({ op: 'create', type: 'note', text, ref: text.toLowerCase() })) } })
const del = (id, ids) => ({ id, name: 'change_board', arguments: { changes: [{ op: 'delete', ids }] } })
const newIds = (last) => (last?.created || []).map((item) => item.id)

describe('Em tidying its own fresh work (runtime, scripted model)', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  async function run(rounds, body = {}) {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    let round = 0
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      emActionTimeoutMs: 300,
      jevFetch: async () => { throw new Error('offline') },
      llm: async ({ messages }) => {
        const tool = [...messages].reverse().find((m) => m.role === 'tool')
        const last = tool ? JSON.parse(tool.content) : null
        const step = rounds[round++] || []
        const toolCalls = typeof step === 'function' ? step(last) : step
        return { content: toolCalls.length ? '' : 'Done.', toolCalls }
      },
    })
    clean.push(() => started.close())
    const post = (body) => fetch(`http://127.0.0.1:${started.port}/api/muse/action-result`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    // The window's own code runs each list, on a real board with the person's notes.
    seedBoard(userNotes)
    const editor = createCanvasAdapter(null)
    const created = []
    const deleted = []
    const batches = []
    const startedAt = Date.now()
    const events = await streamSse(started.port, {
      userMessage: 'draw a diagram of how a podcast episode goes from idea to published',
      surfaceId: 'home',
      canvasContext: { shapes: userNotes },
      ...body,
    }, (event) => {
      if (event.type === 'approval_request') {
        fetch(`http://127.0.0.1:${started.port}/api/muse/approve`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ approvalId: event.approvalId, approved: false }),
        })
        return
      }
      if (event.type !== 'action_request') return
      if (event.actionType === 'batch') {
        const ops = event.params.batch.operations
        batches.push(event.params.batch)
        const made = ops.filter((op) => op.actionType === 'create').map((op) => op.params.config.id)
        created.push(...made)
        for (const op of ops) if (op.params?.operation === 'delete') deleted.push(...op.params.targets)
        executeLocalAction(editor, 'batch', event.params).then((result) => post({ actionId: event.actionId, result }))
      } else {
        post({ actionId: event.actionId, result: { success: true } })
      }
    })
    return { events, created, deleted, batches, ms: Date.now() - startedAt }
  }

  it('deletes three shapes Em made this turn without an Apply card, and the turn finishes', async () => {
    // The live trace that hung: one delete, more drafting, then two more deletes
    // of Em's own fresh shapes = 3 deletes in the step, which used to ask.
    const { events, created, deleted, ms } = await run([
      [make('c1', 'Draft')],
      (last) => [del('d1', newIds(last))],
      [make('c2', 'Frame', 'Idea')],
      (last) => [del('d2', newIds(last))],
    ])
    expect(events.some((e) => e.type === 'approval_request')).toBe(false)
    expect(events.some((e) => e.type === 'test_deadline')).toBe(false)
    expect(events.at(-1)).toMatchObject({ type: 'done', conversationPersisted: true })
    expect(created).toHaveLength(3)
    expect(deleted).toEqual(created)
    expect(ms).toBeLessThan(TURN_DEADLINE_MS)
  }, 20000)

  it('still asks before deleting three notes that were on the board', async () => {
    const { events, deleted } = await run([
      [make('c1', 'Draft')],
      (last) => [del('d1', [...newIds(last), 'n1', 'n2', 'n3'])],
    ])
    const ask = events.find((e) => e.type === 'approval_request')
    expect(ask).toMatchObject({ counts: { delete: 3 } })
    expect(ask.labels).toEqual(['Trip ideas for spring', 'Call Anna about the venue', 'Moodboard: warm light'])
    // Draft was added in an earlier call and has landed: the card does not say it "adds" it.
    expect(ask.counts.create).toBe(0)
    expect(events.find((e) => e.type === 'approval_settled')).toMatchObject({ outcome: 'declined' })
    expect(deleted).toEqual([])
    expect(events.at(-1)).toMatchObject({ type: 'done' })
  }, 20000)

  it('skills change_board asks before deleting three of the person\'s notes, counted on the batch', async () => {
    const { events, batches } = await run([
      [{ id: 'cb1', name: 'change_board', arguments: { goal: 'Clear notes', changes: [{ op: 'delete', ids: ['n1', 'n2', 'n3'] }] } }],
    ])
    const ask = events.find((e) => e.type === 'approval_request')
    expect(ask).toMatchObject({ counts: { delete: 3 }, goal: 'Clear notes' })
    expect(events.find((e) => e.type === 'approval_settled')).toMatchObject({ outcome: 'declined' })
    // Declined: the batch never reached the board.
    expect(batches).toEqual([])
    expect(events.at(-1)).toMatchObject({ type: 'done' })
  }, 20000)
})
