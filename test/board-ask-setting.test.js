import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { approvalRuleFor, readBoardAsk, saveBoardAsk } from '../src/runtime/board-ask-setting.js'
import { needsApproval } from '../src/runtime/bulk-approval.js'
import { rmTempRoot, tempCtx } from './helpers.js'

/**
 * A6-611: the person sets, per board, when Em asks before changing it.
 * New boards start at "ask before deleting several of my things". The other
 * two choices are "only ask before what undo can't fix" and "never ask on
 * this board". These tests run the real runtime with a scripted model: Em
 * deletes three of the person's notes, and the Apply card shows or it does not.
 */

const TURN_DEADLINE_MS = 8000
const threeDeletes = { counts: { create: 0, update: 0, move: 0, delete: 3 }, total: 3 }
const yourNotes = [
  { id: 'n1', type: 'note', x: 120, y: 420, props: { content: 'Flights' } },
  { id: 'n2', type: 'note', x: 400, y: 420, props: { content: 'Hotel' } },
  { id: 'n3', type: 'note', x: 680, y: 420, props: { content: 'Budget' } },
]

const clean = []
afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

async function vault() {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  await initVault(t.vault, t.ctx)
  return t
}

describe('the choice, stored per board', () => {
  it('a board nobody set starts at asking before deleting several', async () => {
    const t = await vault()
    expect(await readBoardAsk(t.vault, 'project-trip', t.ctx)).toBe('several')
  })

  it('each board keeps its own choice', async () => {
    const t = await vault()
    await saveBoardAsk(t.vault, 'project-trip', 'never', t.ctx)
    await saveBoardAsk(t.vault, 'project-work', 'undo', t.ctx)
    expect(await readBoardAsk(t.vault, 'project-trip', t.ctx)).toBe('never')
    expect(await readBoardAsk(t.vault, 'project-work', t.ctx)).toBe('undo')
    expect(await readBoardAsk(t.vault, 'home', t.ctx)).toBe('several')
  })

  it('going back to the start choice is saved too', async () => {
    const t = await vault()
    await saveBoardAsk(t.vault, 'home', 'never', t.ctx)
    await saveBoardAsk(t.vault, 'home', 'several', t.ctx)
    expect(await readBoardAsk(t.vault, 'home', t.ctx)).toBe('several')
  })

  it('an unknown choice is refused and the board keeps what it had', async () => {
    const t = await vault()
    await saveBoardAsk(t.vault, 'home', 'undo', t.ctx)
    await expect(saveBoardAsk(t.vault, 'home', 'sometimes', t.ctx)).rejects.toThrow(/several, undo, never/)
    expect(await readBoardAsk(t.vault, 'home', t.ctx)).toBe('undo')
  })
})

describe('what each choice means for the Apply card', () => {
  it('"ask before deleting several" keeps the profile rule: three deletes ask', () => {
    expect(needsApproval(threeDeletes, approvalRuleFor('deletes', 'several'))).toBe(true)
  })

  it('"only ask before what undo can\'t fix" and "never ask" do not ask about changes undo covers', () => {
    expect(needsApproval(threeDeletes, approvalRuleFor('deletes', 'undo'))).toBe(false)
    expect(needsApproval(threeDeletes, approvalRuleFor('deletes', 'never'))).toBe(false)
  })
})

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

describe('Em on a board, with each choice (runtime, scripted model)', () => {
  /** Set the board's choice the way Settings does, then Em deletes the person's three notes. Cancel any card. */
  async function emDeletesThree(choice) {
    const t = await vault()
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    let round = 0
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      emActionTimeoutMs: 300,
      jevFetch: async () => { throw new Error('offline') },
      llm: async () => (round++ === 0
        ? { content: '', toolCalls: [{ id: 'cb1', name: 'change_board', arguments: { goal: 'Clear the notes', changes: [{ op: 'delete', ids: ['n1', 'n2', 'n3'] }] } }] }
        : { content: 'Done.', toolCalls: [] }),
    })
    clean.push(() => started.close())
    const base = `http://127.0.0.1:${started.port}`
    const json = { 'content-type': 'application/json' }
    if (choice) {
      const saved = await fetch(`${base}/api/muse/board-ask`, { method: 'POST', headers: json, body: JSON.stringify({ canvasId: 'home', choice }) })
      expect(saved.status).toBe(200)
    }
    const deleted = []
    const events = await streamSse(started.port, { userMessage: 'clear these notes', surfaceId: 'home', canvasContext: { shapes: yourNotes } }, (event) => {
      if (event.type === 'approval_request') {
        fetch(`${base}/api/muse/approve`, { method: 'POST', headers: json, body: JSON.stringify({ approvalId: event.approvalId, approved: false }) })
        return
      }
      if (event.type !== 'action_request') return
      const ops = event.params?.batch?.operations || []
      for (const op of ops) if (op.params?.operation === 'delete') deleted.push(...op.params.targets)
      fetch(`${base}/api/muse/action-result`, {
        method: 'POST', headers: json,
        body: JSON.stringify({ actionId: event.actionId, result: { success: true, applied: ops.length, createdIds: [], operationResults: ops.map(() => ({ success: true })) } }),
      })
    })
    expect(events.some((e) => e.type === 'test_deadline')).toBe(false)
    return { asked: events.some((e) => e.type === 'approval_request'), deleted, base }
  }

  it('a board nobody set asks before deleting three of your notes', async () => {
    const { asked, deleted } = await emDeletesThree(null)
    expect(asked).toBe(true)
    expect(deleted).toEqual([])
  }, 20000)

  it('"ask before deleting several" asks before deleting three of your notes', async () => {
    const { asked, deleted } = await emDeletesThree('several')
    expect(asked).toBe(true)
    expect(deleted).toEqual([])
  }, 20000)

  it('"only ask before what undo can\'t fix" deletes the three without asking', async () => {
    const { asked, deleted } = await emDeletesThree('undo')
    expect(asked).toBe(false)
    expect(deleted).toEqual(['n1', 'n2', 'n3'])
  }, 20000)

  it('"never ask on this board" deletes the three without asking', async () => {
    const { asked, deleted, base } = await emDeletesThree('never')
    expect(asked).toBe(false)
    expect(deleted).toEqual(['n1', 'n2', 'n3'])
    // Settings reads the same choice back.
    expect(await (await fetch(`${base}/api/muse/board-ask?canvasId=home`)).json()).toEqual({ canvasId: 'home', choice: 'never' })
  }, 20000)
})
