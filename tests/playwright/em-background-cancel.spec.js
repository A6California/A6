/**
 * Bare chat "cancel" truly stops and discards waiting background or scheduled
 * work even when Editions are turned off (A6-640, em-background-runs).
 *
 * Runs the real A6 local runtime against an isolated temp vault with
 * A6_EDITIONS=0 and a scripted LLM (zero external calls).
 */
import { test, expect } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { initVault } from '../../src/commands/init.js'
import { saveModelKeys } from '../../src/runtime/keys.js'
import { startServer } from './helpers/ownServer.js'

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const PORT = Number(process.env.A6_PORT || 7390) + 41
const baseUrl = `http://127.0.0.1:${PORT}`

let root
let vault
let ctx
let a6 = null
let llmCalls = 0
let llmGate = null
let llmStarted = null

async function postJson(path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() }
}

async function getJson(path) {
  const res = await fetch(`${baseUrl}${path}`)
  return { status: res.status, body: await res.json() }
}

async function openBoard(page, path) {
  await page.goto(`${baseUrl}${path}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
  if (!(await page.getByTestId('em-panel').isVisible().catch(() => false))) {
    await page.getByTestId('em-toggle').click()
  }
  await expect(page.getByTestId('em-input')).toBeEnabled()
}

const shapeCountOn = (page) => page.evaluate(() => Object.keys(window.__canvasStore().shapes || {}).length)

test.beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'a6-bg-cancel-'))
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

  a6 = await startServer(vault, {
    ...ctx,
    port: PORT,
    host: '127.0.0.1',
    staticRoot: join(REPO, 'dist'),
    jevFetch: async () => { throw new Error('offline') },
    llm: async () => {
      llmCalls += 1
      llmStarted?.()
      if (llmGate) await llmGate
      return { content: 'Hi there! Ready when you are.', toolCalls: [] }
    },
    jobRunnerOptions: { idleMs: 500, dreamer: null, cloudBackup: null, diagnostics: null, bugReports: null },
  })
})

test.afterAll(async () => {
  await a6?.close()
  a6 = null
  if (root) await rm(root, { recursive: true, force: true })
})

test.beforeEach(async ({ page }) => {
  llmCalls = 0
  llmGate = null
  llmStarted = null
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
    localStorage.setItem('a6:nav-sheet', 'true')
  })
})

test('bare "cancel" discards a waiting scheduled notification when Editions are off and nothing lands on its board', async ({ page }) => {
  // Create a project board so it appears in the left sidebar with a ready badge.
  const created = await postJson('/api/canvas/create', { title: 'arXiv Papers' })
  expect(created.status).toBe(200)
  const targetSurfaceId = created.body.canvasId
  const targetHref = created.body.href

  await openBoard(page, '/home')

  // A scheduled arXiv result is waiting for the other board while the user is on Home.
  const placed = await postJson('/api/muse/jobs/place', {
    surfaceId: targetSurfaceId,
    title: 'Relevant arXiv papers',
    operations: [{
      actionType: 'create',
      params: {
        type: 'document',
        config: {
          id: 'arxiv-doc-1',
          x: 160,
          y: 120,
          w: 640,
          h: 480,
          title: 'Relevant arXiv papers',
          content: '<h1>Relevant arXiv papers</h1><p>Should never land after cancel.</p>',
        },
      },
    }],
  })
  expect(placed.status).toBe(200)

  // Both the sidebar yellow attention dot and the Em arrival line show the waiting result.
  await expect(page.getByTestId('sidebar-ready-badge')).toBeVisible()
  await expect(page.getByTestId('sidebar-ready-badge')).toHaveAttribute('data-state', 'attention')
  await expect(page.getByTestId('em-job-arrival')).toBeVisible()

  // User types bare "cancel" in the Em prompt.
  await page.getByTestId('em-input').fill('cancel')
  await page.getByTestId('em-input').press('Enter')

  // Em confirms plainly, and both the sidebar badge and arrival line clear.
  await expect(page.getByTestId('em-message-assistant').last()).toContainText('Cancelled “Relevant arXiv papers” — nothing will be added to the board.')
  await expect(page.getByTestId('sidebar-ready-badge')).toHaveCount(0)
  await expect(page.getByTestId('em-job-arrival')).toHaveCount(0)
  expect(llmCalls).toBe(0)

  // Visiting the target board must NOT place the cancelled paper.
  await openBoard(page, targetHref)
  await expect.poll(async () => (await getJson('/api/muse/jobs/ready')).body.boards.length).toBe(0)
  await expect.poll(() => shapeCountOn(page)).toBe(0)
  expect((await getJson(`/api/muse/jobs?surfaceId=${encodeURIComponent(targetSurfaceId)}`)).body.ready).toEqual([])
})

test('bare "cancel" typed while Em is busy discards a waiting result on the open board before it can land', async ({ page }) => {
  await openBoard(page, '/home')
  expect(await shapeCountOn(page)).toBe(0)

  let releaseTurn
  llmGate = new Promise((resolve) => { releaseTurn = resolve })
  const turnEntered = new Promise((resolve) => { llmStarted = resolve })

  // Start an active Em turn so any result arriving for /home has to wait.
  await page.getByTestId('em-input').fill('Hello there')
  await page.getByTestId('em-input').press('Enter')
  await turnEntered

  // A scheduled result arrives for /home while Em is busy and waits in the dock.
  const placed = await postJson('/api/muse/jobs/place', {
    surfaceId: 'home',
    title: 'Scheduled arXiv Digest',
    operations: [{
      actionType: 'create',
      params: {
        type: 'document',
        config: {
          id: 'arxiv-busy-doc',
          x: 180,
          y: 140,
          w: 620,
          h: 460,
          title: 'Scheduled arXiv Digest',
          content: '<h1>Scheduled arXiv Digest</h1><p>Must not land after cancel.</p>',
        },
      },
    }],
  })
  expect(placed.status).toBe(200)
  await expect(page.getByTestId('em-job-arrival')).toHaveAttribute('data-state', 'ready')
  expect(await shapeCountOn(page)).toBe(0)

  // User types bare "cancel" while Em is busy.
  await page.getByTestId('em-input').fill('cancel')
  await page.getByTestId('em-input').press('Enter')

  // The waiting arrival clears immediately before the busy turn ends.
  await expect(page.getByTestId('em-job-arrival')).toHaveCount(0)

  // Let the active turn finish: useEmJobDelivery runs deliver(), which must place nothing.
  releaseTurn()
  await expect(page.getByTestId('em-message-assistant').last()).toContainText('Hi there! Ready when you are.')
  await expect.poll(async () => (await getJson('/api/muse/jobs?surfaceId=home')).body.ready.length).toBe(0)
  expect(await shapeCountOn(page)).toBe(0)
})
