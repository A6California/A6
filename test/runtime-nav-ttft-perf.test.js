import { mkdir, readFile, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { openIndex } from '../src/index/db.js'
import { canvasFile, vaultPaths } from '../src/lib/paths.js'
import { matchedLine, matchedLineForWords, switcherResults } from '../src/lib/sidebar-lists.js'
import {
  foldSearchText,
  matchesFoldedWords,
  matchesQuery,
  splitSearchWords,
} from '../src/pages/homeDeskText.js'
import { readBoardTitle } from '../src/runtime/board-title.js'
import { writeBoardMark, writeEditLedger } from '../src/runtime/board-mark.js'
import {
  assembleTurnMessages,
  createTurnStream,
  initTurnBootstrap,
  prepareBoardContext,
} from '../src/runtime/em-turn-setup.js'
import {
  buildBoardIndex,
  buildHome,
  clearBoardPictureCache,
} from '../src/runtime/home-http.js'
import { startServer } from '../src/runtime/serve.js'
import {
  __resetBoardsListStoreForTests,
  getBoardsListSnapshot,
  refreshBoardsList,
  refreshBoardsListIfStale,
  subscribeBoardsList,
} from '../src/services/boardsListStore.js'
import { emitEmEventForTest } from '../src/services/museRuntimeEvents.js'
import { saveCanvas } from '../src/storage/store.js'
import { applyCalendarDotsFromCanvases } from '../src/utils/storage.js'
import { rmTempRoot, sampleDocument, tempCtx } from './helpers.js'

const clean = []

afterEach(async () => {
  clearBoardPictureCache()
  __resetBoardsListStoreForTests()
  vi.unstubAllGlobals()
  while (clean.length) await clean.pop()()
})

async function makeVault() {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  await initVault(t.vault, t.ctx)
  return t
}

function doc(shapes, extra = {}) {
  return { ...sampleDocument(), ...extra, shapes: Object.fromEntries(shapes.map((s) => [s.id, s])) }
}

const note = (id, x, y, content) => ({
  id,
  type: 'note',
  x,
  y,
  w: 220,
  h: 160,
  props: { content, color: 'yellow' },
})

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeBrowserStubs(fetchImpl) {
  const win = new EventTarget()
  const docTarget = new EventTarget()
  docTarget.visibilityState = 'visible'
  const store = new Map()
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
    key: (index) => Array.from(store.keys())[index] ?? null,
    get length() { return store.size },
  }
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', docTarget)
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('fetch', fetchImpl)
  return { win, docTarget, store }
}

describe('persistent SQLite db and one-shot home title in startServer', () => {
  it('opens an owned persistent db on boot, serves routes, and closes it on shutdown', async () => {
    const t = await makeVault()
    await saveCanvas(t.vault, { kind: 'project', id: 'alpha', title: 'Alpha', snapshot: doc([note('n1', 0, 0, 'Hi')]) }, t.ctx)

    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, jobRunner: false, port: 0 })
    clean.push(() => started.close())

    expect(started.db?.open).toBe(true)
    for (const path of ['/api/canvas/list', '/api/boards/index', '/api/home?today=2026-10-10']) {
      const res = await fetch(`http://127.0.0.1:${started.port}${path}`)
      expect(res.status).toBe(200)
    }

    await started.close()
    clean.pop()
    expect(started.db.open).toBe(false)
  })

  it('reuses a caller-supplied ctx.db across requests without closing it on shutdown', async () => {
    const t = await makeVault()
    await saveCanvas(t.vault, { kind: 'project', id: 'beta', title: 'Beta', snapshot: doc([note('n1', 0, 0, 'Reuse')]) }, t.ctx)

    const db = openIndex(t.vault, t.env, t.ctx.platform)
    clean.push(() => { if (db.open) db.close() })
    const origPrepare = db.prepare.bind(db)
    let queriesDuringRequests = 0
    let counting = false
    db.prepare = (sql) => {
      if (counting) queriesDuringRequests += 1
      return origPrepare(sql)
    }

    const started = await startServer(t.vault, { ...t.ctx, db, skipVite: true, jobRunner: false, port: 0 })
    clean.push(() => started.close())
    counting = true

    const listRes = await fetch(`http://127.0.0.1:${started.port}/api/canvas/list`)
    const indexRes = await fetch(`http://127.0.0.1:${started.port}/api/boards/index`)
    const homeRes = await fetch(`http://127.0.0.1:${started.port}/api/home?today=2026-10-10`)
    expect(listRes.status).toBe(200)
    expect(indexRes.status).toBe(200)
    expect(homeRes.status).toBe(200)
    expect(queriesDuringRequests).toBeGreaterThanOrEqual(3)

    await started.close()
    clean.pop()
    expect(db.open).toBe(true)
  })

  it('closes owned resources when startup fails to bind', async () => {
    const t1 = await makeVault()
    const t2 = await makeVault()
    const first = await startServer(t1.vault, { ...t1.ctx, skipVite: true, jobRunner: false, port: 0 })
    clean.push(() => first.close())

    await expect(startServer(t2.vault, { ...t2.ctx, skipVite: true, jobRunner: false, port: first.port })).rejects.toThrow()
    const health = await fetch(`http://127.0.0.1:${first.port}/health`)
    expect(health.status).toBe(200)
  })

  it('runs ensureHomeBoardTitle once at boot and skips per-request checks when homeTitleEnsured is true', async () => {
    const t = await makeVault()
    const homeFile = canvasFile(t.vault, 'home', 'home')
    await saveCanvas(t.vault, {
      kind: 'home',
      id: 'home',
      title: 'A6 Thinking Partner',
      snapshot: doc([note('h1', 0, 0, 'Inbox card')]),
    }, t.ctx)

    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, jobRunner: false, port: 0 })
    clean.push(() => started.close())

    const migrated = JSON.parse(await readFile(homeFile, 'utf8'))
    expect(migrated.title).toBe('Home')

    // Put legacy title back directly on disk; guarded endpoints/helpers skip rewriting it.
    await writeFile(homeFile, JSON.stringify({ ...migrated, title: 'A6 Thinking Partner' }))

    const listRes = await fetch(`http://127.0.0.1:${started.port}/api/canvas/list`)
    expect(listRes.status).toBe(200)
    await buildBoardIndex(t.vault, { ctx: { ...t.ctx, homeTitleEnsured: true } })
    await buildHome(t.vault, { today: '2026-10-10', ctx: { ...t.ctx, homeTitleEnsured: true } })
    expect(JSON.parse(await readFile(homeFile, 'utf8')).title).toBe('A6 Thinking Partner')

    // Without homeTitleEnsured, direct callers still normalize it.
    await buildBoardIndex(t.vault, { ctx: t.ctx })
    expect(JSON.parse(await readFile(homeFile, 'utf8')).title).toBe('Home')
  })
})

describe('home-http mtime+size picture cache', () => {
  beforeEach(() => clearBoardPictureCache())

  it('returns cached pictures on mtime+size hit, avoids mutating cached words, and invalidates on change or clear', async () => {
    const t = await makeVault()
    await saveCanvas(t.vault, {
      kind: 'project',
      id: 'cache-board',
      title: 'Cache board',
      snapshot: doc([note('n1', 0, 0, 'Alpha entry')]),
    }, t.ctx)
    await saveCanvas(t.vault, {
      kind: 'daily',
      id: '2026-10-10',
      snapshot: doc([note('d1', 0, 0, 'Daily entry')]),
    }, t.ctx)

    // Pin whole-millisecond mtime so restoring it after overwrite matches APFS sub-ms precision.
    const file = canvasFile(t.vault, 'project', 'cache-board')
    const pinnedTime = new Date(1700000000000)
    await utimes(file, pinnedTime, pinnedTime)

    const firstHome = await buildHome(t.vault, { today: '2026-10-10', ctx: t.ctx })
    expect(firstHome.boards.find((b) => b.id === 'cache-board').words).toBe('Alpha entry')
    expect(firstHome.days.find((d) => d.day === '2026-10-10').words).toBeUndefined()

    const firstIndex = await buildBoardIndex(t.vault, { ctx: t.ctx })
    expect(firstIndex.boards.find((b) => b.id === 'cache-board').words).toBe('Alpha entry')

    // Overwrite file with identical byte size and restore exact mtime -> cache hit skips disk parse.
    const raw = await readFile(file, 'utf8')
    const patchedSameLen = raw.replace('Alpha entry', 'Omega entry')
    expect(patchedSameLen.length).toBe(raw.length)
    await writeFile(file, patchedSameLen)
    await utimes(file, pinnedTime, pinnedTime)

    const cachedHome = await buildHome(t.vault, { today: '2026-10-10', ctx: t.ctx })
    expect(cachedHome.boards.find((b) => b.id === 'cache-board').words).toBe('Alpha entry')

    // Clearing the cache (or saving a different size/mtime) observes the new content.
    clearBoardPictureCache()
    const freshHome = await buildHome(t.vault, { today: '2026-10-10', ctx: t.ctx })
    expect(freshHome.boards.find((b) => b.id === 'cache-board').words).toBe('Omega entry')

    await saveCanvas(t.vault, {
      kind: 'project',
      id: 'cache-board',
      title: 'Cache board',
      expectedRev: 1,
      snapshot: doc([note('n1', 0, 0, 'Updated board text')]),
    }, t.ctx)
    const afterEdit = await buildBoardIndex(t.vault, { ctx: t.ctx })
    expect(afterEdit.boards.find((b) => b.id === 'cache-board').words).toBe('Updated board text')
  })
})

describe('readBoardTitle SQLite fast path and fallback', () => {
  it('reads display titles from SQLite when indexed and falls back to raw vault JSON when absent', async () => {
    const t = await makeVault()
    await saveCanvas(t.vault, {
      kind: 'project',
      id: 'sql-board',
      title: 'Indexed Name',
      snapshot: doc([note('n1', 0, 0, 'Card')]),
    }, t.ctx)
    await saveCanvas(t.vault, {
      kind: 'home',
      id: 'home',
      title: 'Home',
      snapshot: doc([note('h1', 0, 0, 'Inbox')]),
    }, t.ctx)
    await saveCanvas(t.vault, {
      kind: 'daily',
      id: '2026-10-10',
      snapshot: doc([note('d1', 0, 0, 'Day')]),
    }, t.ctx)

    // Overwrite project disk file with different title without updating SQLite: fast path reads SQLite.
    const db = openIndex(t.vault, t.env, t.ctx.platform)
    clean.push(() => { if (db.open) db.close() })
    await writeFile(canvasFile(t.vault, 'project', 'sql-board'), JSON.stringify({ ...sampleDocument(), title: 'Disk Only Name' }))
    const ctxWithDb = { ...t.ctx, db }
    expect(await readBoardTitle(t.vault, 'project-sql-board', ctxWithDb)).toBe('Indexed Name')
    expect(await readBoardTitle(t.vault, 'home', ctxWithDb)).toBe('Inbox')
    expect(await readBoardTitle(t.vault, 'daily-2026-10-10', ctxWithDb)).toBe('2026-10-10')

    // Raw file not in SQLite falls back to vault file scan.
    await mkdir(vaultPaths(t.vault).projects, { recursive: true })
    await writeFile(canvasFile(t.vault, 'project', 'raw-only'), JSON.stringify({ ...sampleDocument(), title: 'Raw Fallback' }))
    expect(await readBoardTitle(t.vault, 'project-raw-only', ctxWithDb)).toBe('Raw Fallback')
    expect(await readBoardTitle(t.vault, 'project-missing', ctxWithDb)).toBeNull()
  })
})

describe('em-turn-setup parallel preflight and auto-glance overlap', () => {
  it('runs initTurnBootstrap, prepareBoardContext, and assembleTurnMessages I/O concurrently', async () => {
    const t = await makeVault()
    await saveCanvas(t.vault, {
      kind: 'project',
      id: 'alpha',
      title: 'Alpha Plan',
      snapshot: doc([note('n1', 0, 0, 'Goal')]),
    }, t.ctx)
    const db = openIndex(t.vault, t.env, t.ctx.platform)
    clean.push(() => { if (db.open) db.close() })

    const order = []
    const capDeferred = deferred()
    const ctx = {
      ...t.ctx,
      db,
      modelCapabilitiesFetch: vi.fn(async () => {
        order.push('modelCapabilities:start')
        await capDeferred.promise
        order.push('modelCapabilities:done')
        return new Response(JSON.stringify({
          data: [{ id: 'vendor/custom-vision', architecture: { input_modalities: ['text', 'image'] } }],
        }), { status: 200 })
      }),
    }

    const res = { on: vi.fn(), writeHead: vi.fn(), write: vi.fn(), end: vi.fn(), writableEnded: false }
    const { rawSse, quiet, state } = createTurnStream(res, Date.now())
    const keys = { openrouter: 'sk-test', preferredModel: 'vendor/custom-vision' }
    const body = {
      surfaceId: 'project-alpha',
      userId: 'local',
      userMessage: 'Review this board',
      canvasContext: { shapes: { n1: note('n1', 0, 0, 'Goal') } },
    }

    const bootPromise = initTurnBootstrap({ body, keys, vaultRoot: t.vault, ctx, startedAt: Date.now(), turnId: 't-1', quiet, state })
    await Promise.resolve()
    expect(ctx.modelCapabilitiesFetch).toHaveBeenCalledTimes(1)
    capDeferred.resolve()
    const boot = await bootPromise
    expect(boot.canGlance).toBe(true)

    await writeBoardMark(t.vault, 'project-alpha', { shapes: {}, selectedIds: [] }, ctx)
    await writeEditLedger(t.vault, 'project-alpha', { at: new Date().toISOString(), entries: [] }, ctx)
    const board = await prepareBoardContext({ body, boot, vaultRoot: t.vault, ctx, state })
    expect(board.lastEdits).not.toBeNull()

    const convDeferred = deferred()
    const glanceDeferred = deferred()
    const elsewhereDeferred = deferred()
    boot.surfaceStore.getConversation = vi.fn(async () => {
      order.push('history:start')
      await convDeferred.promise
      order.push('history:done')
      return []
    })
    state.glance = {
      auto: vi.fn(async () => {
        order.push('glance:start')
        await glanceDeferred.promise
        order.push('glance:done')
        return { dataUrl: 'data:image/png;base64,AA==', key: '[1] n1' }
      }),
      counts: () => null,
    }
    const preflight = {
      elsewhereRead: elsewhereDeferred.promise,
      jevShadow: { peek: () => null },
    }

    const assembledPromise = assembleTurnMessages({
      body,
      boot,
      board,
      preflight,
      jevBudgetMs: 10,
      vaultRoot: t.vault,
      ctx,
      state,
    })

    // Both history and autoGlance start immediately in parallel before either resolves.
    await vi.waitFor(() => {
      expect(order).toContain('history:start')
      expect(order).toContain('glance:start')
    })

    elsewhereDeferred.resolve({ text: '', counts: { boards: 0, items: 0 } })
    convDeferred.resolve([])
    glanceDeferred.resolve()

    const result = await assembledPromise
    expect(result.boardTitle).toBe('Alpha Plan')
    const userMsg = result.messages.at(-1)
    expect(Array.isArray(userMsg.content)).toBe(true)
    expect(userMsg.content.some((part) => part.type === 'image_url')).toBe(true)
    expect(rawSse).toBeDefined()
  })
})

describe('boardsListStore shared nav store', () => {
  it('dedupes concurrent fetches, syncs calendar dots in one pass, skips nav refetches, and refreshes when stale', async () => {
    const firstBatch = deferred()
    let fetchCount = 0
    const fetchMock = vi.fn(async () => {
      fetchCount += 1
      if (fetchCount === 1) return firstBatch.promise
      return {
        ok: true,
        json: async () => ({
          canvases: [{ canvasId: 'daily-2026-10-10' }, { canvasId: 'daily-2026-10-11' }],
          boards: [{ id: 'a', kind: 'project', title: 'Updated', canvasId: 'project-a', href: '/project/a' }],
        }),
      }
    })
    const { win, docTarget, store } = makeBrowserStubs(fetchMock)
    let refreshEvents = 0
    win.addEventListener('projects-refresh', () => { refreshEvents += 1 })

    const onUpdate = vi.fn()
    const unsub = subscribeBoardsList(onUpdate)

    const p1 = refreshBoardsList()
    const p2 = refreshBoardsList()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    firstBatch.resolve({
      ok: true,
      json: async () => ({
        canvases: [{ canvasId: 'daily-2026-10-10' }],
        boards: [{ id: 'a', kind: 'project', title: 'Initial', canvasId: 'project-a', href: '/project/a' }],
      }),
    })
    await Promise.all([p1, p2])

    expect(getBoardsListSnapshot().loaded).toBe(true)
    expect(getBoardsListSnapshot().boards[0].title).toBe('Initial')
    expect(store.get('a6:has-content:local:2026-10-10')).toBe('true')
    // No second fetch and no projects-refresh storm.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(refreshEvents).toBe(0)

    // Route changes when clean cause 0 fetches.
    expect(refreshBoardsListIfStale()).toBeNull()
    expect(refreshBoardsListIfStale()).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // board_saved marks dirty without immediately fetching; next navigation refreshes once.
    emitEmEventForTest({ type: 'board_saved', surfaceId: 'project-a' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await refreshBoardsListIfStale()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(getBoardsListSnapshot().boards[0].title).toBe('Updated')
    expect(store.get('a6:has-content:local:2026-10-11')).toBe('true')
    expect(refreshBoardsListIfStale()).toBeNull()

    // Global events trigger refresh while subscribed, and stop after unsubscribe.
    win.dispatchEvent(new Event('projects-refresh'))
    await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(3))
    expect(fetchMock).toHaveBeenCalledTimes(3)
    refreshEvents = 0 // reset after our test dispatch

    docTarget.visibilityState = 'hidden'
    docTarget.dispatchEvent(new Event('visibilitychange'))
    expect(fetchMock).toHaveBeenCalledTimes(3)

    docTarget.visibilityState = 'visible'
    docTarget.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(4))
    expect(fetchMock).toHaveBeenCalledTimes(4)

    unsub()
    win.dispatchEvent(new Event('projects-refresh'))
    docTarget.dispatchEvent(new Event('visibilitychange'))
    await Promise.resolve()
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('applyCalendarDotsFromCanvases returns only newly written daily dot count', () => {
    const { store } = makeBrowserStubs(vi.fn())
    const added = applyCalendarDotsFromCanvases('local', [
      { canvasId: 'home' },
      { canvasId: 'daily-2026-10-08' },
      { canvasId: 'daily-2026-10-09' },
      { canvasId: 'daily-not-a-date' },
      { canvasId: 'project-alpha' },
    ])
    expect(added).toBe(2)
    expect(store.get('a6:has-content:local:2026-10-08')).toBe('true')
    expect(store.get('a6:has-content:local:2026-10-09')).toBe('true')
    expect(applyCalendarDotsFromCanvases('local', [{ canvasId: 'daily-2026-10-08' }])).toBe(0)
  })
})

describe('WeakMap-cached ⌘K and Desk search parity', () => {
  it('preserves diacritic folding, line matching, and cache invalidation when board fields change', () => {
    const boardA = {
      id: 'cafe',
      kind: 'project',
      surfaceId: 'project-cafe',
      title: 'Café résumé',
      lines: ['Tromsø itinerary', 'Fjord ferry'],
      words: 'aurora borealis',
      editedAt: 20,
    }
    const boardB = {
      id: 'studio',
      kind: 'project',
      surfaceId: 'project-studio',
      title: 'Studio notes',
      lines: ['Typography spacing'],
      words: 'inter grotesque',
      editedAt: 30,
    }
    const archived = {
      id: 'old',
      kind: 'project',
      surfaceId: 'project-old',
      title: 'Café archive',
      lines: ['Tromsø'],
      words: 'aurora',
      archived: true,
      editedAt: 50,
    }
    const boards = [boardA, boardB, archived]

    expect(foldSearchText('Café résumé')).toBe('cafe resume')
    expect(foldSearchText('Tromsø')).toBe('tromsø')
    expect(splitSearchWords('  CAFÉ   aurora ')).toEqual(['cafe', 'aurora'])

    expect(matchesQuery(boardA, 'cafe resume')).toBe(true)
    expect(matchesQuery(boardA, 'tromsø aurora')).toBe(true)
    expect(matchesFoldedWords(boardA, ['fjord', 'ferry'])).toBe(true)
    expect(matchesQuery(boardA, 'missing')).toBe(false)

    expect(switcherResults(boards, 'cafe').map((b) => b.id)).toEqual(['cafe'])
    expect(switcherResults(boards, 'aurora').map((b) => b.id)).toEqual(['cafe'])
    expect(matchedLine(boardA, 'tromsø')).toBe('Tromsø itinerary')
    expect(matchedLine(boardA, 'cafe')).toBe('')
    expect(matchedLineForWords(boardB, ['spacing'])).toBe('Typography spacing')

    // Mutate fields on the same object reference: cache invalidates automatically.
    boardA.title = 'New Nordic'
    boardA.lines = ['Oslo harbor']
    boardA.words = 'birch oak'
    expect(matchesQuery(boardA, 'cafe')).toBe(false)
    expect(matchesQuery(boardA, 'nordic oak')).toBe(true)
    expect(matchedLine(boardA, 'harbor')).toBe('Oslo harbor')
  })
})
