import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { ANSWER_NOTE, CHECKIN_EVERY_MS, CHECKIN_NOTE, startFeedbackCheckin } from '../src/runtime/feedback-checkin.js'
import { rmTempRoot, tempCtx } from './helpers.js'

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
      onEvent?.(event)
    }
  }
  return events
}

const create = (text) => ({ id: 'c1', name: 'change_board', arguments: { changes: [{ op: 'create', type: 'note', text }] } })
const changeBoardNote = (text) => ({ id: 'cb1', name: 'change_board', arguments: { changes: [{ op: 'create', type: 'note', text }] } })
const reactCall = (reaction, id = 'r1') => ({ id, name: 'react_to_message', arguments: { reaction } })

describe('Em on the conversation (runtime, scripted model)', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  async function server({ env = {}, clock } = {}) {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const calls = []
    let plan = []
    const started = await startServer(t.vault, {
      ...t.ctx, env: { ...t.env, ...env }, skipVite: true, port: 0,
      emActionTimeoutMs: 300,
      ...(clock ? { clock } : {}),
      jevFetch: async () => { throw new Error('offline') },
      llm: async ({ messages }) => {
        calls.push(messages.map((m) => ({ ...m })))
        const step = plan.shift()
        if (typeof step === 'function') return step()
        return step || { content: 'Done.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())
    const post = (body) => fetch(`http://127.0.0.1:${started.port}/api/muse/action-result`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    async function turn(userMessage, { steps = [], chatHistory, land = true } = {}) {
      plan = [...steps]
      const from = calls.length
      const events = await streamSse(started.port, { userMessage, surfaceId: 'home', chatHistory, canvasContext: { shapes: [] } }, (event) => {
        if (event.type !== 'action_request' || !land) return
        // A batch answers the way the canvas does: how many steps landed and the new ids.
        const ops = event.params?.batch?.operations
        post({ actionId: event.actionId, result: ops
          ? { success: true, applied: ops.length, createdIds: ops.filter((op) => op.actionType === 'create').map((op) => op.params.config.id), operationResults: ops.map(() => ({ success: true })) }
          : { id: 'real-1', success: true } })
      })
      const seen = calls.slice(from)
      return {
        events,
        notes: seen.flatMap((msgs) => msgs.filter((m) => m.role === 'user').map((m) => m.content)),
        seen,
      }
    }
    const saved = () => fetch(`http://127.0.0.1:${started.port}/api/muse/surface-conversation?surfaceId=home`).then((r) => r.json())
    // A message the person sends while Em works (the panel's hand-off).
    const handIn = (id, text) => fetch(`http://127.0.0.1:${started.port}/api/muse/turn-message`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ surfaceId: 'home', id, text }),
    }).then((r) => r.json())
    return { turn, saved, handIn }
  }

  it('puts Em\'s ✓ on your message when the board change landed, and only then', async () => {
    const s = await server()
    const done = await s.turn('add a Budget note', { steps: [{ content: '', toolCalls: [create('Budget')] }] })
    expect(done.events).toContainEqual({ type: 'em_reaction', on: 'user', reaction: 'done' })
    let rows = (await s.saved()).messages
    expect(rows.at(-2)).toMatchObject({ role: 'user', content: 'add a Budget note', reactions: [{ id: 'done', by: 'em' }] })

    const talk = await s.turn('what do you think of it?', { chatHistory: rows.map(({ role, content }) => ({ role, content })) })
    expect(talk.events.some((e) => e.type === 'em_reaction')).toBe(false)
    rows = (await s.saved()).messages
    expect(rows.at(-2).reactions).toBeUndefined()
    // The earlier ✓ survived the next save.
    expect(rows[0].reactions).toEqual([{ id: 'done', by: 'em' }])
  }, 20000)

  it('puts Em\'s ✓ on the message you sent while Em worked, since Em acted on that one', async () => {
    const s = await server()
    await s.turn('Draw a mind map about learning Norwegian', {
      steps: [
        async () => {
          expect((await s.handIn('q-1', 'Actually, make it about hiking in Lofoten instead')).accepted).toBe(true)
          return { content: '', toolCalls: [{ id: 's1', name: 'search_workspace', arguments: { queries: ['x'] } }] }
        },
        { content: '', toolCalls: [create('Hiking in Lofoten')] },
        { content: 'Made it about hiking in Lofoten.', toolCalls: [] },
      ],
    })
    const rows = (await s.saved()).messages
    expect(rows.map(({ role, content }) => [role, content])).toEqual([
      ['user', 'Draw a mind map about learning Norwegian'],
      ['user', 'Actually, make it about hiking in Lofoten instead'],
      ['assistant', 'Made it about hiking in Lofoten.'],
    ])
    expect(rows[0].reactions).toBeUndefined()
    expect(rows[1].reactions).toEqual([{ id: 'done', by: 'em' }])
  }, 20000)

  it('Em reacts back to your message via react_to_message, broadcasts live, persists, and keeps traces quiet', async () => {
    const s = await server({ env: { A6_EM_PROFILE: 'skills' } })
    const reacted = await s.turn('What if we split onboarding into two tiny steps?', {
      steps: [
        { content: '', toolCalls: [reactCall('idea')] },
        { content: 'Splitting onboarding into two tiny steps cuts the friction right away.', toolCalls: [] },
      ],
    })
    expect(reacted.events).toContainEqual({ type: 'em_reaction', on: 'user', reaction: 'idea' })
    expect(reacted.events.some((e) => e.type === 'em_reaction' && e.reaction === 'done')).toBe(false)
    // Quiet gesture: no noisy "Using react to message" thinking trace.
    expect(reacted.events.filter((e) => e.type === 'thinking' && !e.transient).map((e) => e.text).filter(Boolean)).toEqual([])

    let rows = (await s.saved()).messages
    expect(rows.at(-2)).toMatchObject({
      role: 'user',
      content: 'What if we split onboarding into two tiny steps?',
      reactions: [{ id: 'idea', by: 'em' }],
    })

    // Surviving the next turn save + coexisting with ✓ when a board change also lands.
    const both = await s.turn('Love that, put it on the board', {
      chatHistory: rows.map(({ role, content }) => ({ role, content })),
      steps: [
        { content: '', toolCalls: [reactCall('heart'), changeBoardNote('Two-step onboarding')] },
        { content: 'Added the note.', toolCalls: [] },
      ],
    })
    expect(both.events).toContainEqual({ type: 'em_reaction', on: 'user', reaction: 'heart' })
    expect(both.events).toContainEqual({ type: 'em_reaction', on: 'user', reaction: 'done' })
    rows = (await s.saved()).messages
    expect(rows[0].reactions).toEqual([{ id: 'idea', by: 'em' }])
    expect(rows[2].reactions).toEqual([{ id: 'heart', by: 'em' }, { id: 'done', by: 'em' }])
  }, 20000)

  it('caps Em at one expressive reaction per turn and rejects disallowed glyphs like down or done', async () => {
    const s = await server({ env: { A6_EM_PROFILE: 'skills' } })
    const capped = await s.turn('Sounds like a plan!', {
      steps: [
        { content: '', toolCalls: [reactCall('down', 'r0'), reactCall('done', 'r1'), reactCall('check', 'r2'), reactCall('heart', 'r3')] },
        { content: 'Locked in.', toolCalls: [] },
      ],
    })
    const emEvents = capped.events.filter((e) => e.type === 'em_reaction')
    expect(emEvents).toEqual([{ type: 'em_reaction', on: 'user', reaction: 'check' }])
    const rows = (await s.saved()).messages
    expect(rows.at(-2).reactions).toEqual([{ id: 'check', by: 'em' }])
  }, 20000)

  it('Em reads your reactions on its replies; the vault keeps them only as reactions', async () => {
    const s = await server()
    const history = [
      { role: 'user', content: 'name it' },
      { role: 'assistant', content: 'Call it Kiln.', reacted: ['heart', 'up'] },
    ]
    const { seen } = await s.turn('ok, and the tagline?', { chatHistory: history })
    const firstRound = seen[0]
    const reply = firstRound.find((m) => m.role === 'assistant' && String(m.content).startsWith('Call it Kiln.'))
    expect(reply.content).toBe('Call it Kiln.\n\n(they reacted to this reply: love it, helpful)')
    const rows = (await s.saved()).messages
    expect(rows[1]).toEqual({ role: 'assistant', content: 'Call it Kiln.' })
  }, 20000)

  it('feedback check-in: asks after a landed change, logs the answer next turn, then waits a week', async () => {
    let now = new Date('2026-10-04T15:00:00Z')
    const s = await server({ env: { A6_FEEDBACK_CHECKIN: '1' }, clock: () => now })
    const first = await s.turn('add a Budget note', { steps: [{ content: '', toolCalls: [create('Budget')] }] })
    expect(first.notes).toContain(CHECKIN_NOTE)

    const answer = await s.turn('honestly it was a bit slow')
    // The note leads their message in the same turn, so the message is the last thing read.
    const said = answer.notes.find((note) => typeof note === 'string' && note.includes(ANSWER_NOTE))
    expect(said).toBeDefined()
    expect(said.indexOf(ANSWER_NOTE)).toBeLessThan(said.indexOf('honestly it was a bit slow'))

    now = new Date('2026-10-06T15:00:00Z')
    const later = await s.turn('add a Timeline note', { steps: [{ content: '', toolCalls: [create('Timeline')] }] })
    expect(later.notes).not.toContain(CHECKIN_NOTE)
    expect(later.notes.some((note) => typeof note === 'string' && note.includes(ANSWER_NOTE))).toBe(false)
  }, 30000)

  it('feedback check-in never asks on a turn with no landed change', async () => {
    const s = await server({ env: { A6_FEEDBACK_CHECKIN: '1' } })
    const missed = await s.turn('add a Budget note', { steps: [{ content: '', toolCalls: [create('Budget')] }], land: false })
    expect(missed.notes).not.toContain(CHECKIN_NOTE)
  }, 20000)
})

describe('startFeedbackCheckin', () => {
  function memoryKv() {
    const map = new Map()
    return { get: async (k) => map.get(k) ?? null, set: async (k, v) => { map.set(k, v); return 'OK' } }
  }

  it('offers once per turn and once per week; the answer window closes after a day', async () => {
    const kv = memoryKv()
    let t = 1_000_000
    const now = () => t
    const a = await startFeedbackCheckin({ kv, now })
    expect(await a.answerNote()).toBeNull()
    expect(await a.offerNote(false)).toBeNull()
    expect(await a.offerNote(true)).toBe(CHECKIN_NOTE)
    expect(await a.offerNote(true)).toBeNull()

    t += 2 * 24 * 60 * 60 * 1000 // two days later: the question went unanswered
    const b = await startFeedbackCheckin({ kv, now })
    expect(await b.answerNote()).toBeNull()
    expect(await b.offerNote(true)).toBeNull()

    t += CHECKIN_EVERY_MS
    const c = await startFeedbackCheckin({ kv, now })
    expect(await c.offerNote(true)).toBe(CHECKIN_NOTE)
  })

  it('does nothing when turned off', async () => {
    const a = await startFeedbackCheckin({ kv: memoryKv(), enabled: false })
    expect(await a.offerNote(true)).toBeNull()
    expect(await a.answerNote()).toBeNull()
  })
})
