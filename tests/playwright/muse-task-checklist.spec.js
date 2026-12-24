import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'
import { resolveApproval, withBulkApproval } from '../../src/runtime/bulk-approval.js'

/**
 * Em's active task, pinned above the composer: checklist, Skip, Stop,
 * queued sends, and the "Apply these N changes?" card. The Em stream is
 * scripted in the page so each event lands while the turn is still open.
 */

const GOAL = 'Organize the board into Now, Next, Later with a heading on each'
const TITLE = 'Now, Next, Later columns'
const STEPS = [
  'Read the ten notes',
  'Group them into Now, Next, Later columns',
  'Add a heading to each column',
  'Check spacing and alignment',
]

function taskWith(statuses, extra = {}) {
  return {
    taskId: 'mt_demo',
    goal: GOAL,
    title: TITLE,
    status: 'running',
    steps: STEPS.map((description, i) => ({ description, status: statuses[i], note: null })),
    ...extra,
  }
}

async function scriptEm(page, { initialTask = null } = {}) {
  const state = { task: initialTask, skips: [], stops: 0, approvals: [] }
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
    const realFetch = window.fetch.bind(window)
    const encoder = new TextEncoder()
    window.__emTurns = []
    window.fetch = (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url
      if (!url.includes('/api/muse/v2')) return realFetch(input, init)
      let controller
      const stream = new ReadableStream({ start(c) { controller = c } })
      const turn = {
        body: JSON.parse(init.body || '{}'),
        aborted: false,
        push(event) { controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)) },
        end() { controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close() },
      }
      init.signal?.addEventListener('abort', () => {
        turn.aborted = true
        try { controller.error(new DOMException('Aborted', 'AbortError')) } catch { /* closed */ }
      })
      window.__emTurns.push(turn)
      return Promise.resolve(new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    }
  })
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await page.route((url) => url.pathname === '/api/muse/task', (route) => route.fulfill({ json: { task: state.task } }))
  await page.route('**/api/muse/task/skip', async (route) => {
    const { stepIndex } = route.request().postDataJSON()
    state.skips.push(stepIndex)
    const steps = state.task.steps.map((s, i) => (i === stepIndex ? { ...s, status: 'skipped', note: 'Skipped by the user.' } : s))
    const next = steps.findIndex((s) => s.status === 'pending')
    if (!steps.some((s) => s.status === 'in_progress') && next >= 0) steps[next] = { ...steps[next], status: 'in_progress' }
    state.task = { ...state.task, steps }
    await route.fulfill({ json: { task: state.task } })
  })
  await page.route('**/api/muse/stop', async (route) => {
    state.stops += 1
    const steps = state.task.steps.map((s) => (s.status === 'in_progress' ? { ...s, status: 'blocked', note: 'Stopped by the user.' } : s))
    state.task = { ...state.task, steps }
    await route.fulfill({ json: { stopped: true, task: state.task } })
  })
  await page.route('**/api/muse/approve', async (route) => {
    state.approvals.push(route.request().postDataJSON())
    await route.fulfill({ json: { ok: true } })
  })
  return state
}

async function seedBoard(page) {
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.evaluate(() => {
    const store = window.__canvasStore()
    const ideas = ['Ship onboarding', 'Fix sync bug', 'Plan Q4', 'Write docs', 'Pricing page', 'Hire designer',
      'Mobile app', 'Dark mode', 'Team offsite', 'Refactor canvas']
    ideas.forEach((content, i) => store.addShape({
      id: `idea-${i + 1}`, type: 'note', x: 80 + (i % 5) * 230, y: 120 + Math.floor(i / 5) * 230, w: 200, h: 200,
      props: { variant: 'sticky', color: 'yellow', content, fontSize: 20 },
    }))
  })
}

const push = (page, index, event) => page.evaluate(([i, e]) => window.__emTurns[i].push(e), [index, event])
const end = (page, index) => page.evaluate((i) => window.__emTurns[i].end(), index)
const turnCount = (page) => page.evaluate(() => window.__emTurns.length)

async function openEm(page) {
  await page.goto('/home')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  await seedBoard(page)
  await page.getByTestId('em-toggle').click()
  await expect(page.getByTestId('em-input')).toBeEnabled()
}

test('plan events become a checklist with a short headline; Skip moves on', async ({ page }) => {
  const state = await scriptEm(page)
  await openEm(page)
  const input = page.getByTestId('em-input')
  await input.fill('Organize this board into three columns: Now, Next, Later, then add a heading to each')
  await input.press('Enter')
  await expect.poll(() => turnCount(page)).toBe(1)

  await push(page, 0, { type: 'plan_created', taskId: 'mt_demo', goal: GOAL, title: TITLE, steps: taskWith(['in_progress', 'pending', 'pending', 'pending']).steps })
  const checklist = page.getByTestId('em-task')
  await expect(checklist).toBeVisible()
  // The bar sits collapsed at the top under the Em header with its own border and quick Stop.
  await expect(checklist).toHaveClass(/\bem-task\b/)
  await expect(checklist).toHaveAttribute('data-expanded', 'false')
  await expect(checklist).toHaveCSS('border-top-style', 'solid')
  await expect(page.getByTestId('em-task-title')).toHaveText(TITLE)
  await expect(page.getByTestId('em-task-stop')).toBeVisible()
  // Expanding reveals the checklist steps.
  await page.getByTestId('em-task-toggle').click()
  await expect(checklist).toHaveAttribute('data-expanded', 'true')
  await expect(page.getByTestId('em-task-active-step')).toContainText(STEPS[0])

  await push(page, 0, { type: 'plan_updated', taskId: 'mt_demo', stepIndex: 0, status: 'done' })
  await push(page, 0, { type: 'plan_updated', taskId: 'mt_demo', stepIndex: 1, status: 'done' })
  await push(page, 0, { type: 'plan_updated', taskId: 'mt_demo', stepIndex: 2, status: 'in_progress' })
  await push(page, 0, { type: 'content', content: 'Grouped the ten notes into Now, Next and Later. Headings next.' })
  state.task = taskWith(['done', 'done', 'in_progress', 'pending'])
  await push(page, 0, { type: 'done', toolsUsed: ['manage_task'] })
  await end(page, 0)

  await expect(page.getByTestId('em-task-active-step')).toContainText(STEPS[2])
  // Done steps stay in place, checked; there is no counter line.
  await expect(page.locator('.em-task__step[data-status="done"]')).toHaveCount(2)
  await expect(page.getByTestId('em-task')).not.toContainText('done')
  await expect(page.getByTestId('em-task-stop')).toHaveCount(0)
  await page.getByTestId('em-panel').screenshot({ path: proofPath('todo-loop-checklist.png') })

  await page.getByTestId('em-task-skip').click()
  await expect(page.getByTestId('em-task-active-step')).toContainText(STEPS[3])
  await expect(page.locator('.em-task__step[data-status="skipped"]')).toContainText('Skipped')
  expect(state.skips).toEqual([2])

  // Survives a reload: the panel reads the saved task back (collapsed by default).
  await page.reload()
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  if (await page.getByTestId('em-panel').count() === 0) await page.getByTestId('em-toggle').click()
  await page.getByTestId('em-task-toggle').click()
  await expect(page.getByTestId('em-task-active-step')).toContainText(STEPS[3])
})

test('composer stays open while Em works; Stop ends the work turn, then a queued follow-up sends', async ({ page }) => {
  const state = await scriptEm(page, { initialTask: taskWith(['done', 'done', 'in_progress', 'pending']) })
  await openEm(page)
  await expect(page.getByTestId('em-task-title')).toHaveText(TITLE)
  await page.getByTestId('em-task-toggle').click()
  await expect(page.getByTestId('em-task-active-step')).toContainText(STEPS[2])

  const input = page.getByTestId('em-input')
  await input.fill('continue')
  await input.press('Enter')
  await expect.poll(() => turnCount(page)).toBe(1)
  await push(page, 0, { type: 'thinking', text: 'Adding headings', state: 'working' })

  await expect(input).toBeEnabled()
  await expect(page.getByTestId('em-stop-button')).toBeVisible()
  await input.fill('Make the headings bold too')
  await input.press('Enter')
  // Concurrent chat-lane turn starts right away without blocking on work turn 0.
  await expect.poll(() => turnCount(page)).toBe(2)
  expect(await page.evaluate(() => window.__emTurns[1].body.lane)).toBe('chat')
  await push(page, 1, { type: 'work_followup', id: 'fu-1', text: 'Make the headings bold too' })
  await push(page, 1, { type: 'content', content: 'Queued that for right after.' })
  await push(page, 1, { type: 'done', toolsUsed: ['manage_running_work'] })
  await end(page, 1)

  await expect(page.getByTestId('em-queued-message')).toContainText('Make the headings bold too')
  await expect(page.getByTestId('em-task-stop')).toBeVisible()
  await page.getByTestId('em-panel').screenshot({ path: proofPath('todo-loop-active-step.png') })

  await page.getByTestId('em-task-stop').click()
  await expect.poll(() => page.evaluate(() => window.__emTurns[0].aborted)).toBe(true)
  expect(state.stops).toBe(1)
  await expect(page.getByTestId('em-board-actions').filter({ hasText: 'Stopped' })).toHaveCount(1)

  // The queued follow-up runs on the work lane once the stopped turn has ended.
  await expect.poll(() => turnCount(page)).toBe(3)
  expect(await page.evaluate(() => window.__emTurns[2].body.userMessage)).toBe('Make the headings bold too')
  expect(await page.evaluate(() => window.__emTurns[2].body.lane)).toBeUndefined()
  await expect(page.getByTestId('em-queued-message')).toHaveCount(0)
  await expect(page.getByTestId('em-task-active-step')).toContainText('Stopped')
  await push(page, 2, { type: 'content', content: 'Noted.' })
  await push(page, 2, { type: 'done', toolsUsed: [] })
  await end(page, 2)
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
})

test('a message sent while Em works starts a concurrent chat turn and work finishes cleanly below', async ({ page }) => {
  await scriptEm(page, { initialTask: taskWith(['done', 'done', 'in_progress', 'pending']) })
  await openEm(page)
  const input = page.getByTestId('em-input')
  await input.fill('continue')
  await input.press('Enter')
  await expect.poll(() => turnCount(page)).toBe(1)
  await push(page, 0, { type: 'thinking', text: 'Adding headings', state: 'working' })

  await input.fill('Quick question: what font do headings use?')
  await input.press('Enter')
  await expect.poll(() => turnCount(page)).toBe(2)
  expect(await page.evaluate(() => window.__emTurns[1].body.lane)).toBe('chat')
  await push(page, 1, { type: 'content', content: 'Headings use Inter Medium.' })
  await push(page, 1, { type: 'done', toolsUsed: [] })
  await end(page, 1)
  await expect(page.getByTestId('em-message-assistant').last()).toContainText('Headings use Inter Medium.')
  await page.getByTestId('em-panel').screenshot({ path: proofPath('em-mid-turn-handed-over.png') })

  // Work turn finishes later and appends cleanly below the chat exchange with its task label.
  await push(page, 0, { type: 'content', content: 'Headings added across all three columns.' })
  await push(page, 0, { type: 'done', toolsUsed: [] })
  await end(page, 0)
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
  await expect(page.getByTestId('em-work-finished')).toHaveText(TITLE)
  await expect(page.getByTestId('em-message-assistant').last()).toContainText('Headings added across all three columns.')
  await page.getByTestId('em-panel').screenshot({ path: proofPath('em-mid-turn-folded.png') })
  expect(await turnCount(page)).toBe(2)
})

test('a queued follow-up runs after Stop, exactly once', async ({ page }) => {
  await scriptEm(page, { initialTask: taskWith(['done', 'done', 'in_progress', 'pending']) })
  await openEm(page)
  const input = page.getByTestId('em-input')
  await input.fill('continue')
  await input.press('Enter')
  await expect.poll(() => turnCount(page)).toBe(1)

  await input.fill('After that, make the headings bold')
  await input.press('Enter')
  await expect.poll(() => turnCount(page)).toBe(2)
  await push(page, 1, { type: 'work_followup', id: 'fu-bold', text: 'Make the headings bold' })
  await push(page, 1, { type: 'content', content: 'Will do right after.' })
  await push(page, 1, { type: 'done', toolsUsed: ['manage_running_work'] })
  await end(page, 1)
  await expect(page.getByTestId('em-queued-message')).toContainText('Make the headings bold')

  await page.getByTestId('em-task-stop').click()
  await expect.poll(() => turnCount(page)).toBe(3)
  expect(await page.evaluate(() => window.__emTurns[2].body.userMessage)).toBe('Make the headings bold')
  await push(page, 2, { type: 'done', toolsUsed: [] })
  await end(page, 2)
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
  expect(await turnCount(page)).toBe(3)
})

test('a bulk step waits for Apply', async ({ page }) => {
  const state = await scriptEm(page, { initialTask: taskWith(['done', 'in_progress', 'pending', 'pending']) })
  await openEm(page)
  const input = page.getByTestId('em-input')
  await input.fill('continue')
  await input.press('Enter')
  await expect.poll(() => turnCount(page)).toBe(1)
  await push(page, 0, { type: 'content', content: 'Sorting the ten notes into Now, Next and Later.' })
  await push(page, 0, {
    type: 'approval_request',
    approvalId: 'approve_demo',
    total: 10,
    counts: { create: 3, move: 10, update: 0, delete: 0 },
    labels: ['Now', 'Next', 'Later', 'Ship onboarding'],
  })
  // Inline in the conversation, under Em's last message: a sentence, Apply, Cancel.
  const card = page.getByTestId('em-message-assistant').last().getByTestId('em-approval')
  await expect(card).toContainText('This moves 10 items and adds 3 new ones, including “Now”, “Next” and “Later”.')
  await expect(card.getByTestId('em-approval-apply')).toHaveText('Apply')
  await page.screenshot({ path: proofPath('todo-loop-approval.png') })

  await page.getByTestId('em-approval-apply').click()
  await expect(card).toHaveCount(0)
  expect(state.approvals).toEqual([{ approvalId: 'approve_demo', approved: true }])
  await push(page, 0, { type: 'done', toolsUsed: [] })
  await end(page, 0)

  await input.fill('now remove the three old ones')
  await input.press('Enter')
  await expect.poll(() => turnCount(page)).toBe(2)
  // Single-shape edits add up within a step: the call that makes it 8 asks.
  await push(page, 1, { type: 'approval_request', approvalId: 'approve_two', total: 8, alreadyApplied: 7, counts: { move: 8 }, labels: ['Plan Q4'] })
  await expect(page.getByTestId('em-approval')).toContainText("I've changed 7 items in this step, and the next edit would make 8.")
  await page.getByTestId('em-approval-cancel').click()
  await expect(page.getByTestId('em-approval')).toHaveCount(0)
  expect(state.approvals.at(-1)).toEqual({ approvalId: 'approve_two', approved: false })
  await push(page, 1, { type: 'done', toolsUsed: [] })
  await end(page, 1)
})

test('the delete card names your items first and does not repeat what Em already added', async ({ page }) => {
  // The real ask-first rule decides the card: earlier in the step Em added "Draft" (landed), then one
  // list deletes three of your notes and adds a "Summary" note.
  const shapes = {
    'idea-1': { id: 'idea-1', type: 'note', props: { content: 'Ship onboarding' } },
    'idea-2': { id: 'idea-2', type: 'note', props: { content: 'Fix sync bug' } },
    'idea-3': { id: 'idea-3', type: 'note', props: { content: 'Plan Q4' } },
  }
  const asks = []
  const turn = withBulkApproval(async () => ({}), {
    rule: 'deletes',
    toolCtx: { getStoreState: () => ({ shapes }) },
    sseWriter: { write: (event) => { if (event.type === 'approval_request') { asks.push(event); resolveApproval(event.approvalId, false) } } },
  })
  const bridge = turn.guardBridge({ applyCanvasBatch: async (batch) => ({ success: true, applied: batch.operations.length }) })
  const note = (id, content) => ({ actionType: 'create', params: { type: 'note', config: { id, content } } })
  await bridge.applyCanvasBatch({ operations: [note('em-draft', 'Draft')] })
  await bridge.applyCanvasBatch({ goal: 'Clear old ideas', operations: [
    { actionType: 'manipulate', params: { operation: 'delete', targets: ['idea-1', 'idea-2', 'idea-3'] } },
    note('em-summary', 'Summary'),
  ] })
  expect(asks).toHaveLength(1)
  expect(asks[0].counts).toMatchObject({ delete: 3, create: 1 })

  const state = await scriptEm(page, { initialTask: taskWith(['done', 'in_progress', 'pending', 'pending']) })
  await openEm(page)
  const input = page.getByTestId('em-input')
  await input.fill('clear the old ideas and sum them up')
  await input.press('Enter')
  await expect.poll(() => turnCount(page)).toBe(1)
  await push(page, 0, { type: 'content', content: 'Clearing the three old ideas and adding a summary.' })
  await push(page, 0, { ...asks[0], approvalId: 'approve_cleanup' })
  const card = page.getByTestId('em-message-assistant').last().getByTestId('em-approval')
  // Before: "...adds 2 new ones, including “Draft”, “Ship onboarding” and “Fix sync bug”."
  await expect(card).toContainText('This deletes 3 items and adds 1 new one, including “Ship onboarding”, “Fix sync bug” and “Plan Q4”.')
  await page.getByTestId('em-panel').screenshot({ path: proofPath('em-delete-card-names-your-items.png') })
  await page.getByTestId('em-approval-cancel').click()
  expect(state.approvals.at(-1)).toEqual({ approvalId: 'approve_cleanup', approved: false })
  await push(page, 0, { type: 'done', toolsUsed: [] })
  await end(page, 0)
})
