/**
 * What happens today when the closed-board writer
 * (src/runtime/closed-board-write.js) and an A6 window change the same board
 * at about the same time. The window's side runs through the real runtime
 * routes on a free port, over a temp vault.
 *
 * These tests record the behaviour as it is, also where a change is lost.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keepUnsavedShapesOnPull } from '../src/canvas-engine/core/cloudSavePayload.js'
import { cloudLoadCanvas, runQueuedVaultSave } from '../src/canvas-engine/core/persistenceController.js'
import { chooseInitialSnapshot } from '../src/canvas-engine/core/snapshotFreshness.js'
import { initVault } from '../src/commands/init.js'
import { applyBatchToClosedBoard } from '../src/runtime/closed-board-write.js'
import { startServer } from '../src/runtime/serve.js'
import { createProjectBoard, loadCanvas, saveCanvas } from '../src/storage/store.js'
import { StaleRevError } from '../src/vault/documents.js'
import { rmTempRoot, tempCtx } from './helpers.js'

// The real store. A test can set `afterLoad` to hold each load of the test's
// board once the file has been read, so two writes both start from the same file.
const gate = vi.hoisted(() => ({ afterLoad: null }))
vi.mock('../src/storage/store.js', async (importOriginal) => {
  const store = await importOriginal()
  return {
    ...store,
    loadCanvas: async (...args) => {
      const file = await store.loadCanvas(...args)
      if (gate.afterLoad && args[2] === BOARD.id) await gate.afterLoad()
      return file
    },
  }
})

const BOARD = { kind: 'project', id: 'shared-plan' }
const CANVAS_ID = 'project-shared-plan'

/** A hold that opens once `count` callers have reached it. */
function holdUntil(count) {
  let arrived = 0
  let open
  const opened = new Promise((resolve) => { open = resolve })
  return () => {
    arrived += 1
    if (arrived === count) open()
    return opened
  }
}

const note = (id, content, x) => ({
  id, type: 'note', pageId: 'page-1', parentId: null, x, y: 0, w: 240, h: 240, rotation: 0, locked: false, zIndex: 1, props: { content }, meta: {},
})
const addBox = (id) => ({
  id: `tx-${id}`,
  operations: [{ id: `make-${id}`, actionType: 'create', params: { type: 'primitive', config: { id, x: 600, y: 0, w: 200, h: 120, shape: 'rectangle' } } }],
})
const MOVE_PLAN = {
  id: 'tx-move',
  operations: [{ id: 'shift', actionType: 'manipulate', params: { operation: 'move', targets: ['plan'], params: { dx: 40, dy: 0 } } }],
}

describe('a closed-board write and an A6 window on the same board', () => {
  const clean = []
  let vault
  let ctx
  let base

  beforeEach(async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    vault = t.vault
    ctx = t.ctx
    await initVault(vault, ctx)
    await createProjectBoard(vault, { title: 'Shared plan' }, ctx)
    const empty = await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)
    await saveCanvas(vault, {
      ...BOARD,
      snapshot: { ...empty.document, shapes: { plan: note('plan', 'The plan', 0) } },
      expectedRev: empty.contentRev,
    }, ctx)
    const started = await startServer(vault, { ...ctx, skipVite: true, port: 0, jobRunner: false })
    clean.push(() => started.close())
    base = `http://127.0.0.1:${started.port}`
  })

  afterEach(async () => {
    gate.afterLoad = null
    vi.unstubAllGlobals()
    // The server closes before its vault goes away.
    for (const fn of clean.splice(0).reverse()) await fn()
  })

  const write = (batch, loaded) => applyBatchToClosedBoard(vault, { ...BOARD, batch, ...(loaded ? { loaded } : {}) }, ctx)
  const fileNow = () => loadCanvas(vault, BOARD.kind, BOARD.id, ctx)
  const post = async (path, body) => {
    const res = await fetch(`${base}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    return { status: res.status, body: await res.json() }
  }
  const windowLoads = async () => (await fetch(`${base}/api/canvas/load?canvasId=${CANVAS_ID}`)).json()
  /** The window's save: the board it loaded with `shapes` added or changed, on the revision it loaded. */
  const windowSaves = (opened, shapes) => post('/api/canvas/save', {
    canvasId: CANVAS_ID,
    snapshot: { ...opened.snapshot, shapes: { ...opened.snapshot.shapes, ...shapes } },
    baseUpdatedAt: opened.updatedAt,
  })

  describe('the file and the answers', () => {
    it('turns down the save of a window that loaded the board before the write, and keeps the write', async () => {
      const opened = await windowLoads()
      const written = await write(addBox('box'))
      expect(written.saved).toBe(true)

      const answer = await windowSaves(opened, { mine: note('mine', 'From the window', 300) })

      expect(answer).toEqual({
        status: 409,
        body: { error: 'stale', updatedAt: String(opened.rev + 1), rev: opened.rev + 1 },
      })
      const file = await fileNow()
      expect(file.contentRev).toBe(opened.rev + 1)
      expect(Object.keys(file.document.shapes).sort()).toEqual(['box', 'plan'])
    })

    it('refuses the write when a window saved after the writer loaded the board, and keeps the save', async () => {
      const loaded = await fileNow()
      const saved = await windowSaves(await windowLoads(), { mine: note('mine', 'From the window', 300) })
      expect(saved.status).toBe(200)

      const refused = await write(addBox('box'), loaded).catch((error) => error)

      expect(refused).toBeInstanceOf(StaleRevError)
      expect(refused).toMatchObject({ code: 'STALE_REV', expected: loaded.contentRev + 1, found: loaded.contentRev })
      const file = await fileNow()
      expect(file.contentRev).toBe(saved.body.rev)
      expect(Object.keys(file.document.shapes).sort()).toEqual(['mine', 'plan'])
    })

    // A rename or a star does not move contentRev, which is all the writer's
    // save is checked against. The writer leaves both alone.
    it('keeps a new name and a star given after the writer loaded the board', async () => {
      const loaded = await fileNow()
      expect((await post('/api/canvas/rename', { canvasId: CANVAS_ID, title: 'New name' })).status).toBe(200)
      expect((await post('/api/canvas/patch', { canvasId: CANVAS_ID, starred: true })).status).toBe(200)
      expect((await fileNow()).document).toMatchObject({ title: 'New name', starred: true })

      const written = await write(addBox('box'), loaded)

      expect(written.saved).toBe(true)
      const file = (await fileNow()).document
      expect(file).toMatchObject({ title: 'New name', starred: true })
      expect(Object.keys(file.shapes).sort()).toEqual(['box', 'plan'])
    })

    // The board's lock covers the save, not load, apply and save together.
    // If a lock ever covers all three, the second load never comes and this test times out.
    it('lands one of two writes that loaded the same file, and throws for the other until it is run again', async () => {
      const start = await fileNow()
      gate.afterLoad = holdUntil(2)
      const results = await Promise.allSettled([write(addBox('one')), write(addBox('two'))])
      gate.afterLoad = null

      // Which one wins is not fixed. That exactly one does is.
      const won = results[0].status === 'fulfilled' ? 0 : 1
      const ids = ['one', 'two']
      expect(results[won].value.saved).toBe(true)
      expect(results[1 - won].status).toBe('rejected')
      expect(results[1 - won].reason).toBeInstanceOf(StaleRevError)
      const file = await fileNow()
      expect(file.contentRev).toBe(start.contentRev + 1)
      expect(Object.keys(file.document.shapes).sort()).toEqual([ids[won], 'plan'].sort())

      await write(addBox(ids[1 - won]))
      expect(Object.keys((await fileNow()).document.shapes).sort()).toEqual(['one', 'plan', 'two'])
    })
  })

  describe('what the window does next', () => {
    /** Send the window's own `/api/...` calls to the runtime. `after` runs when one has been answered. */
    function connectWindow(after = async () => {}) {
      const realFetch = globalThis.fetch
      const calls = []
      vi.stubGlobal('fetch', async (url, init) => {
        if (!String(url).startsWith('/')) return realFetch(url, init)
        const res = await realFetch(`${base}${url}`, init)
        const path = String(url).split('?')[0]
        calls.push(`${path} ${res.status}`)
        await after(path)
        return res
      })
      return calls
    }

    /** Run the window's autosave for `snapshot`, loaded at `rev`. Returns what the person would be shown. */
    async function autosave(snapshot, rev) {
      const shown = { banner: 0, status: [] }
      const refs = {
        cloudWritesEnabledRef: { current: true },
        saveStatusTimer: { current: null },
        lastKnownCloudUpdatedAtRef: { current: rev },
        localSaveSeqRef: { current: 1 },
        sentBeaconsRef: { current: [] },
        cloudSaveUnlockedRef: { current: true },
      }
      await runQueuedVaultSave({
        label: 'Cloud save',
        cloudId: CANVAS_ID,
        capturedKey: CANVAS_ID,
        capturedSnapshot: snapshot,
        capturedLocalSaveSeq: 1,
        saveIfLeft: true,
        stillCurrent: () => true,
        refs,
        saveCtx: {
          ...refs,
          setSaveStatus: (status) => shown.status.push(status),
          raiseSyncConflict: () => { shown.banner += 1 },
          markRuntimeDown: () => { throw new Error('the runtime is up') },
        },
      })
      clearTimeout(refs.saveStatusTimer.current)
      return { ...shown, stillSaving: refs.cloudWritesEnabledRef.current, rev: refs.lastKnownCloudUpdatedAtRef.current }
    }

    it('sends no save, shows the conflict banner and stops saving when the write came before its autosave', async () => {
      const opened = await windowLoads()
      await write(addBox('box'))
      const calls = connectWindow()

      const after = await autosave(opened.snapshot, opened.updatedAt)

      expect(calls).toEqual(['/api/canvas/updatedAt 200'])
      expect(after).toEqual({ banner: 1, status: ['conflict'], stillSaving: false, rev: opened.updatedAt })
    })

    it('shows the same banner when the write lands between its check and its save', async () => {
      const opened = await windowLoads()
      const calls = connectWindow(async (path) => {
        if (path === '/api/canvas/updatedAt') await write(addBox('box'))
      })
      const mine = { ...opened.snapshot, shapes: { ...opened.snapshot.shapes, mine: note('mine', 'From the window', 300) } }

      const after = await autosave(mine, opened.updatedAt)

      expect(calls).toEqual(['/api/canvas/updatedAt 200', '/api/canvas/save 409'])
      expect(after).toEqual({ banner: 1, status: ['conflict'], stillSaving: false, rev: opened.updatedAt })
      expect(Object.keys((await fileNow()).document.shapes).sort()).toEqual(['box', 'plan'])
    })

    /** The person retyped the plan and added a note; meanwhile the writer moved the plan. */
    async function bothChanged() {
      const opened = await windowLoads()
      await write(MOVE_PLAN)
      connectWindow()
      const mine = { ...opened.snapshot, shapes: { plan: note('plan', 'The plan, retyped', 0), mine: note('mine', 'From the window', 300) } }
      return { opened, mine, vault: await cloudLoadCanvas(CANVAS_ID) }
    }

    it('keeps the items only the person has on Pull latest, but takes the file\'s copy of an item both changed', async () => {
      const { mine, vault: pulled } = await bothChanged()

      const { snapshot, kept } = keepUnsavedShapesOnPull(pulled.snapshot, mine)

      expect(kept).toBe(1)
      expect(snapshot.shapes.mine.props.content).toBe('From the window')
      // The writer only moved the note, yet the person's new text is gone.
      expect(snapshot.shapes.plan).toMatchObject({ x: 40, props: { content: 'The plan' } })
    })

    it('opens the file and drops everything unsaved when the person reopens the board instead of pulling', async () => {
      const { opened, mine, vault: found } = await bothChanged()

      // The browser's own copy still holds the unsaved edits, on the old revision.
      const chosen = chooseInitialSnapshot({
        localRecord: { snapshot: mine, savedAt: new Date().toISOString(), cloudUpdatedAt: opened.updatedAt },
        cloudResult: found,
      })

      // saveLocal: the browser's copy is replaced as well.
      expect(chosen).toMatchObject({ source: 'cloud', reason: 'cloud-newer-than-local-base', saveLocal: true, initialCloudSave: false, mergedLocalShapes: 0 })
      expect(Object.keys(chosen.snapshot.shapes)).toEqual(['plan'])
      expect(chosen.snapshot.shapes.plan).toMatchObject({ x: 40, props: { content: 'The plan' } })
    })
  })
})
