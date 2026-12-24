/**
 * A routine runs once on its day, not twice, and marks what it adds.
 *
 * A routine (a recipe on a schedule, such as the morning briefing) runs while
 * A6 is open. On a day it is set for, once its time has passed, it runs, and
 * its result lands on that day's daily board, marked as coming from it. The
 * same day it does not run again: not on the next minute's check, not after a
 * reload, not after A6 is closed and opened again. On its next day it runs
 * again, onto that day's board.
 *
 * This spec runs the real runtime in this process, so that it can hold the
 * clock still and move it by a day. The only stand-in is the model: calls to
 * OpenRouter get a fixed answer, so no live model runs and nothing is paid
 * for. Everything else (the scheduler, the job runner, the board, the folder)
 * is the code A6 runs.
 */
import { test, expect } from '@playwright/test'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { initVault } from '../../src/commands/init.js'
import { saveModelKeys } from '../../src/runtime/keys.js'
import { startServer } from './helpers/ownServer.js'
import { createVaultKv } from '../../src/runtime/vault-kv.js'
import { upsertRecipeEnrollment } from '../../server/agent-v2/recipes/recipeStore.js'

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const PORT = Number(process.env.A6_PORT || 7390) + 23
const ROUTINE = 'morning-briefing'
const FROM_THE_ROUTINE = `recipe:${ROUTINE}`

// Every weekday at 07:00 UTC. Monday 28 and Tuesday 29 September 2026.
const MONDAY_9AM = new Date('2026-09-28T09:00:00Z')
const MONDAY_3PM = new Date('2026-09-28T15:00:00Z')
const TUESDAY_9AM = new Date('2026-09-29T09:00:00Z')
const MONDAY_BOARD = '/canvas/2026-09-28'
const TUESDAY_BOARD = '/canvas/2026-09-29'

// ── The clock A6 reads, held still until the spec moves it ─────────────────
let now = MONDAY_9AM
const clock = () => now

// ── The model's stand-in: a fixed answer from "OpenRouter", counted ────────
const realFetch = globalThis.fetch
let modelCalls = 0
function answerForTheModel(url, init = {}) {
  modelCalls += 1
  const body = JSON.parse(init.body || '{}')
  const text = body.plugins
    ? 'Design news: a new type foundry opened in Oslo. A museum reopened its design wing.'
    : JSON.stringify({ oneLiner: 'Type and museums', keyPoints: ['A type foundry opened in Oslo', 'A design wing reopened'] })
  return new Response(JSON.stringify({
    output: [{ type: 'message', content: [{ type: 'output_text', text, annotations: [] }] }],
  }), { status: 200 })
}

// ── A6, open on its own folder ──────────────────────────────────────────────
let root
let vault
let ctx
let a6 = null
const baseUrl = `http://127.0.0.1:${PORT}`

async function openA6() {
  a6 = await startServer(vault, {
    ...ctx,
    port: PORT,
    host: '127.0.0.1',
    staticRoot: join(REPO, 'dist'),
    jevFetch: async () => { throw new Error('offline') },
    // The scheduler checks every 200 ms here instead of every minute.
    jobRunnerOptions: { clock, scanMs: 200, idleMs: 50 },
  })
}

async function closeA6() {
  await a6?.close()
  a6 = null
}

test.beforeAll(async () => {
  globalThis.fetch = (url, init) => (String(url).startsWith('https://openrouter.ai/')
    ? Promise.resolve(answerForTheModel(url, init))
    : realFetch(url, init))
  root = await mkdtemp(join(tmpdir(), 'a6-routine-'))
  vault = join(root, 'vault')
  const env = { ...process.env, A6_APPDATA: join(root, 'appdata'), HOME: root, A6_DREAMING: '0', A6_FEEDBACK_CHECKIN: '0', A6_CLOUD_BACKUP: '0', A6_DIAGNOSTICS: '0' }
  for (const key of ['OPENROUTER_API_KEY', 'A6_OPENROUTER_API_KEY', 'A6_BASE_URL', 'A6_LANGSMITH_API_KEY', 'A6_BETA_TESTER', 'A6_PORT', 'A6_VAULT']) delete env[key]
  ctx = { env, platform: process.platform }
  await initVault(vault, ctx)
  // A key that is not real: the stand-in above answers before it is used.
  await saveModelKeys(vault, { openrouter: 'sk-test-not-real' }, ctx)
  // The person set up a weekday morning briefing at 07:00.
  await upsertRecipeEnrollment(createVaultKv(vault, ctx), 'local', {
    recipeId: ROUTINE,
    schedule: '0 7 * * 1-5',
    timezone: 'UTC',
    params: { topic: 'design news' },
  })
})

test.afterAll(async () => {
  await closeA6()
  globalThis.fetch = realFetch
  if (root) await rm(root, { recursive: true, force: true })
})

// ── Reading the board ───────────────────────────────────────────────────────
const ready = (page) => page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })

/** The items on the open board: what they are, what they say, where they came from. */
const itemsOn = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes).map((shape) => ({
  type: shape.type,
  label: shape.props?.label || '',
  text: String(shape.props?.content || shape.props?.html || ''),
  source: shape.meta?.source || shape.props?.meta?.source || '',
})))

const fromTheRoutine = (items) => items.filter((item) => item.source === FROM_THE_ROUTINE)
const briefings = (items) => fromTheRoutine(items).filter((item) => item.type === 'frame')

/** Open a board in a browser that remembers nothing, and read what is on it. */
async function boardInAFreshBrowser(browser, path) {
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    await page.goto(`${baseUrl}${path}`)
    await ready(page)
    return await itemsOn(page)
  } finally {
    await context.close()
  }
}

/** Every board file in the folder that mentions the routine, by name. */
async function boardFilesFromTheRoutine(dir = vault) {
  const found = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue
      found.push(...await boardFilesFromTheRoutine(path))
    } else if (/\.(json|a6|md)$/.test(entry.name)) {
      const text = await readFile(path, 'utf8').catch(() => '')
      if (text.includes(FROM_THE_ROUTINE) && text.includes('A type foundry opened in Oslo')) found.push(path)
    }
  }
  return found
}

const scansSoFar = () => a6.jobRunner.stats.scans
const runsStarted = () => a6.jobRunner.stats.scheduled.length

test('A routine runs once on its day, not twice, and what it adds is marked as coming from it', async ({ page, browser }) => {
  test.setTimeout(180_000)

  // Monday, 09:00. The routine's 07:00 has passed and it has not run today.
  now = MONDAY_9AM
  await openA6()
  expect(runsStarted(), 'one run starts when A6 opens').toBe(1)

  // It runs, and its result is on Monday's board, marked as coming from the routine.
  await page.goto(`${baseUrl}${MONDAY_BOARD}`)
  await ready(page)
  await expect.poll(async () => briefings(await itemsOn(page)).length, { timeout: 30_000 }).toBe(1)
  const monday = await itemsOn(page)
  const [frame] = briefings(monday)
  expect(frame.label).toContain('Design Founder Briefing')
  const fromIt = fromTheRoutine(monday)
  expect(fromIt.some((item) => item.text.includes('A type foundry opened in Oslo')), 'the briefing says what the routine found').toBe(true)
  expect(fromIt.length, 'everything the run added is marked as coming from the routine').toBe(monday.length)

  // It is in the folder, and a browser that remembers nothing sees it.
  await expect.poll(() => boardFilesFromTheRoutine(), { timeout: 20_000 }).toHaveLength(1)
  expect(briefings(await boardInAFreshBrowser(browser, MONDAY_BOARD))).toHaveLength(1)
  const callsAfterMonday = modelCalls

  // The same day again: the scheduler keeps checking, and later that afternoon...
  now = MONDAY_3PM
  const scans = scansSoFar()
  await expect.poll(scansSoFar, { timeout: 10_000 }).toBeGreaterThanOrEqual(scans + 5)
  // ...the board is reloaded...
  await page.reload()
  await ready(page)
  // ...and A6 is closed and opened again.
  await closeA6()
  await openA6()
  await expect.poll(scansSoFar, { timeout: 10_000 }).toBeGreaterThanOrEqual(3)

  // It did not run a second time.
  expect(runsStarted(), 'no run starts on reopening the same day').toBe(0)
  expect(modelCalls, 'nothing more was asked of the model').toBe(callsAfterMonday)
  expect(briefings(await boardInAFreshBrowser(browser, MONDAY_BOARD))).toHaveLength(1)
  expect(await boardFilesFromTheRoutine()).toHaveLength(1)

  // Tuesday, 09:00: its next scheduled day. It runs again, onto Tuesday's board.
  now = TUESDAY_9AM
  await expect.poll(runsStarted, { timeout: 10_000 }).toBe(1)
  await page.goto(`${baseUrl}${TUESDAY_BOARD}`)
  await ready(page)
  await expect.poll(async () => briefings(await itemsOn(page)).length, { timeout: 30_000 }).toBe(1)
  const tuesday = await itemsOn(page)
  expect(fromTheRoutine(tuesday).length, 'everything the run added is marked as coming from the routine').toBe(tuesday.length)
  await expect.poll(() => boardFilesFromTheRoutine(), { timeout: 20_000 }).toHaveLength(2)

  // Monday's board still holds one briefing.
  expect(briefings(await boardInAFreshBrowser(browser, MONDAY_BOARD))).toHaveLength(1)
})
