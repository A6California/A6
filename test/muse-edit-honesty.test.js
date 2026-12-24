import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { rmTempRoot, tempCtx } from './helpers.js'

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
      onEvent?.(event)
    }
  }
  return events
}

describe('Em in-turn edit honesty (runtime, scripted model)', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  async function run({ toolCalls, answer }) {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const calls = []
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      emActionTimeoutMs: 300,
      jevFetch: async () => { throw new Error('offline') },
      llm: async ({ messages }) => {
        calls.push(messages.map((m) => ({ ...m })))
        if (calls.length === 1) return { content: '', toolCalls }
        return { content: 'Done.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())
    const post = (body) => fetch(`http://127.0.0.1:${started.port}/api/muse/action-result`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    const events = await streamSse(started.port, {
      userMessage: 'add the planning notes', surfaceId: 'home',
      canvasContext: { shapes: [
        { id: 'n1', type: 'note', x: 0, y: 0, props: { content: 'Launch' } },
        { id: 'n2', type: 'note', x: 300, y: 0, props: { content: 'Beta' } },
      ] },
    }, (event) => {
      if (event.type !== 'action_request') return
      const reply = answer(event)
      if (reply) post({ actionId: event.actionId, ...reply })
    })
    const last = calls.at(-1)
    const afterTools = last.slice(last.findLastIndex((m) => m.role === 'assistant' && m.toolCalls) + 1)
    return {
      toolResults: afterTools.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content)),
      notes: afterTools.filter((m) => m.role === 'user').map((m) => m.content),
      events,
    }
  }

  // Em's one change tool: a list of changes, sent to the board as one batch.
  // The board answers a batch the way the canvas does: applied, createdIds, one result per step.
  const notes = (...texts) => ({ id: 'cb1', name: 'change_board', arguments: { changes: texts.map((text, i) => ({ op: 'create', type: 'note', text, x: 300 * i, y: 300 })) } })
  const batch = (event) => (event.actionType === 'batch' ? event.params.batch.operations : null)

  it('the board never answers: nothing is claimed, and the check names each note', async () => {
    const { toolResults, notes: lines, events } = await run({
      toolCalls: [notes('Budget', 'Timeline')],
      answer: () => null, // the board never answers
    })
    expect(toolResults[0]).toMatchObject({ ok: false, landed: false, reason: 'timed out waiting for the board', confirmed: false, applied: 0 })
    // Before: "summary": "2 created. One undo step." beside ok: false.
    expect(JSON.stringify(toolResults[0])).not.toMatch(/created\. One undo|"created":/)
    expect(lines).toEqual(['[Board check] 0 of 2 edits landed. "Budget", "Timeline" (2 changes) not applied (timed out).'])
    expect(events.find((e) => e.type === 'board_check')).toMatchObject({ attempted: 2, landed: 0 })
  }, 20000)

  it('the board refuses one note of two: that one is named with the reason, never reported as done', async () => {
    const { toolResults, notes: lines } = await run({
      toolCalls: [notes('Risks', 'Owners')],
      answer: (event) => {
        const ops = batch(event)
        if (!ops) return null
        const results = ops.map((op) => (op.params?.config?.content === 'Owners'
          ? { success: false, error: 'Canvas is read-only' }
          : { success: true, id: op.params?.config?.id }))
        return { result: { success: true, applied: results.filter((r) => r.success).length, createdIds: results.filter((r) => r.success).map((r) => r.id), operationResults: results } }
      },
    })
    expect(toolResults[0]).toMatchObject({ ok: false, landed: false, confirmed: false, applied: 1 })
    expect(toolResults[0].errors.join(' ')).toMatch(/Canvas is read-only/)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^\[Board check\] 1 of 2 edits landed\. .*1 of 2 changes\) not applied \(error: .*Canvas is read-only/)
  }, 20000)

  it('says nothing extra when every edit landed', async () => {
    const { toolResults, notes: lines, events } = await run({
      toolCalls: [notes('Budget', 'Timeline')],
      answer: (event) => {
        const ops = batch(event)
        if (!ops) return null
        const results = ops.map((op) => ({ success: true, id: op.params?.config?.id }))
        return { result: { success: true, applied: results.length, createdIds: results.map((r) => r.id), operationResults: results } }
      },
    })
    expect(toolResults[0]).toMatchObject({ landed: true, confirmed: true, applied: 2 })
    expect(lines).toEqual([])
    expect(events.some((e) => e.type === 'board_check')).toBe(false)
  }, 20000)
})
