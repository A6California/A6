import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { createVaultKv } from '../src/runtime/vault-kv.js'
import { createActiveTask, getActiveTask } from '../server/agent-v2/tasks/activeTaskStore.js'
import { mergeConversationOnSave } from '../server/agent-v2/museConversationAppend.js'
import {
  filterChatLaneSkillTools,
  filterChatLaneTools,
  formatRunningWorkPrompt,
} from '../src/runtime/em-chat-lane.js'
import { toolActivityLine } from '../shared/emToolActivity.js'
import {
  __resetThreadTurnsForTests,
  appendDetachedWorkReply,
  beginChatTurn,
  beginThreadTurn,
  endChatTurn,
  endThreadTurn,
  isChatBusy,
  isThreadBusy,
  nextTurnRowId,
  threadRows,
  threadTurn,
  updateThreadRowById,
} from '../src/services/emTurnThreads.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const tool = (name) => ({ type: 'function', function: { name } })

function memoryStorage() {
  const items = new Map()
  return {
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
    clear: () => items.clear(),
  }
}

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

describe('em-chat-lane helpers', () => {
  it('filters board-mutating tools out and adds manage_running_work', () => {
    const input = [
      'observe_canvas', 'glance', 'canvas_bash', 'canvas_bash_apply',
      'change_board', 'create_canvas_image', 'manage_task', 'web_search', 'memory',
    ].map(tool)
    const names = filterChatLaneTools(input).map((t) => t.function.name)
    expect(names).toEqual(['observe_canvas', 'glance', 'canvas_bash', 'web_search', 'memory', 'manage_running_work'])
  })

  it('prevents skills from unlocking board-mutating tools on chat lane', () => {
    const unlocked = ['execute_canvas_program', 'create_shape', 'query_pathways'].map(tool)
    expect(filterChatLaneSkillTools(unlocked).map((t) => t.function.name)).toEqual(['query_pathways'])
  })

  it('formats a compact live running-work block with task, trace, and wait state', () => {
    const prompt = formatRunningWorkPrompt(
      { userMessage: 'Organize ten notes', elapsedSec: 12, latestTrace: 'Adding headings', waitingForBoard: true, approvalPending: false },
      { title: 'Now, Next, Later', steps: [{ description: 'Read notes', status: 'done' }, { description: 'Add headings', status: 'in_progress' }] },
    )
    expect(prompt).toContain('## Running work on this board')
    expect(prompt).toContain('Organize ten notes')
    expect(prompt).toContain('step 2 of 2: Add headings')
    expect(prompt).toContain('Latest activity: Adding headings')
    expect(prompt).toContain('waiting for this board to be open again')
    expect(prompt).toContain('manage_running_work')
  })

  it('gives human trace lines for manage_running_work actions', () => {
    expect(toolActivityLine('manage_running_work', { action: 'steer' })).toBe('Updating the running work.')
    expect(toolActivityLine('manage_running_work', { action: 'stop' })).toBe('Stopping the running work.')
    expect(toolActivityLine('manage_running_work', { action: 'queue_followup' })).toBe('Queuing a follow-up.')
  })
})

describe('concurrent conversation persistence (mergeConversationOnSave)', () => {
  it('keeps an interleaved work-lane reply when a chat-lane turn saved first', () => {
    const u1 = { role: 'user', content: 'Organize these notes' }
    const u2 = { role: 'user', content: 'What is kerning?' }
    const a2 = { role: 'assistant', content: 'Spacing between letter pairs.' }
    const a1 = { role: 'assistant', content: 'Sorted all ten notes into columns.' }

    // Chat Lane finished first (with U1 in history) and saved [U1, U2, A2].
    const existing = [u1, u2, a2]
    // Work Lane finished later and saves [U1, A1].
    const merged = mergeConversationOnSave(existing, [u1, a1])
    expect(merged).toEqual([u1, u2, a2, a1])
    // Repeating the same save is idempotent.
    expect(mergeConversationOnSave(merged, [u1, a1])).toEqual([u1, u2, a2, a1])
  })
})

describe('dual-lane client thread state (emTurnThreads)', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage())
    __resetThreadTurnsForTests()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('detaches empty work placeholder during concurrent chat and appends work reply at bottom', () => {
    const workRowId = nextTurnRowId('work')
    const work = beginThreadTurn('board-1', {
      userMessage: 'Organize notes',
      assistantRowId: workRowId,
      rows: [
        { role: 'user', content: 'Organize notes' },
        { role: 'assistant', content: '', _rowId: workRowId, traces: ['Reading board'] },
      ],
    })
    const chatRowId = nextTurnRowId('chat')
    const chat = beginChatTurn('board-1', {
      userRow: { role: 'user', content: 'Quick question: what is RGB?' },
      assistantRow: { role: 'assistant', content: '', _rowId: chatRowId },
    })

    expect(isThreadBusy('board-1')).toBe(true)
    expect(isChatBusy('board-1')).toBe(true)
    expect(threadTurn('board-1').detached).toBe(true)
    expect(threadTurn('board-1').detachedTraces).toEqual(['Reading board'])
    // Empty work placeholder detached cleanly so U2/A2 sit right under U1.
    expect(threadRows('board-1').map((r) => [r.role, r.content])).toEqual([
      ['user', 'Organize notes'],
      ['user', 'Quick question: what is RGB?'],
      ['assistant', ''],
    ])

    updateThreadRowById('board-1', chatRowId, (row) => ({ ...row, content: 'Red, green, blue light.' }))
    endChatTurn('board-1', chat)
    expect(isChatBusy('board-1')).toBe(false)
    expect(isThreadBusy('board-1')).toBe(true)

    appendDetachedWorkReply('board-1', {
      role: 'assistant',
      content: 'Organized the notes.',
      workLabel: 'Organize notes',
      traces: work.detachedTraces,
    })
    endThreadTurn('board-1', work)
    expect(isThreadBusy('board-1')).toBe(false)
    expect(threadRows('board-1').map((r) => [r.role, r.content])).toEqual([
      ['user', 'Organize notes'],
      ['user', 'Quick question: what is RGB?'],
      ['assistant', 'Red, green, blue light.'],
      ['assistant', 'Organized the notes.'],
    ])
  })

  it('preserves a non-empty work opening sentence under U1 when concurrent chat starts', () => {
    const workRowId = nextTurnRowId('work')
    const work = beginThreadTurn('board-2', {
      userMessage: 'Organize notes',
      assistantRowId: workRowId,
      rows: [
        { role: 'user', content: 'Organize notes' },
        { role: 'assistant', content: 'Sorting them into three columns now.', _rowId: workRowId, activity: 'Moving' },
      ],
    })
    const chatRowId = nextTurnRowId('chat')
    beginChatTurn('board-2', {
      userRow: { role: 'user', content: 'Any tip on titles?' },
      assistantRow: { role: 'assistant', content: '', _rowId: chatRowId },
    })

    expect(work.openingLength).toBe('Sorting them into three columns now.'.length)
    expect(threadRows('board-2')[1]).toEqual({ role: 'assistant', content: 'Sorting them into three columns now.' })
  })
})

describe('concurrent dual-lane Em runtime', () => {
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
    const started = await startServer(t.vault, {
      ...t.ctx,
      skipVite: true,
      port: 0,
      llm,
      jevFetch: async () => { throw new Error('offline') },
    })
    clean.push(() => started.close())
    return { t, kv, port: started.port }
  }

  it('answers an unrelated chat-lane turn while work runs, keeps stable prompt identical, and persists both turns', async () => {
    let releaseWork
    const workStarted = new Promise((resolve) => {
      releaseWork = resolve
    })
    let finishWork
    const workGate = new Promise((resolve) => {
      finishWork = resolve
    })

    let workStable = null
    let chatStable = null
    let chatLive = null
    let chatTools = []

    const { port } = await setup(async ({ messages, tools }) => {
      const userMsg = messages.at(-1)?.content || ''
      if (userMsg.includes('Build a moodboard')) {
        workStable = messages[0].content
        releaseWork()
        await workGate
        return { content: 'Moodboard is done.', toolCalls: [] }
      }
      chatStable = messages[0].content
      chatLive = messages[1].content
      chatTools = tools.map((t) => t.function.name)
      return { content: 'Kerning is the spacing between pairs of letters.', toolCalls: [] }
    })

    const workPromise = readSse(port, {
      userMessage: 'Build a moodboard',
      surfaceId: 'board-a',
      canvasContext: { shapes: [] },
    })
    await workStarted

    const chatEvents = await readSse(port, {
      userMessage: 'Quick question: what is kerning?',
      chatHistory: [{ role: 'user', content: 'Build a moodboard' }],
      surfaceId: 'board-a',
      lane: 'chat',
      canvasContext: { shapes: [] },
    })

    expect(chatEvents.some((e) => e.type === 'content' && e.content.includes('Kerning'))).toBe(true)
    expect(chatStable).toBe(workStable)
    expect(chatLive).toContain('## Running work on this board')
    expect(chatLive).toContain('Build a moodboard')
    expect(chatTools).toContain('manage_running_work')
    expect(chatTools).not.toContain('change_board')
    expect(chatTools).not.toContain('canvas_bash_apply')
    expect(chatTools).not.toContain('manage_task')

    finishWork()
    const workEvents = await workPromise
    expect(workEvents.some((e) => e.type === 'content' && e.content.includes('Moodboard is done.'))).toBe(true)

    const saved = await (await fetch(`http://127.0.0.1:${port}/api/muse/surface-conversation?surfaceId=board-a`)).json()
    expect(saved.messages.map((m) => [m.role, m.content])).toEqual([
      ['user', 'Build a moodboard'],
      ['user', 'Quick question: what is kerning?'],
      ['assistant', 'Kerning is the spacing between pairs of letters.'],
      ['assistant', 'Moodboard is done.'],
    ])
  })

  it('coordinates steer, queue_followup, and stop via manage_running_work', async () => {
    let markWorkInRound1
    const workInRound1 = new Promise((resolve) => { markWorkInRound1 = resolve })
    let releaseRound1
    const round1Gate = new Promise((resolve) => { releaseRound1 = resolve })
    let workRound = 0
    let workSawSteer = false
    let chatSteerCalls = 0
    let chatFollowupCalls = 0

    const { port } = await setup(async ({ messages }) => {
      const hasRunningBlock = messages[1]?.content?.includes('## Running work on this board')
      if (!hasRunningBlock) {
        workRound += 1
        if (workRound === 1) {
          markWorkInRound1()
          await round1Gate
          return {
            content: '',
            toolCalls: [{ id: 'tc-obs', name: 'observe_canvas', arguments: {} }],
          }
        }
        const joined = messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n')
        workSawSteer = joined.includes('Use warm tones instead')
        return { content: 'Updated with warm tones.', toolCalls: [] }
      }
      const userText = messages.findLast((m) => m.role === 'user')?.content || ''
      if (userText.includes('warm tones')) {
        chatSteerCalls += 1
        if (chatSteerCalls === 1) {
          return {
            content: '',
            toolCalls: [{ id: 'tc-steer', name: 'manage_running_work', arguments: { action: 'steer', message: 'Use warm tones instead' } }],
          }
        }
        return { content: 'Passed that along to the running work.', toolCalls: [] }
      }
      chatFollowupCalls += 1
      if (chatFollowupCalls === 1) {
        return {
          content: '',
          toolCalls: [{ id: 'tc-q', name: 'manage_running_work', arguments: { action: 'queue_followup', message: 'Add a summary title at the top' } }],
        }
      }
      return { content: 'Queued the summary title for right after.', toolCalls: [] }
    })

    const workPromise = readSse(port, {
      userMessage: 'Organize the board',
      surfaceId: 'board-coord',
      canvasContext: { shapes: [] },
    })
    await workInRound1

    const steerEvents = await readSse(port, {
      userMessage: 'Actually use warm tones instead',
      surfaceId: 'board-coord',
      lane: 'chat',
      canvasContext: { shapes: [] },
    })
    expect(steerEvents.some((e) => e.type === 'content' && e.content.includes('Passed that along'))).toBe(true)

    const followupEvents = await readSse(port, {
      userMessage: 'After that, add a summary title at the top',
      surfaceId: 'board-coord',
      lane: 'chat',
      canvasContext: { shapes: [] },
    })
    expect(followupEvents.find((e) => e.type === 'work_followup')).toMatchObject({
      type: 'work_followup',
      text: 'Add a summary title at the top',
    })

    releaseRound1()
    const workEvents = await workPromise
    expect(workSawSteer).toBe(true)
    // Internal steer notes from Chat Lane never echo back as fake user bubbles or saved user rows.
    expect(workEvents.some((e) => e.type === 'turn_messages')).toBe(false)
    const saved = await (await fetch(`http://127.0.0.1:${port}/api/muse/surface-conversation?surfaceId=board-coord`)).json()
    expect(saved.messages.some((m) => m.role === 'user' && m.content === 'Use warm tones instead')).toBe(false)
  })

  it('stops active work and marks the active task stopped when chat lane calls manage_running_work stop', async () => {
    let markWorkStarted
    const workStarted = new Promise((resolve) => { markWorkStarted = resolve })
    let stopChatRound = 0

    const { kv, port } = await setup(async ({ messages, signal }) => {
      const hasRunningBlock = messages[1]?.content?.includes('## Running work on this board')
      if (!hasRunningBlock) {
        markWorkStarted()
        await new Promise((resolve) => {
          signal?.addEventListener('abort', resolve, { once: true })
        })
        return { content: '', toolCalls: [] }
      }
      stopChatRound += 1
      if (stopChatRound === 1) {
        return {
          content: '',
          toolCalls: [{ id: 'tc-stop', name: 'manage_running_work', arguments: { action: 'stop' } }],
        }
      }
      return { content: 'Stopped it.', toolCalls: [] }
    })

    await createActiveTask(kv, {
      userId: 'local',
      surfaceId: 'board-stop',
      goal: 'Rearrange everything',
      steps: ['Group notes', 'Add headers'],
    })

    const workPromise = readSse(port, {
      userMessage: 'Rearrange everything',
      surfaceId: 'board-stop',
      canvasContext: { shapes: [] },
    })
    await workStarted

    const chatEvents = await readSse(port, {
      userMessage: 'Actually stop that',
      surfaceId: 'board-stop',
      lane: 'chat',
      canvasContext: { shapes: [] },
    })
    expect(chatEvents.some((e) => e.type === 'content' && e.content.includes('Stopped it.'))).toBe(true)
    const workEvents = await workPromise
    expect(workEvents.find((e) => e.type === 'done')?.stopped).toBe(true)

    const task = await getActiveTask(kv, 'local', 'board-stop')
    expect(task.steps[0].status).toBe('blocked')
  })

  it('falls back to a full normal turn when lane=chat arrives after work has already finished', async () => {
    let offeredTools = []
    let livePrompt = ''
    const { port } = await setup(async ({ messages, tools }) => {
      livePrompt = messages[1].content
      offeredTools = tools.map((t) => t.function.name)
      return { content: 'All set.', toolCalls: [] }
    })

    await readSse(port, {
      userMessage: 'Summarize the board',
      surfaceId: 'board-idle',
      lane: 'chat',
      canvasContext: { shapes: [] },
    })
    expect(livePrompt).not.toContain('## Running work on this board')
    expect(offeredTools).toContain('change_board')
    expect(offeredTools).not.toContain('manage_running_work')
  })
})
