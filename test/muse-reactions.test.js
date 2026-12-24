import { afterEach, describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { initVault } from '../src/commands/init.js'
import { startServer } from '../src/runtime/serve.js'
import { createSurfaceStore } from '../server/agent-v2/index.js'
import { createVaultKv } from '../src/runtime/vault-kv.js'
import { findMessageRow, reactToMessage, setReaction } from '../src/runtime/muse-reactions.js'
import { EM_REACTION_IDS, canEmGiveReaction, isEmReaction, normalizeReactions, toggleReaction, userRating } from '../shared/museReactions.js'
import { appDataPaths, vaultPaths } from '../src/lib/paths.js'
import { rmTempRoot, tempCtx } from './helpers.js'

describe('reaction rules', () => {
  it('keeps known glyphs, one per person, at most one user rating', () => {
    expect(normalizeReactions([
      { id: 'heart', by: 'user' },
      { id: 'heart', by: 'user' },
      { id: 'rocket', by: 'user' },
      { id: 'up', by: 'user' },
      { id: 'down', by: 'user' },
      'idea',
    ])).toEqual([
      { id: 'heart', by: 'user' },
      { id: 'up', by: 'user' },
      { id: 'idea', by: 'user' },
    ])
  })

  it('👍 replaces 👎 and the other way round; other glyphs stack', () => {
    let list = toggleReaction([], 'down')
    list = toggleReaction(list, 'heart')
    list = toggleReaction(list, 'up')
    expect(list).toEqual([{ id: 'heart', by: 'user' }, { id: 'up', by: 'user' }])
    expect(userRating(list)).toBe('up')
    expect(toggleReaction(list, 'up')).toEqual([{ id: 'heart', by: 'user' }])
  })

  it('✓ is Em\'s alone; Em can give expressive glyphs back, never 👎 or legacy glyphs', () => {
    expect(EM_REACTION_IDS).toEqual(['up', 'heart', 'idea', 'check'])
    expect(canEmGiveReaction('idea')).toBe(true)
    expect(canEmGiveReaction('done')).toBe(false)
    expect(canEmGiveReaction('down')).toBe(false)
    expect(isEmReaction('done')).toBe(true)
    expect(isEmReaction('heart')).toBe(true)
    expect(isEmReaction('down')).toBe(false)
    expect(normalizeReactions([
      { id: 'done', by: 'user' },
      { id: 'down', by: 'em' },
      { id: 'celebrate', by: 'em' },
      { id: 'heart', by: 'em' },
      { id: 'idea', by: 'em' },
      { id: 'up', by: 'em' },
      { id: 'check', by: 'em' },
      { id: 'done', by: 'em' },
    ])).toEqual([
      { id: 'heart', by: 'em' },
      { id: 'idea', by: 'em' },
      { id: 'up', by: 'em' },
      { id: 'check', by: 'em' },
      { id: 'done', by: 'em' },
    ])
    // Em's 👍 never counts as the user's rating.
    expect(userRating([{ id: 'up', by: 'em' }])).toBeNull()
  })

  it('setReaction is idempotent', () => {
    const on = setReaction([], 'thanks', true)
    expect(setReaction(on, 'thanks', true)).toEqual(on)
    expect(setReaction(on, 'thanks', false)).toEqual([])
  })

  it('finds the row by role and text, nearest in time when repeated', () => {
    const rows = [
      { role: 'assistant', content: 'Done.', at: 1000 },
      { role: 'user', content: 'again' },
      { role: 'assistant', content: 'Done.', at: 5000 },
    ]
    expect(findMessageRow(rows, { role: 'assistant', content: 'Done.', at: 1200 })).toBe(0)
    expect(findMessageRow(rows, { role: 'assistant', content: 'Done.' })).toBe(2)
    expect(findMessageRow(rows, { role: 'assistant', content: 'nope' })).toBe(-1)
  })
})

describe('reactToMessage', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  async function seeded() {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const store = createSurfaceStore(createVaultKv(t.vault, t.ctx))
    await store.saveConversation('local', 'home', [
      { role: 'user', content: 'Line up the notes', at: 1000 },
      { role: 'assistant', content: 'Lined them up under the heading.', at: 2000 },
    ])
    return { t, store, feedbackPath: appDataPaths(t.vault, t.ctx.env, t.ctx.platform).feedback }
  }

  async function feedbackRows(path) {
    if (!existsSync(path)) return []
    return (await readFile(path, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
  }

  it('saves the reaction on the vault thread row and logs 👍 as a rating', async () => {
    const { t, store, feedbackPath } = await seeded()
    const target = { role: 'assistant', content: 'Lined them up under the heading.', at: 2000 }
    const result = await reactToMessage({ store, surfaceId: 'home', ...target, reaction: 'up', on: true, feedbackPath })
    expect(result).toMatchObject({ ok: true, reactions: [{ id: 'up', by: 'user' }], at: 2000 })

    const thread = await readFile(join(vaultPaths(t.vault).threads, 'home.jsonl'), 'utf8')
    expect(thread).toContain('"reactions":[{"id":"up","by":"user"}]')
    expect(thread).toContain('"at":2000')

    const rows = await feedbackRows(feedbackPath)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ kind: 'rating', verdict: 'up', reaction: 'up', source: 'panel', messageAt: 2000, sessionId: 'home' })
  })

  it('switching to 👎 clears 👍 first, and the note arrives on its own', async () => {
    const { store, feedbackPath } = await seeded()
    const target = { role: 'assistant', content: 'Lined them up under the heading.', at: 2000 }
    await reactToMessage({ store, surfaceId: 'home', ...target, reaction: 'up', on: true, feedbackPath })
    await reactToMessage({ store, surfaceId: 'home', ...target, reaction: 'down', on: true, feedbackPath })
    await reactToMessage({ store, surfaceId: 'home', ...target, reaction: 'down', on: true, note: 'Wrong column', feedbackPath })
    const rows = await feedbackRows(feedbackPath)
    expect(rows.map((r) => [r.reaction, r.verdict, r.note || null])).toEqual([
      ['up', 'up', null],
      ['up', 'cleared', null],
      ['down', 'down', null],
      ['down', 'down', 'Wrong column'],
    ])
    const [, reply] = await store.getConversation('local', 'home')
    expect(reply.reactions).toEqual([{ id: 'down', by: 'user' }])
  })

  it('logs other glyphs as a reaction, never a verdict', async () => {
    const { store, feedbackPath } = await seeded()
    await reactToMessage({ store, surfaceId: 'home', role: 'assistant', content: 'Lined them up under the heading.', reaction: 'heart', on: true, feedbackPath })
    const [row] = await feedbackRows(feedbackPath)
    expect(row).toMatchObject({ kind: 'reaction', reaction: 'heart', on: true })
    expect(row.verdict).toBeUndefined()
  })

  it('refuses unknown glyphs, your own messages, and notes on anything but 👎', async () => {
    const { store } = await seeded()
    const reply = { role: 'assistant', content: 'Lined them up under the heading.' }
    expect(await reactToMessage({ store, surfaceId: 'home', ...reply, reaction: 'rocket' })).toMatchObject({ ok: false, status: 400 })
    expect(await reactToMessage({ store, surfaceId: 'home', ...reply, reaction: 'done' })).toMatchObject({ ok: false, status: 400 })
    expect(await reactToMessage({ store, surfaceId: 'home', role: 'user', content: 'Line up the notes', reaction: 'heart' })).toMatchObject({ ok: false, status: 400 })
    expect(await reactToMessage({ store, surfaceId: 'home', ...reply, reaction: 'up', note: 'x' })).toMatchObject({ ok: false, status: 400 })
    expect(await reactToMessage({ store, surfaceId: 'home', role: 'assistant', content: 'never said', reaction: 'up' })).toMatchObject({ ok: false, status: 404 })
  })

  it('a later turn saved with role + content history keeps times and reactions', async () => {
    const { store } = await seeded()
    await reactToMessage({ store, surfaceId: 'home', role: 'assistant', content: 'Lined them up under the heading.', reaction: 'idea', on: true })
    // What the next turn saves: the client window has no times or reactions.
    await store.saveConversation('local', 'home', [
      { role: 'user', content: 'Line up the notes' },
      { role: 'assistant', content: 'Lined them up under the heading.' },
      { role: 'user', content: 'Thanks', at: 3000 },
      { role: 'assistant', content: 'Any time.', at: 3500 },
    ])
    const rows = await store.getConversation('local', 'home')
    expect(rows.map((r) => r.at)).toEqual([1000, 2000, 3000, 3500])
    expect(rows[1].reactions).toEqual([{ id: 'idea', by: 'user' }])
  })
})

describe('POST /api/muse/reaction', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  it('reacts over HTTP and the vault conversation returns it', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const store = createSurfaceStore(createVaultKv(t.vault, t.ctx))
    await store.saveConversation('local', 'home', [
      { role: 'user', content: 'Hi', at: 1000 },
      { role: 'assistant', content: 'Hello.', at: 1500 },
    ])
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0 })
    clean.push(() => started.close())
    const res = await fetch(`http://127.0.0.1:${started.port}/api/muse/reaction`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ surfaceId: 'home', role: 'assistant', content: 'Hello.', at: 1500, reaction: 'celebrate', on: true }),
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, reactions: [{ id: 'celebrate', by: 'user' }] })
    const conv = await fetch(`http://127.0.0.1:${started.port}/api/muse/surface-conversation?surfaceId=home`).then((r) => r.json())
    expect(conv.messages[1]).toMatchObject({ content: 'Hello.', at: 1500, reactions: [{ id: 'celebrate', by: 'user' }] })
  })
})
