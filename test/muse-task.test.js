import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { createVaultKv } from '../src/runtime/vault-kv.js'
import { createActiveTask, getActiveTask } from '../server/agent-v2/tasks/activeTaskStore.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const STEPS = ['Group the notes into Now, Next, Later', 'Add a heading to each column', 'Check spacing']

async function readSse(port, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/v2`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  return text.split('\n')
    .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
    .map((line) => JSON.parse(line.slice(6)))
}

/** Read events as they arrive; onEvent may act mid-stream. */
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

async function post(port, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() }
}

describe('Em active task loop', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  async function setup(llm) {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const kv = createVaultKv(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0, llm, jevFetch: async () => { throw new Error('offline') } })
    clean.push(() => started.close())
    return { t, kv, port: started.port }
  }

  it('puts the active task in the next turn\'s prompt', async () => {
    const prompts = []
    const { kv, port } = await setup(async ({ messages }) => {
      prompts.push(messages[1].content)
      return { content: 'On it.', toolCalls: [] }
    })
    await createActiveTask(kv, { userId: 'local', surfaceId: 'board-a', goal: 'Organize the board into three columns', steps: STEPS })
    await readSse(port, { userMessage: 'continue', surfaceId: 'board-a', canvasContext: { shapes: [] } })
    expect(prompts[0]).toContain('## Active task')
    expect(prompts[0]).toContain('Goal: Organize the board into three columns')
    expect(prompts[0]).toContain('1. [in_progress] Group the notes into Now, Next, Later')
    expect(prompts[0]).toContain('2. [pending] Add a heading to each column')

    await readSse(port, { userMessage: 'hello', surfaceId: 'board-b', canvasContext: { shapes: [] } })
    expect(prompts[1]).not.toContain('## Active task')
  })

  it('serves the active task per board and skips a step in the store', async () => {
    const prompts = []
    const { kv, port } = await setup(async ({ messages }) => {
      prompts.push(messages[1].content)
      return { content: 'Moving on.', toolCalls: [] }
    })
    await createActiveTask(kv, { userId: 'local', surfaceId: 'board-a', goal: 'Organize', steps: STEPS })

    const got = await (await fetch(`http://127.0.0.1:${port}/api/muse/task?surfaceId=board-a`)).json()
    expect(got.task.goal).toBe('Organize')
    expect(got.task.steps.map((s) => s.status)).toEqual(['in_progress', 'pending', 'pending'])
    const none = await (await fetch(`http://127.0.0.1:${port}/api/muse/task?surfaceId=elsewhere`)).json()
    expect(none.task).toBeNull()

    const skipped = await post(port, '/api/muse/task/skip', { surfaceId: 'board-a', stepIndex: 0 })
    expect(skipped.status).toBe(200)
    expect(skipped.body.task.steps.map((s) => s.status)).toEqual(['skipped', 'in_progress', 'pending'])
    const stored = await getActiveTask(kv, 'local', 'board-a')
    expect(stored.steps[0]).toMatchObject({ status: 'skipped', note: 'Skipped by the user.' })

    await readSse(port, { userMessage: 'continue', surfaceId: 'board-a', canvasContext: { shapes: [] } })
    expect(prompts[0]).toContain('1. [skipped] Group the notes into Now, Next, Later; Skipped by the user.')
    expect(prompts[0]).toContain('2. [in_progress] Add a heading to each column')

    const bad = await post(port, '/api/muse/task/skip', { surfaceId: 'board-a', stepIndex: 9 })
    expect(bad.status).toBe(409)
  })

  it('completes the task when the person skips the last open step', async () => {
    const { kv, port } = await setup(async () => ({ content: 'ok', toolCalls: [] }))
    await createActiveTask(kv, { userId: 'local', surfaceId: 'board-a', goal: 'Two steps', steps: STEPS.slice(0, 2) })
    await post(port, '/api/muse/task/skip', { surfaceId: 'board-a', stepIndex: 0 })
    const last = await post(port, '/api/muse/task/skip', { surfaceId: 'board-a', stepIndex: 1 })
    expect(last.body.task.status).toBe('done')
    expect(await getActiveTask(kv, 'local', 'board-a')).toBeNull()
  })

  it('Stop ends the turn: no further rounds, and the step is marked stopped', async () => {
    let llmCalls = 0
    const { kv, port } = await setup(async () => {
      llmCalls += 1
      await new Promise((resolve) => setTimeout(resolve, 20))
      return { content: '', toolCalls: [{ id: `s${llmCalls}`, name: 'search_workspace', arguments: { queries: ['columns'] } }] }
    })
    await createActiveTask(kv, { userId: 'local', surfaceId: 'board-a', goal: 'Organize', steps: STEPS })
    let stopSent = false
    const events = await streamSse(port, { userMessage: 'keep searching', surfaceId: 'board-a', canvasContext: { shapes: [] } }, async (event) => {
      if (event.type === 'tool_invoked' && !stopSent) {
        stopSent = true
        const stop = await post(port, '/api/muse/stop', { surfaceId: 'board-a' })
        expect(stop.body.stopped).toBe(true)
      }
    })
    const callsAtStop = llmCalls
    expect(stopSent).toBe(true)
    expect(events.find((e) => e.type === 'done')).toMatchObject({ stopped: true })
    expect(llmCalls).toBeLessThanOrEqual(2)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(llmCalls).toBe(callsAtStop)

    const task = await getActiveTask(kv, 'local', 'board-a')
    expect(task.steps[0]).toMatchObject({ status: 'blocked', note: 'Stopped by the user.' })
    expect(events.find((e) => e.type === 'task').task.steps[0].status).toBe('blocked')
    const after = await post(port, '/api/muse/stop', { surfaceId: 'board-a' })
    expect(after.body.stopped).toBe(false)
  })

  it('tells Em between rounds when the person skipped a step mid-turn', async () => {
    const seen = []
    let calls = 0
    let port
    const { kv, port: p } = await setup(async ({ messages }) => {
      calls += 1
      seen.push(messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n'))
      if (calls === 1) {
        await post(port, '/api/muse/task/skip', { surfaceId: 'board-a', stepIndex: 1 })
        return { content: '', toolCalls: [{ id: 'm1', name: 'search_workspace', arguments: { queries: ['x'] } }] }
      }
      return { content: 'Done with step one.', toolCalls: [] }
    })
    port = p
    await createActiveTask(kv, { userId: 'local', surfaceId: 'board-a', goal: 'Organize', steps: STEPS })
    await readSse(port, { userMessage: 'go', surfaceId: 'board-a', canvasContext: { shapes: [] } })
    expect(seen[1]).toContain('Task update from the person: they skipped step 2 ("Add a heading to each column")')
  })

  it('folds a message sent mid-turn into the next step and saves it in order', async () => {
    const seen = []
    let calls = 0
    const { port } = await setup(async ({ messages }) => {
      calls += 1
      seen.push(messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n'))
      if (calls === 1) {
        // The person types while the first step runs.
        const handed = await post(port, '/api/muse/turn-message', { surfaceId: 'board-a', id: 'q-1', text: 'make it blue instead' })
        expect(handed.body.accepted).toBe(true)
        return { content: '', toolCalls: [{ id: 'm1', name: 'search_workspace', arguments: { queries: ['x'] } }] }
      }
      return { content: 'Switched to blue.', toolCalls: [] }
    })
    const events = await readSse(port, { userMessage: 'make the notes red', surfaceId: 'board-a', canvasContext: { shapes: [] } })
    expect(calls).toBe(2)
    expect(seen[0]).not.toContain('make it blue instead')
    expect(seen[1]).toContain('The person sent a new message while you were working:')
    expect(seen[1]).toContain('"make it blue instead"')
    const folded = events.find((e) => e.type === 'turn_messages')
    expect(folded.messages).toEqual([expect.objectContaining({ id: 'q-1', text: 'make it blue instead' })])
    expect(events.findIndex((e) => e.type === 'turn_messages')).toBeLessThan(events.findIndex((e) => e.type === 'done'))

    const res = await fetch(`http://127.0.0.1:${port}/api/muse/surface-conversation?surfaceId=board-a`)
    const saved = (await res.json()).messages.map(({ role, content }) => ({ role, content }))
    expect(saved).toEqual([
      { role: 'user', content: 'make the notes red' },
      { role: 'user', content: 'make it blue instead' },
      { role: 'assistant', content: 'Switched to blue.' },
    ])
    // No turn is running now: the panel keeps the message for the next turn.
    const late = await post(port, '/api/muse/turn-message', { surfaceId: 'board-a', id: 'q-2', text: 'and bigger' })
    expect(late.body.accepted).toBe(false)
  })

  it('Em answers a folded-in message in chat at her next step, in her own words', async () => {
    let calls = 0
    const { port } = await setup(async () => {
      calls += 1
      if (calls === 1) {
        await post(port, '/api/muse/turn-message', { surfaceId: 'board-a', id: 'q-1', text: 'papers or blogs are likely candidates' })
        return { content: '', toolCalls: [{ id: 'm1', name: 'search_workspace', arguments: { queries: ['x'] } }] }
      }
      if (calls === 2) {
        return { content: 'Good steer, I will lean on research papers and lab blogs.', toolCalls: [{ id: 'm2', name: 'search_workspace', arguments: { queries: ['y'] } }] }
      }
      return { content: 'Here are the updates.', toolCalls: [] }
    })
    const events = await readSse(port, { userMessage: 'triage today’s AI news', surfaceId: 'board-a', canvasContext: { shapes: [] } })
    const chat = events.filter((e) => e.type === 'content').map((e) => e.content).join('')
    expect(chat).toBe('Good steer, I will lean on research papers and lab blogs.\n\nHere are the updates.')
    const folded = events.findIndex((e) => e.type === 'turn_messages')
    const reply = events.findIndex((e) => e.type === 'content')
    expect(folded).toBeGreaterThan(-1)
    expect(reply).toBeGreaterThan(folded)
  })

  it('two messages sent during one step reach Em together, in order', async () => {
    const seen = []
    let calls = 0
    const { port } = await setup(async ({ messages }) => {
      calls += 1
      seen.push(messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n'))
      if (calls === 1) {
        await post(port, '/api/muse/turn-message', { surfaceId: 'board-a', id: 'q-1', text: 'make it blue' })
        await post(port, '/api/muse/turn-message', { surfaceId: 'board-a', id: 'q-2', text: 'and bigger' })
        return { content: '', toolCalls: [{ id: 'm1', name: 'search_workspace', arguments: { queries: ['x'] } }] }
      }
      return { content: 'Blue and bigger.', toolCalls: [] }
    })
    const events = await readSse(port, { userMessage: 'make the notes red', surfaceId: 'board-a', canvasContext: { shapes: [] } })
    expect(seen[1]).toContain('The person sent 2 new messages while you were working:\n"make it blue"\n"and bigger"')
    expect(events.filter((e) => e.type === 'turn_messages')).toHaveLength(1)
  })

  it('Stop drops the inbox: a handed-over message is never read by the stopped turn', async () => {
    let calls = 0
    const { port } = await setup(async () => {
      calls += 1
      await new Promise((resolve) => setTimeout(resolve, 20))
      return { content: '', toolCalls: [{ id: `s${calls}`, name: 'search_workspace', arguments: { queries: ['x'] } }] }
    })
    let sent = false
    const events = await streamSse(port, { userMessage: 'keep searching', surfaceId: 'board-a', canvasContext: { shapes: [] } }, async (event) => {
      if (event.type === 'tool_invoked' && !sent) {
        sent = true
        await post(port, '/api/muse/turn-message', { surfaceId: 'board-a', id: 'q-1', text: 'actually stop' })
        await post(port, '/api/muse/stop', { surfaceId: 'board-a' })
      }
    })
    expect(events.find((e) => e.type === 'done')).toMatchObject({ stopped: true })
    expect(events.some((e) => e.type === 'turn_messages')).toBe(false)
    // The panel still holds it and runs it as the next turn.
    const after = await post(port, '/api/muse/turn-message', { surfaceId: 'board-a', id: 'q-2', text: 'late' })
    expect(after.body.accepted).toBe(false)
  })

  it('a message taken back before the next step never reaches Em', async () => {
    const seen = []
    let calls = 0
    const { port } = await setup(async ({ messages }) => {
      calls += 1
      seen.push(messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n'))
      if (calls === 1) {
        await post(port, '/api/muse/turn-message', { surfaceId: 'board-a', id: 'q-1', text: 'never mind this' })
        const removed = await post(port, '/api/muse/turn-message/remove', { surfaceId: 'board-a', id: 'q-1' })
        expect(removed.body.removed).toBe(true)
        return { content: '', toolCalls: [{ id: 'm1', name: 'search_workspace', arguments: { queries: ['x'] } }] }
      }
      return { content: 'Done.', toolCalls: [] }
    })
    const events = await readSse(port, { userMessage: 'go', surfaceId: 'board-a', canvasContext: { shapes: [] } })
    expect(seen[1]).not.toContain('never mind this')
    expect(events.some((e) => e.type === 'turn_messages')).toBe(false)
  })

  it('asks before deleting several shapes and changes nothing on Cancel', async () => {
    let calls = 0
    let toolResult = null
    const { port } = await setup(async ({ messages }) => {
      calls += 1
      if (calls === 1) {
        return { content: '', toolCalls: [{ id: 'd1', name: 'change_board', arguments: { changes: [{ op: 'delete', ids: ['a', 'b', 'c', 'd'] }] } }] }
      }
      toolResult = messages.find((m) => m.role === 'tool')?.content
      return { content: 'Left them.', toolCalls: [] }
    })
    const shapes = ['a', 'b', 'c', 'd'].map((id) => ({ id, type: 'note', x: 0, y: 0, w: 100, h: 100, props: { content: `Note ${id}` } }))
    const events = await streamSse(port, { userMessage: 'delete those four notes', surfaceId: 'board-a', canvasContext: { shapes } }, async (event) => {
      if (event.type === 'approval_request') {
        expect(event.total).toBe(4)
        expect(event.counts.delete).toBe(4)
        expect(event.labels).toContain('Note a')
        const answer = await post(port, '/api/muse/approve', { approvalId: event.approvalId, approved: false })
        expect(answer.body.ok).toBe(true)
      }
    })
    expect(events.some((e) => e.type === 'approval_request')).toBe(true)
    expect(events.some((e) => e.type === 'action_request')).toBe(false)
    expect(JSON.parse(toolResult)).toMatchObject({ declined: true, applied: 0 })
  })
})
