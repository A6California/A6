import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { readTurnJournal } from '../src/runtime/turn-journal.js'
import { GLANCE_DROPPED_NOTE } from '../server/agent-v2/memory/boardGlance.js'
import { buildBoardIndex } from '../shared/boardIndex.js'
import { buildStoreState } from '../src/runtime/store-state.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'
const note = (id, content, x, y) => ({ id, type: 'note', x, y, w: 200, h: 120, props: { content } })
const base = [note('n1', 'Trip', 0, 0), note('n2', 'Budget', 400, 0)]
const circle = { id: 'd1', type: 'draw', x: -20, y: -20, w: 240, h: 160, props: { points: [] } }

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

describe('Em glance (runtime, scripted model, mocked board)', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  async function run({ shapes, script, userMessage = 'what did I just do?', baseline = true, baselineShapes = base, viewport, selectedIds = [], chatHistory = [], preferredModel, emProfile = null }) {
    const t = await tempCtx({ emProfile })
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real', ...(preferredModel ? { preferredModel } : {}) }, t.ctx)
    const calls = []
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      emActionTimeoutMs: 500,
      modelCapabilitiesFetch: async () => new Response(JSON.stringify({ data: [
        { id: preferredModel, architecture: { input_modalities: ['text', 'image'] } },
      ] })),
      jevFetch: async () => { throw new Error('offline') },
      llm: async ({ messages, tools }) => {
        calls.push({ messages: messages.map((m) => ({ ...m })), tools: tools.map((tool) => tool.function.name) })
        return script(calls.length)
      },
    })
    clean.push(() => started.close())
    const post = (path, body) => fetch(`http://127.0.0.1:${started.port}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    // Em's last reply ended on the base board.
    if (baseline) await post('/api/muse/board-mark', { surfaceId: 'home', index: buildBoardIndex(buildStoreState({ shapes: baselineShapes })) })
    const glanceRequests = []
    const events = await streamSse(started.port, { userMessage, surfaceId: 'home', chatHistory, canvasContext: { shapes, viewport, selectedIds } }, (event) => {
      if (event.type !== 'action_request') return
      if (event.actionType === 'board_glance') glanceRequests.push(event.params.plan)
      post('/api/muse/action-result', { actionId: event.actionId, result: event.actionType === 'board_glance'
        ? { dataUrl: PNG, mime: 'image/png', bytes: 70, ms: 9, cached: true }
        : { success: true, id: 'x' } })
    })
    const journal = (await readTurnJournal(t.vault, t.ctx)).filter((row) => !row.kind)
    const saved = await fetch(`http://127.0.0.1:${started.port}/api/muse/surface-conversation?surfaceId=home`).then((r) => r.json())
    return { calls, events, glanceRequests, journal, saved }
  }

  it('auto: a circled note attaches one glance to the user turn, with the key', async () => {
    const { calls, glanceRequests, journal, saved, events } = await run({
      shapes: [...base, circle],
      script: () => ({ content: 'You circled Trip.', toolCalls: [] }),
    })
    expect(calls[0].tools).toContain('glance')
    const user = calls[0].messages.at(-1)
    expect(user.role).toBe('user')
    expect(user.content[0].text).toMatch(/\[Observed on the board since your last reply\][\s\S]*what did I just do\?[\s\S]*\[Glance: changes since your last reply, area around "Trip"/)
    expect(user.content[0].text).toContain('1 = drawing (added) — id d1')
    expect(user.content[1].imageUrl.url).toBe(PNG)
    expect(glanceRequests).toHaveLength(1)
    expect(journal.at(-1).glance).toEqual({ auto: 1, tool: 0, refused: 0, failed: 0, bytes: 70, renderMs: 9, keyIdsUsed: false, imageRoundsSaved: 0 })
    // History keeps one line, never the image.
    expect(saved.messages.at(-2)).toEqual({ role: 'user', content: 'what did I just do?', at: expect.any(Number), looked: '(looked at: area around "Trip")' })
    expect(JSON.stringify(saved)).not.toContain('base64')
    expect(events.find((e) => e.type === 'glance')).toEqual({ type: 'glance', looked: '(looked at: area around "Trip")' })
  }, 20000)

  it('first encounter: an existing handwritten plan reaches the model as one image before its first reply', async () => {
    const strokes = Array.from({ length: 320 }, (_, i) => ({
      ...circle, id: `ink-${i}`, x: (i % 40) * 12, y: Math.floor(i / 40) * 30, w: 8, h: 20,
    }))
    const { calls, glanceRequests, saved } = await run({
      baseline: false, shapes: strokes, userMessage: 'Read my milestone sketch',
      script: () => ({ content: 'Here is the milestone plan.', toolCalls: [] }),
    })
    expect(glanceRequests).toHaveLength(1)
    expect(glanceRequests[0].shapeIds).toHaveLength(320)
    expect(glanceRequests[0].outlined).toHaveLength(0)
    expect(calls[0].messages.at(-1).content[1].imageUrl.url).toBe(PNG)
    expect(JSON.stringify(saved)).not.toContain('base64')
  }, 20000)

  it.each(['anthropic/claude-haiku-5.5', 'future-provider/vision-model-2099'])('can inspect unchanged navigation ink on demand with metadata-discovered %s and no selection', async (preferredModel) => {
    const strokes = Array.from({ length: 263 }, (_, i) => ({
      ...circle, id: `ink-${i}`, x: i < 237 ? (i % 30) * 12 : -900,
      y: i < 237 ? Math.floor(i / 30) * 26 : 1200, w: 8, h: 20,
    }))
    const shapes = [...strokes,
      { id: 'ellipse', type: 'primitive', x: 60, y: 60, w: 20, h: 20, props: { kind: 'ellipse' } },
      { ...base[0], id: 'walkthrough', type: 'text', x: 450, y: 20, w: 320, h: 678 },
    ]
    const { calls, glanceRequests, saved } = await run({
      // The skills control's prompt file (em-prompt.md) carries the glance-failure line checked below.
      emProfile: 'skills',
      shapes, baselineShapes: shapes, preferredModel,
      viewport: { x: 0, y: 0, width: 800, height: 800 },
      chatHistory: [
        { role: 'user', content: 'Look at my flow', looked: '(looked at: the view)' },
        { role: 'assistant', content: 'I see a navigation sketch.' },
      ],
      userMessage: 'Compare this sketch with the login-to-landing walkthrough',
      script: (n) => n === 1
        ? { content: '', toolCalls: [{ id: 'inspect', name: 'glance', arguments: { target: 'view' } }] }
        : { content: 'Here is the comparison.', toolCalls: [] },
    })
    expect(glanceRequests).toHaveLength(1)
    expect(calls[0].tools).toContain('glance')
    expect(glanceRequests[0].target).toBe('view')
    expect(glanceRequests[0].shapeIds.filter(id => id.startsWith('ink-'))).toHaveLength(237)
    expect(glanceRequests[0].shapeIds).toContain('walkthrough')
    expect(typeof calls[0].messages.at(-1).content).toBe('string')
    expect(calls[1].messages.find(m => m.role === 'tool').content.some(part => part.imageUrl?.url === PNG)).toBe(true)
    // The one prompt file says how to look; the glance tool says strokes render together as a picture.
    expect(calls[0].messages.filter(m => m.role === 'system').map(m => m.content).join('\n')).toContain('If `glance` fails, report the real reason')
    expect(JSON.stringify(saved)).not.toContain('base64')
  }, 20000)

  it.each(['I deleted them', 'The main goal is to put family information in the main feed'])('does not automatically rescan unchanged heavy ink for: %s', async (userMessage) => {
    const strokes = Array.from({ length: 320 }, (_, i) => ({
      ...circle, id: `ink-${i}`, x: (i % 40) * 12, y: Math.floor(i / 40) * 30, w: 8, h: 20,
    }))
    const shapes = [...base, ...strokes]
    const { calls, glanceRequests, saved } = await run({
      shapes, baselineShapes: userMessage === 'I deleted them'
        ? [...shapes, note('page-a', 'Styled page A', 700, 0), note('page-b', 'Styled page B', 700, 200)]
        : shapes, userMessage,
      viewport: { x: 0, y: 0, width: 800, height: 800 },
      chatHistory: [
        { role: 'user', content: 'Look at this flow', looked: '(looked at: the view)' },
        { role: 'assistant', content: 'The diagram is on the board. The styled pages are not there.' },
      ],
      script: () => ({ content: 'Understood. Let’s continue with the main feed.', toolCalls: [] }),
    })
    expect(glanceRequests).toHaveLength(0)
    expect(calls).toHaveLength(1)
    expect(typeof calls[0].messages.at(-1).content).toBe('string')
    expect(calls[0].messages.at(-1).content).toContain(userMessage)
    expect(calls[0].tools).toContain('glance')
    expect(saved.messages.at(-1).content).toContain('main feed')
  }, 20000)

  it('an unchanged off-screen sketch does not trigger a picture of an unrelated view', async () => {
    const shapes = [...base, { ...circle, x: -2000, y: -2000 }]
    const { calls, glanceRequests } = await run({
      shapes, baselineShapes: shapes, viewport: { x: 0, y: 0, width: 800, height: 600 },
      script: () => ({ content: 'The budget note is here.', toolCalls: [] }),
    })
    expect(glanceRequests).toHaveLength(0)
    expect(typeof calls[0].messages.at(-1).content).toBe('string')
  }, 20000)

  it('can inspect selected unchanged ink outside the current viewport on demand', async () => {
    const shapes = [...base, { ...circle, x: -2000, y: -2000 }]
    const { calls, glanceRequests } = await run({
      shapes, baselineShapes: shapes, selectedIds: ['d1'], viewport: { x: 0, y: 0, width: 800, height: 600 },
      script: (n) => n === 1
        ? { content: '', toolCalls: [{ id: 'inspect', name: 'glance', arguments: { target: 'selection' } }] }
        : { content: 'Here is the selected sketch.', toolCalls: [] },
    })
    expect(glanceRequests).toHaveLength(1)
    expect(glanceRequests[0].target).toBe('selection')
    expect(glanceRequests[0].shapeIds).toContain('d1')
    expect(typeof calls[0].messages.at(-1).content).toBe('string')
    expect(calls[1].messages.find(m => m.role === 'tool').content.some(part => part.imageUrl?.url === PNG)).toBe(true)
  }, 20000)

  it('text-only changes: no glance, no render request', async () => {
    const { calls, glanceRequests, journal } = await run({
      shapes: [...base, note('n3', 'Ferry at 9', 0, 300)],
      script: () => ({ content: 'You added Ferry at 9.', toolCalls: [] }),
    })
    expect(typeof calls[0].messages.at(-1).content).toBe('string')
    expect(glanceRequests).toHaveLength(0)
    expect(journal.at(-1).glance).toBeUndefined()
  }, 20000)

  it('tool: the image rides in the tool result, capped at two, and a later call used a key id', async () => {
    const glanceCall = (id) => ({ id, name: 'glance', arguments: { target: 'shapeIds', shapeIds: ['n2'] } })
    const { calls, glanceRequests, journal, events } = await run({
      // Two glances per turn is the skills control's cap; the empowered default allows more (em-profiles.test.js).
      emProfile: 'skills',
      shapes: [...base, note('n3', 'Ferry at 9', 0, 300)],
      script: (n) => {
        if (n === 1) return { content: '', toolCalls: [glanceCall('g1'), glanceCall('g2'), glanceCall('g3')] }
        if (n === 2) return { content: '', toolCalls: [{ id: 'u1', name: 'change_board', arguments: { changes: [{ op: 'update', ids: ['n2'], color: 'green' }] } }] }
        return { content: 'Done.', toolCalls: [] }
      },
    })
    const tools = calls[1].messages.filter((m) => m.role === 'tool')
    expect(tools).toHaveLength(3)
    expect(tools[0].content[0].type).toBe('text')
    expect(JSON.parse(tools[0].content[0].text)).toMatchObject({ ok: true })
    expect(tools[0].content[1].text).toContain('1 = note "Budget" — id n2')
    expect(tools[0].content[2].imageUrl.url).toBe(PNG)
    expect(JSON.parse(tools[2].content)).toEqual({ ok: false, reason: 'limit reached: 2 glances per turn' })
    expect(glanceRequests).toHaveLength(2)
    // The SSE copy of the result never carries the image.
    const invoked = events.filter((e) => e.type === 'tool_invoked' && e.name === 'glance')
    expect(JSON.stringify(invoked)).not.toContain('base64')
    expect(journal.at(-1).glance).toMatchObject({ auto: 0, tool: 2, refused: 1, keyIdsUsed: true, imageRoundsSaved: 2 })
  }, 20000)

  const imagesIn = (messages) => messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((p) => p?.type === 'image_url').length
  const NOTE = GLANCE_DROPPED_NOTE

  it('auto, 3 rounds: the picture is sent in round 1 only; later rounds keep the key', async () => {
    const { calls, journal } = await run({
      shapes: [...base, circle],
      script: (n) => {
        if (n === 1) return { content: '', toolCalls: [{ id: 'u1', name: 'change_board', arguments: { changes: [{ op: 'update', ids: ['d1'], color: 'green' }] } }] }
        if (n === 2) return { content: '', toolCalls: [{ id: 'u2', name: 'change_board', arguments: { changes: [{ op: 'update', ids: ['n1'], color: 'green' }] } }] }
        return { content: 'Coloured both.', toolCalls: [] }
      },
    })
    expect(calls).toHaveLength(3)
    expect(calls.map((c) => imagesIn(c.messages))).toEqual([1, 0, 0])
    const user = calls[2].messages.find((m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('[Glance:'))
    expect(user.content).toContain('1 = drawing (added) — id d1')
    expect(user.content.endsWith(`\n${NOTE}`)).toBe(true)
    expect(journal.at(-1).glance).toMatchObject({ auto: 1, imageRoundsSaved: 2 })
  }, 20000)

  it('tool, 3 rounds: the picture is sent in the round after the call only', async () => {
    const { calls, journal } = await run({
      shapes: [...base, note('n3', 'Ferry at 9', 0, 300)],
      script: (n) => {
        if (n === 1) return { content: '', toolCalls: [{ id: 'g1', name: 'glance', arguments: { target: 'shapeIds', shapeIds: ['n2'] } }] }
        if (n === 2) return { content: '', toolCalls: [{ id: 'u1', name: 'change_board', arguments: { changes: [{ op: 'update', ids: ['n2'], color: 'green' }] } }] }
        return { content: 'Done.', toolCalls: [] }
      },
    })
    expect(calls).toHaveLength(3)
    expect(calls.map((c) => imagesIn(c.messages))).toEqual([0, 1, 0])
    const tool = calls[2].messages.find((m) => m.role === 'tool' && m.toolCallId === 'g1')
    expect(tool.content).toContain('1 = note "Budget" — id n2')
    expect(tool.content.endsWith(`\n${NOTE}`)).toBe(true)
    expect(journal.at(-1).glance).toMatchObject({ tool: 1, keyIdsUsed: true, imageRoundsSaved: 1 })
  }, 20000)
})
