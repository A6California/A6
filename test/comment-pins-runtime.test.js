import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { readTurnJournal } from '../src/runtime/turn-journal.js'
import { formatJevTurn } from '../src/runtime/jev-watch.js'
import { rebuildIndex } from '../src/storage/store.js'
import { vaultPaths } from '../src/lib/paths.js'
import { readBoardPins, savePin } from '../src/vault/comments.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'
const note = (id, content, x, y, extra = {}) => ({ id, type: 'note', x, y, w: 200, h: 120, pageId: 'page-1', props: { content }, ...extra })
const shapes = [
  { id: 'trip', type: 'frame', x: 0, y: 0, w: 900, h: 600, pageId: 'page-1', props: { label: 'Trip' } },
  note('budget', 'Budget', 100, 100, { parentId: 'trip' }),
  note('flights', 'Flights', 340, 100, { parentId: 'trip' }),
  note('hotel', 'Hotel', 100, 260, { parentId: 'trip' }),
]
const PIN_ID = 'k3x9abcdef'

async function streamSse(port, body, onEvent) {
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/v2`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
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
      onEvent?.(JSON.parse(line.slice(6)))
    }
  }
}

describe('comment pins (vault + runtime)', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  async function boot({ llm } = {}) {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      emActionTimeoutMs: 500,
      jevFetch: async () => { throw new Error('offline') },
      ...(llm ? { llm } : {}),
    })
    clean.push(() => started.close())
    const base = `http://127.0.0.1:${started.port}`
    const post = (path, body) => fetch(`${base}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }).then((r) => r.json())
    const get = (path) => fetch(`${base}${path}`).then((r) => r.json())
    return { t, started, post, get }
  }

  it('pins round-trip through the vault without moving the board revision, and survive doctor --rebuild', async () => {
    const { t, post, get } = await boot()
    const before = await get('/api/canvas/updatedAt?canvasId=home')
    const saved = await post('/api/canvas/save', {
      canvasId: 'home',
      snapshot: { shapes: Object.fromEntries(shapes.map((s) => [s.id, s])), pages: { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } }, currentPageId: 'page-1' },
      baseUpdatedAt: before.updatedAt ?? '',
    })
    expect(saved.ok).toBe(true)
    const canvasFile = join(vaultPaths(t.vault).canvases, 'home.json')
    const revs = async () => {
      const doc = JSON.parse(await readFile(canvasFile, 'utf8'))
      return { rev: doc.rev, contentRev: doc.contentRev }
    }
    const revBefore = await revs()
    const updatedBefore = (await get('/api/canvas/updatedAt?canvasId=home')).updatedAt

    const pin = { id: PIN_ID, x: 180, y: 150, shapeId: 'budget', dx: 80, dy: 50, pageId: 'page-1', text: 'Is this too low?', label: 'Budget', createdAt: '2026-09-29T10:00:00.000Z', updatedAt: '2026-09-29T10:00:00.000Z' }
    const out = await post('/api/comments/pin', { board: 'home', pin })
    expect(out.pins).toHaveLength(1)
    await post('/api/comments/pin', { board: 'home', pin: { ...pin, resolved: true, updatedAt: '2026-09-29T10:05:00.000Z' } })
    // An older write (another window) does not undo the newer one.
    await post('/api/comments/pin', { board: 'home', pin: { ...pin, resolved: false, updatedAt: '2026-09-29T10:01:00.000Z' } })

    const listed = await get('/api/comments?board=home')
    expect(listed.pins).toEqual([expect.objectContaining({ id: PIN_ID, shapeId: 'budget', dx: 80, dy: 50, text: 'Is this too low?', resolved: true })])
    expect(existsSync(join(t.vault, 'comments', 'home.json'))).toBe(true)

    // The board's revisions and the open canvas's freshness stamp did not move.
    expect(await revs()).toEqual(revBefore)
    expect((await get('/api/canvas/updatedAt?canvasId=home')).updatedAt).toBe(updatedBefore)

    // Bad ids never reach the disk.
    expect(await post('/api/comments/pin', { board: '../x', pin })).toEqual({ error: 'unknown board' })
    expect((await post('/api/comments/pin', { board: 'home', pin: { id: 'no/pe' } })).error).toBeTruthy()

    // App-data index wiped and rebuilt: pins are vault files, still there.
    await rebuildIndex(t.vault, t.ctx)
    expect(await readBoardPins(t.vault, 'home')).toEqual(listed.pins)
  }, 20000)

  it('savePin merges concurrent writes to one board', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const at = '2026-09-29T10:00:00.000Z'
    await Promise.all(['pinaaaa1', 'pinbbbb2', 'pincccc3'].map((id) => savePin(t.vault, 'daily-2026-09-29', { id, x: 1, y: 2, updatedAt: at })))
    expect((await readBoardPins(t.vault, 'daily-2026-09-29')).map((p) => p.id).sort()).toEqual(['pinaaaa1', 'pinbbbb2', 'pincccc3'])
  })

  it('a pin turn carries the comment line and a glance on the pin, and lands in its own thread', async () => {
    const calls = []
    const { t, started, post, get } = await boot({
      llm: async ({ messages }) => {
        calls.push(messages.map((m) => ({ ...m })))
        return { content: calls.length === 1 ? 'Main chat reply.' : 'That budget looks tight for the flights.', toolCalls: [] }
      },
    })
    const glancePlans = []
    const answer = (event) => {
      if (event.type !== 'action_request') return
      if (event.actionType === 'board_glance') glancePlans.push(event.params.plan)
      post('/api/muse/action-result', { actionId: event.actionId, result: event.actionType === 'board_glance'
        ? { dataUrl: PNG, mime: 'image/png', bytes: 70, ms: 9 }
        : { success: true } })
    }
    const canvasContext = { shapes }

    // The board's main chat first.
    await streamSse(started.port, { userMessage: 'hello board', surfaceId: 'home', canvasContext }, answer)
    const mainBefore = await get('/api/muse/surface-conversation?surfaceId=home')
    expect(mainBefore.messages.map((m) => m.content)).toEqual(['hello board', 'Main chat reply.'])

    // Then a comment pinned on "Budget".
    const events = []
    await streamSse(started.port, {
      userMessage: 'what do you think of this bit?',
      surfaceId: 'home',
      threadId: `pin:${PIN_ID}`,
      comment: { pinId: PIN_ID, x: 180, y: 150, shapeId: 'budget', glance: true },
      canvasContext,
    }, (event) => { events.push(event); answer(event) })

    const user = calls[1].at(-1)
    expect(user.role).toBe('user')
    const text = user.content[0].text
    expect(text.startsWith('[Comment pinned at (180, 150) on "Budget" (note), inside frame "Trip"; nearby: "Hotel", "Flights"]\n[The question is about the pinned note: read it first.]\n\n')).toBe(true)
    expect(text).toContain('what do you think of this bit?')
    expect(text).toContain('[Glance: where the user pinned this comment, area around "Budget".')
    expect(user.content[1].imageUrl.url).toBe(PNG)
    expect(glancePlans).toHaveLength(1)
    expect(glancePlans[0]).toMatchObject({ target: 'point', marker: { x: 180, y: 150 } })
    // The pin thread starts fresh: the main chat is not in its history.
    expect(calls[1].filter((m) => m.role === 'user' || m.role === 'assistant')).toHaveLength(1)
    expect(events.at(-1)).toMatchObject({ type: 'done', conversationPersisted: true })

    // Its own thread file; the main chat is untouched.
    const pinThread = await get(`/api/muse/surface-conversation?surfaceId=home.pin-${PIN_ID}`)
    expect(pinThread.messages.map((m) => m.content)).toEqual(['what do you think of this bit?', 'That budget looks tight for the flights.'])
    expect(pinThread.messages[0].content).not.toContain('[Comment pinned')
    expect(await get('/api/muse/surface-conversation?surfaceId=home')).toEqual(mainBefore)
    expect(existsSync(join(vaultPaths(t.vault).threads, `home.pin-${PIN_ID}.jsonl`))).toBe(true)

    // The journal keeps counts only, and the watcher prints a Comment line.
    const rows = (await readTurnJournal(t.vault, t.ctx)).filter((row) => !row.kind)
    const row = rows.at(-1)
    expect(row.comment).toEqual({ pin: true, anchored: 'shape' })
    expect(row.surfaceId).toBe('home')
    expect(row.thread).toBe(`threads/home.pin-${PIN_ID}.jsonl`)
    expect(JSON.stringify(row)).not.toContain('Budget')
    expect(rows[0].comment).toBeUndefined()
    expect(formatJevTurn(row)).toContain('Comment  pinned on a shape (own thread)')

    // A follow-up in the thread keeps the line, skips the picture, and keeps its history.
    await streamSse(started.port, {
      userMessage: 'and now?',
      surfaceId: 'home',
      threadId: `pin:${PIN_ID}`,
      comment: { pinId: PIN_ID, x: 900, y: 900, shapeId: null, glance: false },
      chatHistory: pinThread.messages,
      canvasContext,
    }, answer)
    const follow = calls[2].at(-1)
    expect(typeof follow.content).toBe('string')
    expect(follow.content.startsWith('[Comment pinned at (900, 900) on an empty spot]')).toBe(true)
    expect(glancePlans).toHaveLength(1)
    const lastRow = (await readTurnJournal(t.vault, t.ctx)).filter((r) => !r.kind).at(-1)
    expect(lastRow.comment).toEqual({ pin: true, anchored: 'point' })
  }, 30000)
})
