// @vitest-environment jsdom
/**
 * A daily board opened in a window, against the real vault store: the leaf is
 * given once, on the board's own day, and never comes back after a delete.
 */
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { history } from '../src/canvas-engine/core/history.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { CanvasRoot } from '../src/canvas-engine/rendering/CanvasRoot.jsx'
import { canvasFile } from '../src/lib/paths.js'
import { loadCanvas, saveCanvas } from '../src/storage/store.js'
import { todayDateKey } from '../src/utils/dateUtils.js'

const NOTE = { id: 'n', type: 'note', pageId: 'page-1', parentId: null, x: 160, y: 140, w: 220, h: 200, zIndex: 1, props: { content: 'Hi' }, meta: {} }
const PAGES = { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } }
const today = todayDateKey()

let dir, vault, ctx, saves, beforeSave, mounted, origFetch, defaultsAnswer
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body })
const read = (day = today) => loadCanvas(vault, 'daily', day, ctx)
const write = (shapes, extra = {}, day = today) => saveCanvas(vault, { kind: 'daily', id: day, snapshot: { version: 2, shapes, pages: PAGES, currentPageId: 'page-1', ...extra } }, ctx)
const leafCards = (shapes) => Object.values(shapes).filter((s) => s.meta?.dailyLeaf === 'card')
const store = () => useCanvasStore.getState()

/** /api/canvas over the real store, as canvas-http.js answers it. */
async function api(url, init) {
  const { pathname, searchParams } = new URL(url, 'http://a6.local')
  const day = (id) => String(id).replace(/^daily-/, '')
  if (pathname === '/api/canvas/load' || pathname === '/api/canvas/updatedAt') {
    const loaded = await read(day(searchParams.get('canvasId')))
    return reply(200, loaded ? { found: true, snapshot: loaded.document, rev: loaded.contentRev, updatedAt: String(loaded.contentRev) } : { found: false })
  }
  if (pathname === '/api/canvas/save') {
    const body = JSON.parse(init.body)
    await beforeSave?.()
    beforeSave = null
    try {
      const saved = await saveCanvas(vault, { kind: 'daily', id: day(body.canvasId), snapshot: body.snapshot, expectedRev: body.baseUpdatedAt ? Number(body.baseUpdatedAt) : null }, ctx)
      saves.push(saved)
      return reply(200, { ok: true, rev: saved.contentRev })
    } catch (error) {
      return error.code === 'STALE_REV' ? reply(409, { updatedAt: String(error.expected) }) : reply(500, { error: error.message })
    }
  }
  if (pathname === '/api/canvas/defaults') return defaultsAnswer()
  return reply(200, {})
}

async function openBoard(day = today) {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  let ready = false
  mounted = { host, root }
  await act(async () => {
    root.render(createElement(CanvasRoot, {
      persistenceKey: `a6-daily-${day}`, cloudCanvasId: `daily-${day}`, gridVisible: false,
      dailyLeafDate: day, onReadyChange: (value) => { ready = value },
    }))
  })
  await act(async () => { await vi.waitFor(() => expect(ready).toBe(true), { timeout: 5000 }) })
}

async function closeBoard() {
  if (!mounted) return
  await act(async () => mounted.root.unmount())
  mounted.host.remove()
  mounted = null
  // The last flush to the vault runs after the board is gone.
  await new Promise((done) => setTimeout(done, 100))
}

beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  dir = await mkdtemp(join(tmpdir(), 'a6-leaf-'))
  vault = join(dir, 'vault')
  ctx = { env: { ...process.env, A6_APPDATA: join(dir, 'appdata') } }
  saves = []
  beforeSave = null
  defaultsAnswer = () => reply(200, { defaults: {} })
  origFetch = globalThis.fetch
  globalThis.fetch = api
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(async () => {
  await closeBoard()
  store().reset()
  globalThis.fetch = origFetch
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

it('gives a new board today its leaf and marks the file, outside undo', async () => {
  await openBoard()
  expect(leafCards(store().shapes)).toHaveLength(1)
  expect(store().selectedIds.size).toBe(0)
  expect(history.canUndo?.() ?? false).toBe(false)
  const { document } = await read()
  expect(document.dailyLeaf).toBe(true)
  expect(leafCards(document.shapes)).toHaveLength(1)
})

it('gives a board made the day before its leaf, once, and writes the file once', async () => {
  await write({ n: NOTE })
  await openBoard()
  expect(leafCards(store().shapes)).toHaveLength(1)
  expect(store().shapes.n).toMatchObject({ x: 160, y: 140 })
  await closeBoard()
  await openBoard()
  await closeBoard()
  expect(saves.filter((s) => !s.unchanged)).toHaveLength(1)
  expect(leafCards((await read()).document.shapes)).toHaveLength(1)
})

it('does not bring back a leaf the person deleted', async () => {
  await write({ n: NOTE })
  await openBoard()
  await act(async () => store().deleteShapes(Object.values(store().shapes).filter((s) => s.id !== 'n').map((s) => s.id)))
  await closeBoard()
  expect(Object.keys((await read()).document.shapes)).toEqual(['n'])
  await openBoard()
  expect(Object.keys(store().shapes)).toEqual(['n'])
})

it('does not touch a board from before the mark, and remembers when its leaf goes', async () => {
  const card = { ...NOTE, id: 'old', meta: { dailyLeaf: 'card' } }
  await write({ n: NOTE, old: card })
  const file = canvasFile(vault, 'daily', today)
  const [text, { mtimeMs }] = [await readFile(file, 'utf8'), await stat(file)]
  await openBoard()
  await closeBoard()
  expect(await readFile(file, 'utf8')).toBe(text)
  expect((await stat(file)).mtimeMs).toBe(mtimeMs)

  await openBoard()
  await act(async () => store().deleteShapes(['old']))
  await closeBoard()
  expect((await read()).document.dailyLeaf).toBe(true)
  await openBoard()
  expect(Object.keys(store().shapes)).toEqual(['n'])
})

it('gives nothing on another day', async () => {
  await openBoard('2020-01-02')
  expect(store().shapes).toEqual({})
  await closeBoard()
  expect(await read('2020-01-02')).toBeNull()
})

it('shows the other window\'s leaf when both open the board at once', async () => {
  await write({ n: NOTE })
  beforeSave = async () => {
    const { document, contentRev } = await read()
    const theirs = { ...NOTE, id: 'theirs', x: 600, meta: { dailyLeaf: 'card' } }
    await saveCanvas(vault, { kind: 'daily', id: today, snapshot: { ...document, shapes: { ...document.shapes, theirs }, dailyLeaf: true }, expectedRev: contentRev }, ctx)
  }
  await openBoard()
  expect(leafCards(store().shapes).map((s) => s.id)).toEqual(['theirs'])
  await closeBoard()
  expect(leafCards((await read()).document.shapes).map((s) => s.id)).toEqual(['theirs'])
})

it('keeps the mark when a window that does not know it saves', async () => {
  await write({ n: NOTE }, { dailyLeaf: true })
  const { contentRev } = await read()
  await saveCanvas(vault, { kind: 'daily', id: today, snapshot: { version: 2, shapes: {}, pages: PAGES, currentPageId: 'page-1' }, expectedRev: contentRev }, ctx)
  expect((await read()).document.dailyLeaf).toBe(true)
})

const startDaysWith = (dailyStart) => { defaultsAnswer = () => reply(200, { defaults: { board: { dailyStart } } }) }

it('gives no leaf and no mark when days start with nothing, and the leaf once that is switched back', async () => {
  startDaysWith('none')
  await write({ n: NOTE })
  await openBoard()
  expect(Object.keys(store().shapes)).toEqual(['n'])
  await closeBoard()
  const { document } = await read()
  expect(Object.keys(document.shapes)).toEqual(['n'])
  expect(document).not.toHaveProperty('dailyLeaf')

  startDaysWith('calendar')
  await openBoard()
  expect(leafCards(store().shapes)).toHaveLength(1)
  expect((await read()).document.dailyLeaf).toBe(true)
})

it('leaves a leaf that is already on the board when days start with nothing', async () => {
  await openBoard()
  await closeBoard()
  startDaysWith('none')
  await openBoard()
  await closeBoard()
  expect(leafCards((await read()).document.shapes)).toHaveLength(1)
})

it.each([
  ['the runtime answers with an error', () => reply(500, { error: 'no' })],
  ['the request fails', () => { throw new TypeError('fetch failed') }],
  ['the answer is not readable', () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad json') } })],
  ['the choice is one this A6 does not know', () => reply(200, { defaults: { board: { dailyStart: 'someday' } } })],
])('gives the leaf when %s', async (_why, answer) => {
  defaultsAnswer = answer
  await openBoard()
  expect(leafCards(store().shapes)).toHaveLength(1)
})
