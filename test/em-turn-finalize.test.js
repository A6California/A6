import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { createVaultKv } from '../src/runtime/vault-kv.js'
import { createSurfaceStore } from '../server/agent-v2/memory/surfaceStore.js'
import { createEditLedger } from '../server/agent-v2/memory/editsLanded.js'
import { createEmTurnReactions } from '../src/runtime/em-turn-reactions.js'
import { readTurnJournal } from '../src/runtime/turn-journal.js'
import { vaultPaths } from '../src/lib/paths.js'
import {
  FAILED_TURN_LANDED_NOTICE,
  FAILED_TURN_UNCHANGED_NOTICE,
  failedTurnNotice,
  finalizeFailedTurn,
  voicePersistHistory,
} from '../src/runtime/em-turn-finalize.js'
import { rmTempRoot, tempCtx } from './helpers.js'

function makeTurnHarness({
  userMessage = 'Add a sticky note',
  effectiveHistory = [],
  historyLoaded = true,
  storedHistory = [],
  saveImpl = null,
  landed = false,
  foldedMessages = [],
} = {}) {
  let savedConversation = [...storedHistory]
  const events = []
  const journalRows = []
  const traces = []
  const sse = { write: (event) => events.push(event) }
  const emReactions = createEmTurnReactions({ sse })
  const surfaceStore = {
    getConversation: vi.fn(async () => savedConversation),
    saveConversation: vi.fn(async (_userId, _surfaceId, rows) => {
      if (saveImpl) return saveImpl(rows)
      savedConversation = rows
      return { conversation: rows }
    }),
  }
  const edits = landed
    ? { finish: () => ({ at: new Date().toISOString(), entries: [{ confirmed: true, tool: 'change_board' }] }) }
    : createEditLedger({ index: { shapes: {} } })
  const state = {
    sse,
    edits,
    effectiveHistory,
    historyLoaded,
    foldedMessages,
    emReactions,
    boardNow: null,
    storeState: null,
    glance: { historyLine: () => null },
    turn: { signal: { aborted: false } },
    conversationPersisted: false,
    landedEdit: false,
  }
  const boot = {
    userId: 'local',
    surfaceId: 'project-test',
    threadSurfaceId: 'project-test',
    userMessage,
    turnId: '11111111-1111-4111-8111-111111111111',
    surfaceStore,
    journal: vi.fn(async (partial) => {
      journalRows.push(partial)
      return partial
    }),
    sendTrace: vi.fn((row, extra) => traces.push({ row, extra })),
  }
  return { state, boot, events, journalRows, traces, surfaceStore, getSaved: () => savedConversation }
}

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

describe('failedTurnNotice', () => {
  it('hides raw internal errors and reflects whether a board edit landed', () => {
    const raw = new TypeError('result?.ids is not iterable\n    at listedIds (/Users/dev/loop.js:285)')
    expect(failedTurnNotice(raw, { landed: false })).toBe(FAILED_TURN_UNCHANGED_NOTICE)
    expect(failedTurnNotice(raw, { landed: true })).toBe(FAILED_TURN_LANDED_NOTICE)
    expect(FAILED_TURN_LANDED_NOTICE).not.toMatch(/board is unchanged/i)
    expect(FAILED_TURN_LANDED_NOTICE).not.toMatch(/TypeError|iterable|listedIds|\/Users\//)
  })

  it('preserves user-facing BadBaseUrlError text and humanizes missing asar module errors', () => {
    const badUrl = new Error('The model address must start with http:// or https://.')
    badUrl.name = 'BadBaseUrlError'
    expect(failedTurnNotice(badUrl)).toBe('The model address must start with http:// or https://.')

    const asar = new Error("Cannot find module '/Applications/A6.app/Contents/Resources/app.asar/foo.js'")
    expect(failedTurnNotice(asar)).toMatch(/npm run desktop/)
    expect(failedTurnNotice(asar)).not.toMatch(/app\.asar/)
  })
})

describe('finalizeFailedTurn (A6-583)', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  it('persists the user message and clean notice, logs raw error, and emits conversationPersisted: true', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)

    const h = makeTurnHarness({
      userMessage: 'Summarize the Q3 roadmap',
      effectiveHistory: [
        { role: 'user', content: 'Earlier note', reacted: ['up'] },
        { role: 'assistant', content: 'Got it.' },
      ],
    })
    const error = new TypeError('result?.ids is not iterable')

    await finalizeFailedTurn({ error, state: h.state, boot: h.boot, vaultRoot: t.vault, startedAt: 1000, turnId: h.boot.turnId, ctx: t.ctx })

    expect(h.surfaceStore.saveConversation).toHaveBeenCalledTimes(1)
    const saved = h.getSaved()
    expect(saved).toHaveLength(4)
    expect(saved[0]).toEqual({ role: 'user', content: 'Earlier note' })
    expect(saved[2]).toMatchObject({ role: 'user', content: 'Summarize the Q3 roadmap', at: 1000 })
    expect(saved[3]).toMatchObject({ role: 'assistant', content: FAILED_TURN_UNCHANGED_NOTICE, turnId: h.boot.turnId })
    expect(JSON.stringify(saved)).not.toContain('is not iterable')

    expect(h.journalRows[0]).toEqual({ ok: false, error: 'result?.ids is not iterable', conversationPersisted: true })
    expect(h.events.find((e) => e.type === 'error')).toEqual({ type: 'error', message: FAILED_TURN_UNCHANGED_NOTICE })
    expect(h.events.at(-1)).toEqual({ type: 'done', toolsUsed: [], conversationPersisted: true })
  })

  it('uses the honest board-landed notice and never puts a done reaction on a failed turn', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)

    const h = makeTurnHarness({ userMessage: 'Place launch notes', landed: true })
    await finalizeFailedTurn({
      error: new Error('INTERNAL_CRASH at /Users/dev/runtime.js:99'),
      state: h.state,
      boot: h.boot,
      vaultRoot: t.vault,
      startedAt: 2000,
      ctx: t.ctx,
    })

    const saved = h.getSaved()
    expect(saved).toHaveLength(2)
    expect(saved[0].reactions).toBeUndefined()
    expect(saved[1].content).toBe(FAILED_TURN_LANDED_NOTICE)
    expect(h.events.find((e) => e.type === 'error')?.message).toBe(FAILED_TURN_LANDED_NOTICE)
    expect(h.events.some((e) => e.type === 'em_reaction' && e.reaction === 'done')).toBe(false)
    expect(h.events.at(-1)).toMatchObject({ type: 'done', conversationPersisted: true })
  })

  it('recovers prior vault history when failure happens before loadEffectiveHistory ran', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)

    const h = makeTurnHarness({
      userMessage: 'Add a note',
      historyLoaded: false,
      effectiveHistory: [],
      storedHistory: [
        { role: 'user', content: 'Add a note' },
        { role: 'assistant', content: 'Added.' },
      ],
      foldedMessages: [{ text: 'Make it yellow', at: 2005 }],
    })

    await finalizeFailedTurn({ error: new Error('setup boom'), state: h.state, boot: h.boot, vaultRoot: t.vault, startedAt: 2000, ctx: t.ctx })

    expect(h.surfaceStore.getConversation).toHaveBeenCalledTimes(1)
    const saved = h.getSaved()
    expect(saved.map((r) => [r.role, r.content, Boolean(r.midTurn)])).toEqual([
      ['user', 'Add a note', false],
      ['assistant', 'Added.', false],
      ['user', 'Add a note', false],
      ['user', 'Make it yellow', true],
      ['assistant', FAILED_TURN_UNCHANGED_NOTICE, false],
    ])
  })

  it('does not persist a blank message (e.g. meetGreet) and degrades cleanly if saveConversation throws', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)

    const blank = makeTurnHarness({ userMessage: '   ' })
    await finalizeFailedTurn({ error: new Error('meetGreet boom'), state: blank.state, boot: blank.boot, vaultRoot: t.vault, ctx: t.ctx })
    expect(blank.surfaceStore.saveConversation).not.toHaveBeenCalled()
    expect(blank.journalRows[0].conversationPersisted).toBe(false)
    expect(blank.events.at(-1)).toMatchObject({ type: 'done', conversationPersisted: false })

    const diskFull = makeTurnHarness({
      userMessage: 'Save me',
      saveImpl: async () => { throw new Error('ENOSPC') },
    })
    await finalizeFailedTurn({ error: new Error('turn boom'), state: diskFull.state, boot: diskFull.boot, vaultRoot: t.vault, ctx: t.ctx })
    expect(diskFull.journalRows[0].conversationPersisted).toBe(false)
    expect(diskFull.events.find((e) => e.type === 'error')?.message).toBe(FAILED_TURN_UNCHANGED_NOTICE)
    expect(diskFull.events.at(-1)).toMatchObject({ type: 'done', conversationPersisted: false })
  })

  it('persists the user message and clean notice to threads/*.jsonl when a live turn throws after a confirmed board edit', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)

    const board = []
    let calls = 0
    const started = await startServer(t.vault, {
      ...t.ctx,
      skipVite: true,
      port: 0,
      jevFetch: async () => { throw new Error('offline') },
      llm: async () => {
        calls += 1
        if (calls === 1) {
          return {
            content: '',
            toolCalls: [{
              id: 'create-1',
              name: 'change_board',
              arguments: { changes: [{ op: 'create', type: 'note', x: 120, y: 120, text: 'Keep this note' }] },
            }],
          }
        }
        return {
          content: '',
          toolCalls: [{
            id: 'boom-2',
            name: 'change_board',
            arguments: {
              get changes() {
                throw new TypeError('INTERNAL_BOOM: result?.ids is not iterable')
              },
            },
          }],
        }
      },
    })
    clean.push(() => started.close())

    const post = (path, body) => fetch(`http://127.0.0.1:${started.port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

    const events = await streamSse(started.port, {
      userMessage: 'Add a note called Keep this note',
      surfaceId: 'project-fail-test',
      canvasContext: { shapes: board },
    }, async (event) => {
      if (event.type !== 'action_request') return
      if (event.actionType === 'batch') {
        board.push({ id: 'n1', type: 'note', x: 120, y: 120, w: 200, h: 150, props: { content: 'Keep this note' } })
        await post('/api/muse/action-result', {
          actionId: event.actionId,
          result: { success: true, applied: 1, createdIds: ['n1'] },
        })
      } else if (event.actionType === 'mcp_board_state') {
        await post('/api/muse/action-result', { actionId: event.actionId, result: { shapes: board } })
      } else {
        await post('/api/muse/action-result', { actionId: event.actionId, result: { success: true } })
      }
    })

    const errorEvent = events.find((e) => e.type === 'error')
    expect(errorEvent?.message).toBe(FAILED_TURN_LANDED_NOTICE)
    expect(events.at(-1)).toMatchObject({ type: 'done', conversationPersisted: true })

    const history = await createSurfaceStore(createVaultKv(t.vault, t.ctx)).getConversation('local', 'project-fail-test')
    expect(history.map((m) => ({ role: m.role, content: m.content }))).toEqual([
      { role: 'user', content: 'Add a note called Keep this note' },
      { role: 'assistant', content: FAILED_TURN_LANDED_NOTICE },
    ])

    const rawThread = await readFile(join(vaultPaths(t.vault).threads, 'project-fail-test.jsonl'), 'utf8')
    expect(rawThread).toContain('Add a note called Keep this note')
    expect(rawThread).not.toContain('INTERNAL_BOOM')
    expect(rawThread).not.toContain('is not iterable')

    const journal = await readTurnJournal(t.vault, t.ctx)
    expect(journal.at(-1)).toMatchObject({
      ok: false,
      conversationPersisted: true,
      error: 'INTERNAL_BOOM: result?.ids is not iterable',
    })
  })
})

describe('voicePersistHistory', () => {
  it('drops the synthetic user instruction row and stamps Em-only voice labels', () => {
    const base = [
      { role: 'user', content: 'Earlier question' },
      { role: 'assistant', content: 'Earlier answer' },
    ]
    const rows = [
      ...base,
      { role: 'user', content: 'Internal voice research prompt' },
      { role: 'assistant', content: 'I added a cited research doc on the right.' },
    ]
    const research = voicePersistHistory(rows, { voiceWork: true, voiceWorkKind: 'research' }, base.length)
    expect(research).toHaveLength(3)
    expect(research[2]).toEqual({
      role: 'assistant',
      content: 'I added a cited research doc on the right.',
      fromVoice: true,
      workLabel: 'From voice · Research',
    })

    const build = voicePersistHistory(rows, { voiceWork: true, voiceWorkKind: 'build' }, base.length)
    expect(build[2].workLabel).toBe('From voice · Board edit')

    const normal = voicePersistHistory(rows, { voiceWork: false, voiceWorkKind: '' }, base.length)
    expect(normal).toEqual(rows)
  })
})
