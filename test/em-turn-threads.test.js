import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __resetThreadTurnsForTests,
  beginChatTurn,
  beginThreadTurn,
  endChatTurn,
  endThreadTurn,
  isThreadBusy,
  markInterrupted,
  nextTurnRowId,
  saveInterruptedTurns,
  setThreadTurnActivity,
  setThreadTurnApproval,
  setThreadTurnWaiting,
  subscribeThreadTurns,
  subscribeTurnSummary,
  threadRows,
  threadTurn,
  turnSummaryVersion,
  updateThreadRowById,
  updateThreadTurnRows,
} from '../src/services/emTurnThreads.js'
import { BOARD_WAIT_LINE, applyEmReaction, createTurnEventHandler } from '../src/services/emTurnEvents.js'
import { conversationStorageKey, mergeSessionMessages, readLocalConversation, writeLocalConversation } from '../src/services/museConversationSession.js'
import { INTERRUPTED_LINE, replyText } from '../src/services/museTraceSteps.js'

function memoryStorage() {
  const items = new Map()
  return {
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
    clear: () => items.clear(),
  }
}

describe('a running turn writes to its own thread (emTurnThreads)', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage())
    __resetThreadTurnsForTests()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('keeps the turn\'s rows apart from the thread you open next', () => {
    writeLocalConversation('project-b', [{ role: 'user', content: 'Buy milk' }, { role: 'assistant', content: 'Added it.' }])
    const turn = beginThreadTurn('project-a', {
      startedAt: 1,
      rows: [{ role: 'user', content: 'Add 5 planet stickies' }, { role: 'assistant', content: '' }],
    })
    expect(isThreadBusy('project-a')).toBe(true)
    expect(isThreadBusy('project-b')).toBe(false)
    // You open board B while Em works: B shows its own rows, never A's turn.
    expect(threadRows('project-b').map((m) => m.content)).toEqual(['Buy milk', 'Added it.'])
    updateThreadTurnRows('project-a', (rows) => [...rows.slice(0, -1), { role: 'assistant', content: 'Added five planets.', traces: ['Adding shapes'] }])
    expect(threadRows('project-b').map((m) => m.content)).toEqual(['Buy milk', 'Added it.'])
    // Back on A mid-turn: the live rows, including the reply streaming in.
    expect(threadRows('project-a').at(-1).content).toBe('Added five planets.')
    const final = endThreadTurn('project-a', turn)
    expect(final.at(-1).content).toBe('Added five planets.')
    expect(isThreadBusy('project-a')).toBe(false)
    expect(readLocalConversation('project-a').map((m) => m.content)).toEqual(['Add 5 planet stickies', 'Added five planets.'])
    expect(readLocalConversation('project-b').map((m) => m.content)).toEqual(['Buy milk', 'Added it.'])
  })

  it('ignores a stale end, and tells subscribers about every change', () => {
    const seen = vi.fn()
    const stop = subscribeThreadTurns(seen)
    const first = beginThreadTurn('t', { rows: [] })
    const second = beginThreadTurn('t', { rows: [] })
    expect(endThreadTurn('t', first)).toBe(null)
    expect(threadTurn('t')).toBe(second)
    setThreadTurnApproval('t', { approvalId: 'a1' })
    expect(threadTurn('t').approval).toEqual({ approvalId: 'a1' })
    expect(updateThreadTurnRows('elsewhere', (rows) => rows)).toBe(false)
    stop()
    expect(seen.mock.calls.length).toBeGreaterThanOrEqual(3)
  })

  it('a page that unloads mid-turn saves the reply as interrupted, not stopped', () => {
    beginThreadTurn('project-a', {
      rows: [{ role: 'user', content: 'Draw a map', at: 5 }, { role: 'assistant', content: '', activity: 'Drawing' }],
    })
    saveInterruptedTurns()
    const saved = readLocalConversation('project-a')
    expect(saved).toEqual([
      { role: 'user', content: 'Draw a map', at: 5 },
      { role: 'assistant', content: '', interrupted: true },
    ])
    // The runtime saved "(Stopped.)" for the same turn; the merge keeps the interrupted mark.
    const merged = mergeSessionMessages(saved, [{ role: 'user', content: 'Draw a map' }, { role: 'assistant', content: '(Stopped.)' }])
    expect(merged.at(-1)).toMatchObject({ content: '(Stopped.)', interrupted: true })
    expect(replyText(merged.at(-1))).toBe('')
    expect(INTERRUPTED_LINE).toMatch(/^Interrupted/)
  })

  it('marks the last reply row, or adds one when the turn had none yet', () => {
    expect(markInterrupted([{ role: 'user', content: 'hi' }])).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: '', interrupted: true },
    ])
    expect(markInterrupted([{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'Half' }]).at(-1))
      .toMatchObject({ content: 'Half', interrupted: true })
    expect(localStorage.getItem(conversationStorageKey('nothing'))).toBe(null)
  })

  it('fires turn-summary subscribers only on coarse status transitions, never on streaming patches', () => {
    const summarySeen = vi.fn()
    const fullSeen = vi.fn()
    const stopSummary = subscribeTurnSummary(summarySeen)
    const stopFull = subscribeThreadTurns(fullSeen)
    const v0 = turnSummaryVersion()

    const workRowId = nextTurnRowId('work')
    const turn = beginThreadTurn('project-summary', {
      assistantRowId: workRowId,
      rows: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: '', _rowId: workRowId }],
    })
    expect(summarySeen).toHaveBeenCalledTimes(1)
    expect(turnSummaryVersion()).toBe(v0 + 1)

    // Streaming row updates, activity lines, and concurrent chat-lane turns must NOT notify summary subscribers.
    for (let i = 0; i < 10; i += 1) {
      updateThreadRowById('project-summary', workRowId, (row) => ({ ...row, content: `chunk ${i}` }))
      updateThreadTurnRows('project-summary', (rows) => [...rows])
      setThreadTurnActivity('project-summary', `Step ${i}`)
    }
    const chatRowId = nextTurnRowId('chat')
    const chat = beginChatTurn('project-summary', {
      userRow: { role: 'user', content: 'side note' },
      assistantRow: { role: 'assistant', content: '', _rowId: chatRowId },
    })
    updateThreadRowById('project-summary', chatRowId, (row) => ({ ...row, content: 'chat answer' }))
    endChatTurn('project-summary', chat)

    expect(summarySeen).toHaveBeenCalledTimes(1)
    expect(turnSummaryVersion()).toBe(v0 + 1)
    expect(fullSeen.mock.calls.length).toBeGreaterThanOrEqual(20)

    // Waiting and approval transitions change the coarse summary.
    setThreadTurnWaiting('project-summary', true)
    expect(summarySeen).toHaveBeenCalledTimes(2)
    setThreadTurnWaiting('project-summary', true) // idempotent no-op
    expect(summarySeen).toHaveBeenCalledTimes(2)
    setThreadTurnWaiting('project-summary', false)
    expect(summarySeen).toHaveBeenCalledTimes(3)

    setThreadTurnApproval('project-summary', { approvalId: 'ap-1' })
    expect(summarySeen).toHaveBeenCalledTimes(4)
    setThreadTurnApproval('project-summary', null)
    expect(summarySeen).toHaveBeenCalledTimes(5)

    endThreadTurn('project-summary', turn)
    expect(summarySeen).toHaveBeenCalledTimes(6)
    expect(turnSummaryVersion()).toBe(v0 + 6)

    stopSummary()
    stopFull()
    const afterStop = beginThreadTurn('project-summary-2', { rows: [] })
    endThreadTurn('project-summary-2', afterStop)
    expect(summarySeen).toHaveBeenCalledTimes(6)
  })
})

describe('a stop is said once (replyText)', () => {
  it('drops the runtime\'s "(Stopped.)" when the trail already says Stopped', () => {
    expect(replyText({ role: 'assistant', content: '(Stopped.)', traces: ['Adding shapes', 'Stopped'] })).toBe('')
    expect(replyText({ role: 'assistant', content: 'Half done.\n\n(Stopped.)', traces: ['Stopped'] })).toBe('Half done.')
  })

  it('keeps it when it is the only word on the stop (another window, no trail)', () => {
    expect(replyText({ role: 'assistant', content: '(Stopped.)' })).toBe('(Stopped.)')
    expect(replyText({ role: 'user', content: '(Stopped.)', traces: ['Stopped'] })).toBe('(Stopped.)')
  })
})

describe('one turn\'s events (createTurnEventHandler)', () => {
  function harness() {
    let rows = [{ role: 'user', content: 'Norwegian map' }, { role: 'assistant', content: '' }]
    const update = (updater) => { rows = updater(rows) }
    const patchAssistant = (updater) => update((prev) => [...prev.slice(0, -1), updater(prev.at(-1))])
    const ui = { setTask: vi.fn(), setQueue: vi.fn(), setApproval: vi.fn(), clearApproval: vi.fn(), onDone: vi.fn() }
    const pacer = { push: vi.fn(), set: vi.fn() }
    const handler = createTurnEventHandler({ rows: update, patchAssistant, pacer, ui })
    return { handler, ui, pacer, rows: () => rows }
  }

  it('puts a message Em read mid-turn above the reply, and Em\'s ✓ on it', () => {
    const h = harness()
    h.handler.onEvent({ type: 'turn_messages', messages: [{ id: 'q1', text: 'Actually, Lofoten instead', at: 9 }] })
    expect(h.ui.setQueue).toHaveBeenCalled()
    expect(h.rows().map((m) => [m.role, m.content, Boolean(m.midTurn)])).toEqual([
      ['user', 'Norwegian map', false],
      ['user', 'Actually, Lofoten instead', true],
      ['assistant', '', false],
    ])
    h.handler.onEvent({ type: 'em_reaction', on: 'user', reaction: 'done' })
    expect(h.rows()[0].reactions).toBeUndefined()
    expect(h.rows()[1].reactions).toEqual([{ id: 'done', by: 'em' }])
  })

  it('an expressive glyph stays on the message that started the turn', () => {
    const rows = applyEmReaction([
      { role: 'user', content: 'a' },
      { role: 'user', content: 'b', midTurn: true },
      { role: 'assistant', content: '' },
    ], 'heart')
    expect(rows[0].reactions).toEqual([{ id: 'heart', by: 'em' }])
    expect(rows[1].reactions).toBeUndefined()
  })

  it('a wait for the board shows on the turn\'s own trail; words go through the pacer', () => {
    const h = harness()
    h.handler.onEvent({ type: 'board_wait', surfaceId: 'project-a' })
    expect(h.rows().at(-1)).toMatchObject({ traces: [BOARD_WAIT_LINE], activity: BOARD_WAIT_LINE })
    h.handler.onEvent({ type: 'content', content: 'Added ' })
    h.handler.onEvent({ type: 'content', content: 'five.' })
    expect(h.pacer.push).toHaveBeenLastCalledWith('Added five.')
    expect(h.handler.text()).toBe('Added five.')
    h.handler.onEvent({ type: 'plan_created', plan: {} })
    expect(h.ui.setTask).toHaveBeenCalled()
    h.handler.onEvent({ type: 'approval_request', approvalId: 'a1' })
    expect(h.ui.setApproval).toHaveBeenCalledWith({ type: 'approval_request', approvalId: 'a1' })
    h.handler.onEvent({ type: 'done', conversationPersisted: true })
    expect(h.ui.onDone).toHaveBeenCalled()
    h.handler.onEvent({ type: 'something-new' })
  })
})
