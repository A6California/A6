/**
 * Full browser proof for the `em-background-runs` promise (A6-640, A6-645, A6-647):
 *
 * 1. Queued background runs on one board execute in order: the second shows as
 *    queued ("Up next" / "1 next") in the UI while the first runs, then runs
 *    after the first finishes and both land cleanly without overlapping.
 * 2. On a crowded board, a report lands in the nearest open space near the
 *    viewport and re-checks the live board at delivery time so a note the
 *    person added in the planned spot mid-run is never covered or moved.
 * 3. Discarding a waiting background run via the UI Discard button OR typing
 *    bare "cancel" in chat (with Editions off) prevents it from ever landing.
 *
 * Runs the real A6 local runtime against an isolated temp vault with scripted
 * LLM + stubbed OpenRouter responses (zero external network calls).
 */
import { test, expect } from '@playwright/test'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { initVault } from '../../src/commands/init.js'
import { saveModelKeys } from '../../src/runtime/keys.js'
import { startServer } from './helpers/ownServer.js'
import { createVaultKv } from '../../src/runtime/vault-kv.js'
import { createEmJob } from '../../server/agent-v2/jobs/museJobStore.js'

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const DIST_DIR = join(REPO, 'dist')
const PORT = Number(process.env.A6_PORT || 7390) + 43
const baseUrl = `http://127.0.0.1:${PORT}`

const realFetch = globalThis.fetch

let root
let vault
let ctx
let a6 = null
let llmHandler = null
let openRouterCalls = []
let searchGates = new Map()

const overlaps = (a, b, pad = 0) => (
  a.x < b.x + b.w + pad
  && b.x < a.x + a.w + pad
  && a.y < b.y + b.h + pad
  && b.y < a.y + a.h + pad
)

async function postJson(path, body) {
  const res = await realFetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() }
}

async function getJson(path) {
  const res = await realFetch(`${baseUrl}${path}`)
  return { status: res.status, body: await res.json() }
}

async function createBoard(title) {
  const res = await postJson('/api/canvas/create', { title })
  expect(res.status).toBe(200)
  return { surfaceId: res.body.canvasId, href: res.body.href }
}

async function openBoard(page, path) {
  await page.goto(`${baseUrl}${path}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
  if (!(await page.getByTestId('em-panel').isVisible().catch(() => false))) {
    await page.getByTestId('em-toggle').click()
  }
  await expect(page.getByTestId('em-input')).toBeEnabled()
}

const getShapes = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes || {}))

function installOpenRouterStub() {
  const topics = ['solar sails', 'ion thrusters', 'kelp forests']
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url)
    if (!target.startsWith('https://openrouter.ai/')) return realFetch(url, init)
    const body = JSON.parse(init.body || '{}')
    const raw = JSON.stringify(body).toLowerCase()
    const topic = topics.find((item) => raw.includes(item)) || 'unknown'
    if (body.plugins) {
      openRouterCalls.push({ kind: 'search', topic })
      const gate = searchGates.get(topic)
      if (gate) await gate
      const text = `${topic} findings: well-sourced material explaining ${topic} in detail. `.repeat(20)
      return new Response(JSON.stringify({
        output: [{
          type: 'message',
          content: [{
            type: 'output_text',
            text,
            annotations: [{
              type: 'url_citation',
              url_citation: {
                url: `https://sources.example/${encodeURIComponent(topic)}`,
                title: `Source on ${topic}`,
                content: `Evidence about ${topic}.`,
              },
            }],
          }],
        }],
      }), { status: 200 })
    }
    openRouterCalls.push({ kind: 'writer', topic })
    const html = `<h1>${topic}</h1><p>${`Synthesized findings about ${topic}. `.repeat(10)}</p>`
    return new Response(JSON.stringify({
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ html }) }] }],
      choices: [{ message: { content: JSON.stringify({ sections: [{ kind: 'document', title: topic, html }] }) } }],
    }), { status: 200 })
  }
}

test.beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'a6-bg-runs-'))
  vault = join(root, 'vault')
  const env = {
    ...process.env,
    A6_APPDATA: join(root, 'appdata'),
    A6_EDITIONS: '0',
    A6_DREAMING: '0',
    A6_FEEDBACK_CHECKIN: '0',
    A6_CLOUD_BACKUP: '0',
    A6_DIAGNOSTICS: '0',
    HOME: root,
  }
  for (const key of ['OPENROUTER_API_KEY', 'A6_OPENROUTER_API_KEY', 'A6_BASE_URL', 'A6_LANGSMITH_API_KEY', 'A6_BETA_TESTER', 'A6_PORT', 'A6_VAULT']) {
    delete env[key]
  }
  ctx = { env, platform: process.platform }
  await initVault(vault, ctx)
  await saveModelKeys(vault, { openrouter: 'sk-test-not-real' }, ctx)
  installOpenRouterStub()

  const staticRoot = existsSync(join(DIST_DIR, 'index.html')) ? DIST_DIR : undefined
  a6 = await startServer(vault, {
    ...ctx,
    port: PORT,
    host: '127.0.0.1',
    ...(staticRoot ? { staticRoot } : {}),
    jevFetch: async () => { throw new Error('offline') },
    llm: async (req) => {
      if (llmHandler) return llmHandler(req)
      return { content: 'Ready when you are.', toolCalls: [] }
    },
    jobRunnerOptions: { idleMs: 50, dreamer: null, cloudBackup: null, diagnostics: null, bugReports: null },
  })
})

test.afterAll(async () => {
  globalThis.fetch = realFetch
  await a6?.close()
  a6 = null
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {})
})

test.beforeEach(async ({ page }) => {
  llmHandler = null
  openRouterCalls = []
  searchGates = new Map()
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
    localStorage.setItem('a6:nav-sheet', 'true')
  })
})

test('queued background runs on one board show "next" in UI, run in order, and both land without overlap (A6-645)', async ({ page }) => {
  const board = await createBoard('Propulsion Queue')
  await openBoard(page, board.href)

  let releaseFirstSearch
  searchGates.set('solar sails', new Promise((resolve) => { releaseFirstSearch = resolve }))

  let turnCalls = 0
  llmHandler = async () => {
    turnCalls += 1
    if (turnCalls === 1) {
      return {
        content: '',
        toolCalls: [{
          id: 'r1',
          name: 'enqueue_research_report_job',
          arguments: { topic: 'solar sails', title: 'Solar Sails', outputStyle: 'executive_summary' },
        }],
      }
    }
    if (turnCalls === 2) return { content: 'Started Solar Sails in the background.', toolCalls: [] }
    if (turnCalls === 3) {
      return {
        content: '',
        toolCalls: [{
          id: 'r2',
          name: 'enqueue_research_report_job',
          arguments: { topic: 'ion thrusters', title: 'Ion Thrusters', outputStyle: 'executive_summary' },
        }],
      }
    }
    return { content: 'Queued Ion Thrusters up next.', toolCalls: [] }
  }

  // Enqueue first research job via Em chat.
  await page.getByTestId('em-input').fill('Deep research report on solar sails')
  await page.getByTestId('em-input').press('Enter')
  await expect(page.getByTestId('em-message-assistant').last()).toContainText('Started Solar Sails in the background.')
  await expect.poll(() => openRouterCalls.some((c) => c.kind === 'search' && c.topic === 'solar sails')).toBe(true)

  // Enqueue second research job on the same board while the first is still reading sources.
  await page.getByTestId('em-input').fill('Deep research report on ion thrusters')
  await page.getByTestId('em-input').press('Enter')
  await expect(page.getByTestId('em-message-assistant').last()).toContainText('Queued Ion Thrusters up next.')

  // API and UI both show first running and second queued as next.
  await expect.poll(async () => {
    const { body } = await getJson(`/api/muse/jobs?surfaceId=${encodeURIComponent(board.surfaceId)}`)
    const first = body.running.find((j) => j.title === 'Solar Sails')
    const second = body.running.find((j) => j.title === 'Ion Thrusters')
    return Boolean(first?.label === 'Reading sources' && /next/i.test(second?.label || ''))
  }).toBe(true)

  // Second job must NOT have started searching yet.
  expect(openRouterCalls.some((c) => c.topic === 'ion thrusters')).toBe(false)

  // Collapsed task bar shows "1 next"; expanding shows running step + queued "Up next" step.
  await expect(page.getByTestId('em-task-meta')).toContainText(/1 next/i)
  await page.getByTestId('em-task-toggle').click()
  const steps = page.locator('[data-testid="em-task-steps"] > li')
  await expect(steps).toHaveCount(2)
  await expect(steps.nth(0)).toHaveAttribute('data-job', 'running')
  await expect(steps.nth(1)).toHaveAttribute('data-job', 'queued')
  await expect(steps.nth(1)).toContainText(/Up next/i)

  // Release the first search: first finishes and writes before second starts; both land cleanly.
  releaseFirstSearch()
  await expect.poll(async () => {
    const docs = (await getShapes(page)).filter((s) => s.type === 'document')
    return docs.length
  }, { timeout: 25_000 }).toBe(2)

  const firstWrite = openRouterCalls.findIndex((c) => c.kind === 'writer' && c.topic === 'solar sails')
  const secondStart = openRouterCalls.findIndex((c) => c.topic === 'ion thrusters')
  expect(firstWrite).toBeGreaterThanOrEqual(0)
  expect(secondStart).toBeGreaterThan(firstWrite)

  const docs = (await getShapes(page)).filter((s) => s.type === 'document')
  expect(overlaps(docs[0], docs[1])).toBe(false)
})

test('crowded board lands report in nearest clear space and live re-check avoids late-added work (A6-647)', async ({ page }) => {
  const board = await createBoard('Crowded Delivery')
  await openBoard(page, board.href)

  // Fill the visible viewport with a crowded grid of user sticky notes.
  const crowdedNotes = []
  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 5; col += 1) {
      crowdedNotes.push({
        id: `crowd-${row}-${col}`,
        type: 'note',
        x: 40 + col * 240,
        y: 40 + row * 220,
        w: 200,
        h: 180,
        props: { content: `Note ${row}-${col}`, color: 'yellow', variant: 'sticky' },
      })
    }
  }
  await page.evaluate((notes) => {
    const store = window.__canvasStore()
    for (const note of notes) store.addShape(note)
  }, crowdedNotes)
  await expect.poll(async () => (await getShapes(page)).length).toBe(crowdedNotes.length)

  // Hold an active Em turn so the finished research report waits in `ready` before placing.
  let releaseTurn
  const turnGate = new Promise((resolve) => { releaseTurn = resolve })
  let markTurnStarted
  const turnStarted = new Promise((resolve) => { markTurnStarted = resolve })
  llmHandler = async () => {
    markTurnStarted()
    await turnGate
    return { content: 'Hi there! Ready when you are.', toolCalls: [] }
  }

  await page.getByTestId('em-input').fill('Hello there')
  await page.getByTestId('em-input').press('Enter')
  await turnStarted

  // Enqueue a real research job snapshotting the crowded viewport.
  const viewport = { x: 0, y: 0, w: 1280, h: 800 }
  const kv = createVaultKv(vault, ctx)
  const job = await createEmJob(kv, {
    userId: 'local',
    surfaceId: board.surfaceId,
    topic: 'kelp forests',
    title: 'Kelp Forests',
    outputStyle: 'executive_summary',
    placementContext: {
      viewport,
      viewportCenter: { x: 640, y: 400 },
      occupied: crowdedNotes.map(({ x, y, w, h }) => ({ x, y, w, h })),
    },
  })
  a6.jobRunner.poke()

  // Wait until the report is ready on the server (held from landing while Em's turn is active).
  let plannedRect = null
  await expect.poll(async () => {
    const { body } = await getJson(`/api/muse/jobs?surfaceId=${encodeURIComponent(board.surfaceId)}`)
    const ready = body.ready.find((item) => item.jobId === job.jobId)
    const cfg = ready?.ops?.[0]?.params?.config
    if (!cfg) return false
    plannedRect = { x: cfg.x, y: cfg.y, w: cfg.w, h: cfg.h }
    return true
  }, { timeout: 20_000 }).toBe(true)

  // Server-planned spot already clears every initial crowded note and sits near the viewport.
  for (const note of crowdedNotes) expect(overlaps(plannedRect, note)).toBe(false)
  const plannedCenter = { x: plannedRect.x + plannedRect.w / 2, y: plannedRect.y + plannedRect.h / 2 }
  expect(Math.hypot(plannedCenter.x - 640, plannedCenter.y - 400)).toBeLessThan(2000)

  // Mid-run, the user adds a brand new note right inside the originally planned spot!
  const lateNote = {
    id: 'late-user-note',
    type: 'note',
    x: plannedRect.x + 180,
    y: plannedRect.y + 180,
    w: 220,
    h: 200,
    props: { content: 'Added while report ran', color: 'blue', variant: 'sticky' },
  }
  await page.evaluate((note) => window.__canvasStore().addShape(note), lateNote)
  await expect.poll(async () => (await getShapes(page)).some((s) => s.id === lateNote.id)).toBe(true)

  // Release Em's turn so live delivery runs and places the report.
  releaseTurn()
  await expect(page.getByTestId('em-message-assistant').last()).toContainText('Hi there! Ready when you are.')
  await expect.poll(async () => (await getShapes(page)).some((s) => s.type === 'document')).toBe(true)

  const shapesAfter = await getShapes(page)
  const report = shapesAfter.find((s) => s.type === 'document')
  const lateAfter = shapesAfter.find((s) => s.id === lateNote.id)

  // Neither the late note nor any original crowded note moved.
  expect({ x: lateAfter.x, y: lateAfter.y }).toEqual({ x: lateNote.x, y: lateNote.y })
  for (const note of crowdedNotes) {
    const after = shapesAfter.find((s) => s.id === note.id)
    expect({ x: after.x, y: after.y }).toEqual({ x: note.x, y: note.y })
    expect(overlaps(report, after)).toBe(false)
  }
  // And the report shifted cleanly off the late-added note while staying near the view.
  expect(overlaps(report, lateAfter)).toBe(false)
  const landedCenter = { x: report.x + report.w / 2, y: report.y + report.h / 2 }
  expect(Math.hypot(landedCenter.x - 640, landedCenter.y - 400)).toBeLessThan(2600)
})

test('UI Discard and bare chat "cancel" both prevent a waiting background run from landing (A6-640)', async ({ page }) => {
  // Part A: UI Discard button on a waiting result while Em is busy.
  const discardBoard = await createBoard('Discard Proof')
  await openBoard(page, discardBoard.href)

  let releaseTurn
  const turnGate = new Promise((resolve) => { releaseTurn = resolve })
  let markTurnStarted
  const turnStarted = new Promise((resolve) => { markTurnStarted = resolve })
  llmHandler = async () => {
    markTurnStarted()
    await turnGate
    return { content: 'Turn finished.', toolCalls: [] }
  }

  await page.getByTestId('em-input').fill('Hold the board a moment')
  await page.getByTestId('em-input').press('Enter')
  await turnStarted

  const placedA = await postJson('/api/muse/jobs/place', {
    surfaceId: discardBoard.surfaceId,
    title: 'Draft Market Brief',
    operations: [{
      actionType: 'create',
      params: {
        type: 'document',
        config: { id: 'discard-doc-1', x: 200, y: 160, w: 640, h: 480, title: 'Draft Market Brief', content: '<p>Discard me</p>' },
      },
    }],
  })
  expect(placedA.status).toBe(200)

  await expect(page.getByTestId('em-job-arrival')).toHaveAttribute('data-state', 'ready')
  await page.getByTestId('em-job-discard').click()
  await expect(page.getByTestId('em-job-arrival')).toHaveCount(0)

  releaseTurn()
  await expect(page.getByTestId('em-message-assistant').last()).toContainText('Turn finished.')
  await expect.poll(async () => (await getJson(`/api/muse/jobs?surfaceId=${encodeURIComponent(discardBoard.surfaceId)}`)).body.ready.length).toBe(0)
  expect(await getShapes(page)).toEqual([])

  // Part B: Bare chat "cancel" discards a waiting result on another board (Editions OFF).
  const cancelBoard = await createBoard('Cancel Proof')
  let llmCalls = 0
  llmHandler = async () => {
    llmCalls += 1
    return { content: 'Should not run', toolCalls: [] }
  }

  const placedB = await postJson('/api/muse/jobs/place', {
    surfaceId: cancelBoard.surfaceId,
    title: 'Overnight Digest',
    operations: [{
      actionType: 'create',
      params: {
        type: 'document',
        config: { id: 'cancel-doc-1', x: 200, y: 160, w: 640, h: 480, title: 'Overnight Digest', content: '<p>Cancel me</p>' },
      },
    }],
  })
  expect(placedB.status).toBe(200)
  await expect(page.getByTestId('em-job-arrival')).toBeVisible()

  await page.getByTestId('em-input').fill('cancel')
  await page.getByTestId('em-input').press('Enter')

  await expect(page.getByTestId('em-message-assistant').last()).toContainText('Cancelled “Overnight Digest” — nothing will be added to the board.')
  await expect(page.getByTestId('em-job-arrival')).toHaveCount(0)
  expect(llmCalls).toBe(0)

  await openBoard(page, cancelBoard.href)
  await expect.poll(async () => (await getJson(`/api/muse/jobs?surfaceId=${encodeURIComponent(cancelBoard.surfaceId)}`)).body.ready.length).toBe(0)
  expect(await getShapes(page)).toEqual([])
})
