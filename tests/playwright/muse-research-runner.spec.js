import { mkdirSync } from 'node:fs'
import { expect, test } from '@playwright/test'

/**
 * Background research as the window sees it: the checklist step runs, the
 * composer stays free, a ready result shows a sidebar badge and one quiet
 * line on another board, and Open places the report on its board.
 *
 * The runtime event stream and the job routes are scripted in the page; the
 * runner itself is covered by test/job-runner.test.js.
 */

const PROOF = process.env.A6_PROOF_DIR || ''
if (PROOF) mkdirSync(PROOF, { recursive: true })
const shot = (page, name) => (PROOF ? page.screenshot({ path: `${PROOF}/${name}.png` }) : null)

const JOB = 'mj_demo'
// The test vault outlives a run; a fresh id keeps each run's report new.
const DOC_ID = `research-doc-${Date.now()}`
const REPORT_OP = {
  opId: 'op-report',
  actionType: 'create',
  params: {
    type: 'document',
    config: {
      id: DOC_ID,
      x: 200,
      y: -160,
      w: 794,
      h: 1123,
      title: 'Solar Sails',
      content: '<h1>Solar Sails</h1><p>Light pressure is small but constant, so a sail keeps accelerating for months.</p>',
      background: '#FBF8F4',
      meta: { a6Kind: 'research-report', jobId: JOB },
    },
  },
}

const runningTask = {
  taskId: 'mt_research',
  goal: 'Research solar sail propulsion',
  title: 'Research: Solar Sails',
  status: 'running',
  steps: [{ description: 'Find sources and write “Solar Sails”', status: 'waiting', note: 'Researching in the background.', jobId: JOB }],
}
const doneTask = {
  ...runningTask,
  status: 'done',
  steps: [{ ...runningTask.steps[0], status: 'done', note: 'Report ready.' }],
}

async function script(page) {
  const state = {
    task: null,
    ready: false,
    placed: false,
    acks: [],
    marks: [],
    turns: 0,
  }
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
    localStorage.setItem('a6:nav-sheet', 'true')
    // The runtime event stream, driven from the test.
    const sources = []
    class FakeEventSource {
      constructor(url) { this.url = url; this.onmessage = null; sources.push(this) }
      close() { sources.splice(sources.indexOf(this), 1) }
    }
    window.EventSource = FakeEventSource
    window.__emitEmEvent = (event) => {
      for (const source of [...sources]) source.onmessage?.({ data: JSON.stringify(event) })
    }
    // Em's turns, scripted per test.
    const realFetch = window.fetch.bind(window)
    const encoder = new TextEncoder()
    window.__emTurns = []
    window.fetch = (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url
      if (!url.includes('/api/muse/v2')) return realFetch(input, init)
      let controller
      const stream = new ReadableStream({ start(c) { controller = c } })
      window.__emTurns.push({
        body: JSON.parse(init.body || '{}'),
        push(event) { controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)) },
        end() { controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close() },
      })
      return Promise.resolve(new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    }
  })
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await page.route((url) => url.pathname === '/api/muse/task', (route) => {
    const surfaceId = new URL(route.request().url()).searchParams.get('surfaceId')
    return route.fulfill({ json: { task: surfaceId === 'home' ? state.task : null } })
  })
  await page.route((url) => url.pathname === '/api/canvas/list', (route) => route.fulfill({
    json: {
      boards: [
        { id: 'home', kind: 'home', canvasId: 'home', href: '/home', title: 'Home' },
        { id: 'q4', kind: 'project', canvasId: 'project-q4', href: '/project/q4', title: 'Q4 plan' },
      ],
    },
  }))
  await page.route((url) => url.pathname === '/api/muse/jobs', (route) => {
    const surfaceId = new URL(route.request().url()).searchParams.get('surfaceId')
    const mine = surfaceId === 'home'
    return route.fulfill({
      json: {
        surfaceId,
        running: mine && !state.ready ? [{ jobId: JOB, surfaceId: 'home', title: 'Solar Sails', topic: 'solar sails', status: 'running', phase: 'research', percent: 45, label: 'Reading sources' }] : [],
        ready: mine && state.ready && !state.placed
          ? [{ jobId: JOB, surfaceId: 'home', title: 'Solar Sails', topic: 'solar sails', status: 'done', percent: 100, ops: [REPORT_OP] }]
          : [],
      },
    })
  })
  await page.route((url) => url.pathname === '/api/muse/jobs/ready', (route) => route.fulfill({
    json: {
      boards: state.ready && !state.placed ? [{ surfaceId: 'home', title: 'Home', href: '/home', count: 1, jobs: [{ jobId: JOB, title: 'Solar Sails' }] }] : [],
      reminder: null,
    },
  }))
  await page.route('**/api/muse/jobs/ack', async (route) => {
    const body = route.request().postDataJSON()
    state.acks.push(body)
    state.placed = true
    await route.fulfill({ json: { ok: true, remaining: 0 } })
  })
  await page.route('**/api/muse/board-mark', async (route) => {
    state.marks.push(route.request().postDataJSON())
    await route.fulfill({ json: { ok: true } })
  })
  return state
}

const emit = (page, event) => page.evaluate((e) => window.__emitEmEvent(e), event)
const push = (page, index, event) => page.evaluate(([i, e]) => window.__emTurns[i].push(e), [index, event])
const end = (page, index) => page.evaluate((i) => window.__emTurns[i].end(), index)
const turnCount = (page) => page.evaluate(() => window.__emTurns.length)

async function openBoard(page, path) {
  await page.goto(path)
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  if (!(await page.getByTestId('em-panel').isVisible().catch(() => false))) {
    await page.getByTestId('em-toggle').click()
  }
  await expect(page.getByTestId('em-input')).toBeEnabled()
}

test('research runs as a checklist step, arrives with a badge and a line, and lands on its board', async ({ page }) => {
  const state = await script(page)
  await openBoard(page, '/home')

  // Em starts the job: the turn ends at once and the step shows it running.
  await page.getByTestId('em-input').fill('Do a deep research report on solar sail propulsion')
  await page.getByTestId('em-input').press('Enter')
  await expect.poll(() => turnCount(page)).toBe(1)
  state.task = runningTask
  await push(page, 0, { type: 'task', task: runningTask })
  await push(page, 0, { type: 'content', content: 'Started a background report on solar sails. It will land on this board.' })
  await push(page, 0, { type: 'done', toolsUsed: ['enqueue_research_report_job'] })
  await end(page, 0)

  await expect(page.getByTestId('em-task-title')).toHaveText('Research: Solar Sails')
  await emit(page, { type: 'job_progress', jobId: JOB, surfaceId: 'home', status: 'running', phase: 'research', percent: 45, label: 'Reading sources' })
  // Collapsed top bar shows progress inline; expanding reveals the running step.
  await expect(page.getByTestId('em-task-meta')).toContainText('Researching · 45%')
  await page.getByTestId('em-task-toggle').click()
  const step = page.getByTestId('em-task-active-step')
  await expect(step).toContainText('Researching · 45%')
  await expect(step).toHaveAttribute('data-job', 'running')
  await expect(page.getByTestId('em-task-skip')).toHaveCount(0)

  // The composer is free while the job runs: a new message sends right away.
  await page.getByTestId('em-input').fill('Meanwhile, what else is on this board?')
  await page.getByTestId('em-input').press('Enter')
  await expect.poll(() => turnCount(page)).toBe(2)
  await expect(page.getByTestId('em-queue')).toHaveCount(0)
  await push(page, 1, { type: 'content', content: 'Just the research so far.' })
  await end(page, 1)
  await expect(page.getByTestId('em-message-assistant').last()).toContainText('Just the research so far.')
  await shot(page, 'research-running-step')

  // The person moves to another board; the job finishes there-and-then.
  await page.getByTestId('sidebar-boards').getByText('Q4 plan').click()
  await page.waitForURL('**/project/q4')
  await page.waitForSelector('[data-testid="em-panel"][data-surface="project-q4"]', { timeout: 20_000 })
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  state.ready = true
  state.task = doneTask
  await emit(page, { type: 'task', surfaceId: 'home', task: doneTask })
  await emit(page, { type: 'job_ready', jobId: JOB, surfaceId: 'home', title: 'Solar Sails', topic: 'solar sails', boardTitle: 'Home', href: '/home', status: 'done', percent: 100 })

  const badge = page.getByTestId('sidebar-ready-badge')
  await expect(badge).toBeVisible()
  await expect(badge).toHaveAttribute('data-state', 'attention')
  await expect(page.getByTestId('sidebar-home').getByTestId('sidebar-ready-badge')).toBeVisible()
  const line = page.getByTestId('em-job-arrival')
  await expect(line).toHaveText(/Your research on “Solar Sails” is ready on Inbox\./)
  expect(state.acks).toEqual([])
  await shot(page, 'research-ready-badge-and-line')

  // Open: the Inbox board loads, the window places the report, acks, and marks the board.
  await page.getByTestId('em-job-open').click()
  await page.waitForURL('**/home')
  await expect.poll(() => state.acks.length).toBe(1)
  expect(state.acks[0]).toEqual({ jobId: JOB, appliedOpIds: ['op-report'] })
  // The runtime answers an ack that leaves nothing pending with job_applied.
  await emit(page, { type: 'job_applied', jobId: JOB, surfaceId: 'home', title: 'Solar Sails', href: '/home' })
  const shapeIds = await page.evaluate(() => Object.keys(window.__canvasStore().shapes))
  expect(shapeIds).toContain(DOC_ID)
  const merged = state.marks.filter((mark) => mark.merge)
  expect(merged, JSON.stringify(state.marks.map((m) => [m.surfaceId, m.merge, Object.keys(m.index?.shapes || {})]))).toHaveLength(1)
  expect(merged[0]).toMatchObject({ surfaceId: 'home', merge: true })
  expect(Object.keys(merged[0].index.shapes)).toEqual([DOC_ID])
  await expect(page.getByTestId('em-job-arrival')).toHaveText(/Your research on “Solar Sails” is on the board\./)
  await expect(page.getByTestId('em-task')).toHaveAttribute('data-state', 'done')
  await expect(page.getByTestId('sidebar-ready-badge')).toHaveCount(0)
  // Open framed the report inside the canvas the person can see: clear of the sidebar and the Em panel.
  await expect.poll(() => page.evaluate((id) => {
    const store = window.__canvasStore()
    const shape = store.shapes[id]
    const { x: cx, y: cy, z } = store.camera
    const root = document.querySelector('.nce-root').getBoundingClientRect()
    const left = root.left + (shape.x + cx) * z
    const right = root.left + (shape.x + shape.w + cx) * z
    const top = root.top + (shape.y + cy) * z
    const bottom = root.top + (shape.y + shape.h + cy) * z
    const panel = document.getElementById('em-sidebar').getBoundingClientRect()
    const nav = document.getElementById('navigation-sidebar')?.getBoundingClientRect()
    return left >= (nav ? nav.right : 0) - 1 && right <= panel.left + 1 && top >= -1 && bottom <= window.innerHeight + 1
  }, DOC_ID), { timeout: 5_000 }).toBe(true)
  await page.getByTestId('em-job-show').click()
  await shot(page, 'research-after-apply')
})

test('the next launch reminds once about a result nobody placed', async ({ page }) => {
  await script(page)
  let served = 0
  await page.route((url) => url.pathname === '/api/muse/jobs/ready', (route) => {
    const launch = new URL(route.request().url()).searchParams.get('launch') === '1'
    const reminder = launch && served === 0 ? { count: 1, text: '1 result waiting on Q4 plan', href: '/project/q4', surfaceId: 'project-q4' } : null
    if (launch) served += 1
    return route.fulfill({ json: { boards: [{ surfaceId: 'project-q4', title: 'Q4 plan', href: '/project/q4', count: 1 }], reminder } })
  })
  await openBoard(page, '/home')
  const toast = page.getByTestId('a6-toast')
  await expect(toast).toContainText('1 result waiting on Q4 plan')
  await toast.getByRole('button', { name: 'Open' }).click()
  await page.waitForURL('**/project/q4')
  expect(served).toBe(1)
})
