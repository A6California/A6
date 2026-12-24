import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  CONVERSATION_STORAGE_PREFIX,
  applyFirstMeetingIntro,
  canApplyFirstMeetingIntro,
  conversationStorageKey,
  hasRealConversation,
  isFirstMeetingIntroRow,
  mergeLateVaultMessages,
  mergeSessionMessages,
  modelChatHistory,
  readLocalConversation,
  slimConversationMessages,
  writeLocalConversation,
} from '../src/services/museConversationSession.js'

function installMemoryLocalStorage() {
  const store = new Map()
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(String(key), String(value)) },
    removeItem: (key) => { store.delete(key) },
    clear: () => { store.clear() },
  }
}

describe('emConversationSession', () => {
  beforeEach(() => {
    installMemoryLocalStorage()
  })

  afterEach(() => {
    delete globalThis.localStorage
  })

  it('keys conversations per surface', () => {
    expect(conversationStorageKey('home')).toBe(`${CONVERSATION_STORAGE_PREFIX}home`)
    expect(conversationStorageKey('project-abc')).toBe(`${CONVERSATION_STORAGE_PREFIX}project-abc`)
  })

  it('drops empty assistant placeholders and non-chat roles', () => {
    expect(slimConversationMessages([
      { role: 'system', content: 'nope' },
      { role: 'user', content: 'keep the orange note' },
      { role: 'assistant', content: '' },
      { role: 'assistant', content: 'Kept.' },
    ])).toEqual([
      { role: 'user', content: 'keep the orange note' },
      { role: 'assistant', content: 'Kept.' },
    ])
  })

  it('strips traces when building model history', () => {
    expect(modelChatHistory([
      { role: 'user', content: 'hi', traces: ['Looking at the board'] },
      { role: 'assistant', content: 'hello', actions: ['Added a note'] },
    ])).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ])
  })

  it('round-trips localStorage and keeps traces', () => {
    writeLocalConversation('home', [
      { role: 'user', content: 'remember this' },
      { role: 'assistant', content: 'ok', traces: ['Working on the board'] },
    ])
    expect(readLocalConversation('home')).toEqual([
      { role: 'user', content: 'remember this' },
      { role: 'assistant', content: 'ok', traces: ['Working on the board'], actions: ['Working on the board'] },
    ])
    expect(readLocalConversation('project-1')).toEqual([])
  })

  it('prefers the longer vault transcript and reattaches local traces', () => {
    const local = [
      { role: 'user', content: 'one' },
      { role: 'assistant', content: 'two', traces: ['Looking around'] },
    ]
    const vault = [
      { role: 'user', content: 'one' },
      { role: 'assistant', content: 'two' },
      { role: 'user', content: 'three' },
      { role: 'assistant', content: 'four' },
    ]
    expect(mergeSessionMessages(local, vault)).toEqual([
      { role: 'user', content: 'one' },
      { role: 'assistant', content: 'two', traces: ['Looking around'], actions: ['Looking around'] },
      { role: 'user', content: 'three' },
      { role: 'assistant', content: 'four' },
    ])
  })

  it('keeps a longer local transcript when vault is stale', () => {
    const local = [
      { role: 'user', content: 'one' },
      { role: 'assistant', content: 'two' },
      { role: 'user', content: 'unpersisted' },
    ]
    const vault = [
      { role: 'user', content: 'one' },
      { role: 'assistant', content: 'two' },
    ]
    expect(mergeSessionMessages(local, vault).map((m) => m.content)).toEqual([
      'one',
      'two',
      'unpersisted',
    ])
  })

  it('keeps the turn time locally and reattaches it to vault rows', () => {
    writeLocalConversation('home', [
      { role: 'user', content: 'tidy', durationMs: 5 },
      { role: 'assistant', content: 'done', traces: ['Checking the layout'], durationMs: 42_310, startedAt: 1 },
    ])
    expect(readLocalConversation('home')[1]).toEqual({
      role: 'assistant',
      content: 'done',
      traces: ['Checking the layout'],
      actions: ['Checking the layout'],
      durationMs: 42_310,
    })
    expect(readLocalConversation('home')[0]).toEqual({ role: 'user', content: 'tidy' })
    expect(modelChatHistory(readLocalConversation('home'))[1]).toEqual({ role: 'assistant', content: 'done' })
    const merged = mergeSessionMessages(readLocalConversation('home'), [
      { role: 'user', content: 'tidy' },
      { role: 'assistant', content: 'done' },
    ])
    expect(merged[1].durationMs).toBe(42_310)
  })

  it('keeps message times and reactions; Em reads only your reactions', () => {
    writeLocalConversation('home', [
      { role: 'user', content: 'tidy', at: 1000 },
      { role: 'assistant', content: 'done', at: 2000, reactions: [{ id: 'heart', by: 'user' }, { id: 'nope', by: 'user' }] },
    ])
    const rows = readLocalConversation('home')
    expect(rows[0]).toEqual({ role: 'user', content: 'tidy', at: 1000 })
    expect(rows[1]).toEqual({ role: 'assistant', content: 'done', at: 2000, reactions: [{ id: 'heart', by: 'user' }] })
    expect(modelChatHistory(rows)).toEqual([{ role: 'user', content: 'tidy' }, { role: 'assistant', content: 'done', reacted: ['heart'] }])
    // Vault rows win on wording and fill in what the local copy lacks.
    const merged = mergeSessionMessages(
      [{ role: 'user', content: 'tidy' }, { role: 'assistant', content: 'done', at: 2100 }],
      [{ role: 'user', content: 'tidy', at: 1000 }, { role: 'assistant', content: 'done', at: 2000, reactions: [{ id: 'up', by: 'user' }] }],
    )
    expect(merged.map((m) => m.at)).toEqual([1000, 2000])
    expect(merged[1].reactions).toEqual([{ id: 'up', by: 'user' }])
  })

  it('puts a late vault load before a turn sent while it was loading', () => {
    const vault = [
      { role: 'user', content: 'older question' },
      { role: 'assistant', content: 'older answer' },
    ]
    const live = [{ role: 'user', content: 'new question' }, { role: 'assistant', content: '', activity: 'Reading the board' }]
    const merged = mergeLateVaultMessages(live, vault, 0)
    expect(merged.map((m) => m.content)).toEqual(['older question', 'older answer', 'new question', ''])
    // The live assistant row is kept as-is, so the stream still has a row to write into.
    expect(merged.at(-1)).toBe(live[1])
  })

  it('keeps cached rows merged with the vault and does not repeat rows the vault already holds', () => {
    const cached = [{ role: 'user', content: 'older question' }]
    const live = [...cached, { role: 'user', content: 'new question' }, { role: 'assistant', content: '' }]
    const vault = [
      { role: 'user', content: 'older question' },
      { role: 'assistant', content: 'older answer' },
      { role: 'user', content: 'new question' },
    ]
    expect(mergeLateVaultMessages(live, vault, 1).map((m) => m.content))
      .toEqual(['older question', 'older answer', 'new question', ''])
  })

  it('falls back to the normal merge when nothing was sent this session', () => {
    const vault = [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }]
    expect(mergeLateVaultMessages([], vault, null)).toEqual(mergeSessionMessages([], vault))
  })

  it('allows first-meeting intro only over empty, placeholder, static greeting, or its own streaming row', () => {
    const intro = 'I am Em — what kind of work do you do?'
    expect(canApplyFirstMeetingIntro([])).toBe(true)
    expect(canApplyFirstMeetingIntro([{ role: 'assistant', content: '', loadingPlaceholder: true }])).toBe(true)
    expect(canApplyFirstMeetingIntro([{ role: 'assistant', content: 'Welcome', greeting: true }])).toBe(true)
    expect(canApplyFirstMeetingIntro([{ role: 'assistant', content: 'I am ', meetGreet: true, streaming: true }])).toBe(true)

    const streaming = applyFirstMeetingIntro([], 'I am ', { streaming: true })
    expect(streaming).toEqual([{ role: 'assistant', content: 'I am ', meetGreet: true, streaming: true }])
    const settled = applyFirstMeetingIntro(streaming, intro)
    expect(settled).toEqual([{ role: 'assistant', content: intro, meetGreet: true }])
    expect(isFirstMeetingIntroRow(settled[0])).toBe(true)
    expect(hasRealConversation(settled)).toBe(false)
  })

  it('never lets a late first-meeting intro replace a restored thread', () => {
    const restored = [
      { role: 'user', content: 'Harbor week plan' },
      { role: 'assistant', content: 'Here is the harbor week plan.' },
    ]
    expect(canApplyFirstMeetingIntro(restored)).toBe(false)
    expect(hasRealConversation(restored)).toBe(true)
    expect(applyFirstMeetingIntro(restored, 'I am Em, what is your name?')).toBe(restored)
    expect(applyFirstMeetingIntro(restored, 'I am Em...', { streaming: true })).toBe(restored)

    const singleRestored = [{ role: 'assistant', content: 'Restored note from yesterday.' }]
    expect(canApplyFirstMeetingIntro(singleRestored)).toBe(false)
    expect(applyFirstMeetingIntro(singleRestored, 'I am Em, what is your name?')).toBe(singleRestored)
  })

  it('lets restored vault history supersede ephemeral intro or placeholder rows, even when local has more rows', () => {
    const localIntroRows = [
      { role: 'assistant', content: '', loadingPlaceholder: true },
      { role: 'assistant', content: 'I am Em, what is your name?', meetGreet: true, durationMs: 900 },
    ]
    const singleVault = [{ role: 'assistant', content: 'Restored summary from vault.' }]
    expect(mergeSessionMessages(localIntroRows, singleVault)).toEqual([
      { role: 'assistant', content: 'Restored summary from vault.' },
    ])

    const fullVault = [
      { role: 'user', content: 'older question' },
      { role: 'assistant', content: 'older answer' },
    ]
    expect(mergeSessionMessages([{ role: 'assistant', content: 'I am Em', meetGreet: true }], fullVault))
      .toEqual(fullVault)
    expect(mergeLateVaultMessages([{ role: 'assistant', content: 'I am Em', meetGreet: true }], fullVault, null))
      .toEqual(fullVault)

    // Truly empty vault keeps the intro for a fresh user.
    const intro = [{ role: 'assistant', content: 'I am Em', meetGreet: true }]
    expect(mergeSessionMessages(intro, [])).toEqual(intro)
    expect(modelChatHistory(intro)).toEqual([])
  })

  it('does not let intro-only rows overwrite an existing real thread in localStorage', () => {
    const realThread = [
      { role: 'user', content: 'Keep harbor week' },
      { role: 'assistant', content: 'Kept harbor week.' },
    ]
    writeLocalConversation('project-harbor', realThread)
    writeLocalConversation('project-harbor', [{ role: 'assistant', content: 'I am Em, what is your name?', meetGreet: true }])
    expect(readLocalConversation('project-harbor')).toEqual(realThread)
  })
})
