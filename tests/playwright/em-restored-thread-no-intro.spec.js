/**
 * Real-browser regression proof for A6-515 (`em-thread-persists`):
 * Opening, switching to, or reloading a board that already has saved thread
 * history in the vault restores those saved messages — even with cleared
 * localStorage, no greeted flag, a delayed history fetch, a stale cached
 * first-meeting intro, or a concurrent `meetGreet: true` call — and never
 * replaces them with the first-meeting intro. Truly empty boards still allow
 * the first-meeting intro.
 */
import { expect, test } from '@playwright/test'
import { initVault } from '../../src/commands/init.js'
import { saveModelKeys } from '../../src/runtime/keys.js'
import { startServer } from './helpers/ownServer.js'
import { createVaultKv } from '../../src/runtime/vault-kv.js'
import { createProjectBoard } from '../../src/storage/store.js'
import { createSurfaceStore } from '../../server/agent-v2/index.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'

const SAVED_THREAD = [
  { role: 'user', content: 'Let us map out the harbor week priorities.' },
  { role: 'assistant', content: 'Harbor week has three priorities: lighting, seating, and sound.' },
  { role: 'user', content: 'Keep lighting at the top.' },
  { role: 'assistant', content: 'Lighting is pinned at the top of the harbor week list.' },
]

const INTRO_TEXT = 'I am Em, your thinking partner in A6. Three quick questions: 1. What is your name?'

async function createIsolatedBoardHarness({ title, savedMessages = [] }) {
  const t = await tempCtx()
  let started = null
  let llmCalls = 0
  try {
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-or-v1-test-not-real' }, t.ctx)
    const board = await createProjectBoard(t.vault, { title }, t.ctx)
    const surfaceId = `project-${board.id}`
    if (savedMessages.length) {
      await createSurfaceStore(createVaultKv(t.vault, t.ctx)).saveConversation('local', surfaceId, savedMessages)
    }
    started = await startServer(t.vault, {
      ...t.ctx,
      port: 0,
      env: { ...t.env, A6_JEV_PREFLIGHT: '0', A6_NOD: '0', A6_PORT: '' },
      jobRunner: false,
      jevFetch: async () => { throw new Error('offline') },
      llm: async () => {
        llmCalls += 1
        return { content: INTRO_TEXT, streamed: false }
      },
    })
    return {
      t,
      started,
      board,
      surfaceId,
      baseUrl: `http://127.0.0.1:${started.port}`,
      getLlmCalls: () => llmCalls,
      cleanup: async () => {
        await started?.close()
        await rmTempRoot(t.root)
      },
    }
  } catch (error) {
    await started?.close()
    await rmTempRoot(t.root)
    throw error
  }
}

async function openEmPanel(page) {
  if (!(await page.getByTestId('em-input').isVisible())) {
    await page.getByTestId('em-toggle').click()
  }
  await expect(page.getByTestId('em-input')).toBeEnabled({ timeout: 15_000 })
}

test('delayed vault restore with cleared localStorage and concurrent meetGreet never replaces saved thread', async ({ page }) => {
  test.setTimeout(90_000)
  const harness = await createIsolatedBoardHarness({
    title: 'Harbor week restore',
    savedMessages: SAVED_THREAD,
  })

  try {
    let releaseHistory
    const historyGate = new Promise((resolve) => { releaseHistory = resolve })
    let historyRequested = false
    await page.route((url) => url.pathname === '/api/muse/surface-conversation', async (route) => {
      historyRequested = true
      await historyGate
      await route.continue()
    })

    await page.setViewportSize({ width: 1280, height: 800 })
    // Fresh browser state: no a6:muse-greeted and no cached conversation.
    await page.goto(`${harness.baseUrl}/project/${harness.board.id}`)
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
    await openEmPanel(page)
    await expect.poll(() => historyRequested, { timeout: 15_000 }).toBe(true)

    // While history is still loading: no intro shown, localStorage not clobbered with [].
    await expect(page.getByTestId('em-message-assistant')).toHaveCount(0)
    const preHydrationStorage = await page.evaluate((surfaceId) => ({
      greeted: localStorage.getItem('a6:muse-greeted'),
      cached: localStorage.getItem(`a6:muse-conversation:${surfaceId}`),
    }), harness.surfaceId)
    expect(preHydrationStorage.greeted).toBeNull()
    expect(preHydrationStorage.cached).toBeNull()

    // Even if a first-meeting intro request races while history is still loading,
    // the runtime refuses to generate/stream an intro over the saved vault thread.
    const racedIntro = await page.request.post(`${harness.baseUrl}/api/muse/v2`, {
      data: {
        meetGreet: true,
        surfaceId: harness.surfaceId,
        canvasId: harness.surfaceId,
        chatHistory: [],
      },
    })
    expect(racedIntro.status()).toBe(200)
    const racedBody = await racedIntro.text()
    expect(racedBody).toContain('"skipped":"existing-conversation"')
    expect(racedBody).not.toContain('What is your name')
    expect(harness.getLlmCalls()).toBe(0)

    // Release delayed vault history hydration and unroute for reload.
    releaseHistory()
    await page.unroute((url) => url.pathname === '/api/muse/surface-conversation')

    const userMsgs = page.getByTestId('em-message-user')
    const assistantMsgs = page.getByTestId('em-message-assistant')
    await expect(userMsgs).toHaveCount(2, { timeout: 15_000 })
    await expect(assistantMsgs).toHaveCount(2, { timeout: 15_000 })
    await expect(userMsgs.nth(0)).toContainText('harbor week priorities')
    await expect(assistantMsgs.nth(0)).toContainText('lighting, seating, and sound')
    await expect(userMsgs.nth(1)).toContainText('Keep lighting at the top.')
    await expect(assistantMsgs.nth(1)).toContainText('Lighting is pinned at the top')
    await expect(page.getByTestId('em-panel')).not.toContainText('What is your name')
    expect(harness.getLlmCalls()).toBe(0)

    await expect.poll(() => page.evaluate(() => localStorage.getItem('a6:muse-greeted'))).toBe('1')

    // Clearing localStorage completely and reloading restores the exact vault thread again.
    await page.evaluate(() => localStorage.clear())
    await page.reload()
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
    await openEmPanel(page)

    await expect(userMsgs).toHaveCount(2, { timeout: 15_000 })
    await expect(assistantMsgs).toHaveCount(2, { timeout: 15_000 })
    await expect(userMsgs.nth(0)).toContainText('harbor week priorities')
    await expect(assistantMsgs.nth(1)).toContainText('Lighting is pinned at the top')
    await expect(page.getByTestId('em-panel')).not.toContainText('What is your name')
    expect(harness.getLlmCalls()).toBe(0)
  } finally {
    await harness.cleanup()
  }
})

test('restored vault history supersedes a stale cached intro row and survives board switches', async ({ page }) => {
  test.setTimeout(90_000)
  const harness = await createIsolatedBoardHarness({
    title: 'Harbor stale intro',
    savedMessages: SAVED_THREAD,
  })

  try {
    const otherBoard = await createProjectBoard(harness.t.vault, { title: 'Empty sibling board' }, harness.t.ctx)
    await page.addInitScript(({ surfaceId, introText }) => {
      localStorage.removeItem('a6:muse-greeted')
      localStorage.setItem(
        `a6:muse-conversation:${surfaceId}`,
        JSON.stringify([{ role: 'assistant', content: introText, meetGreet: true }]),
      )
    }, { surfaceId: harness.surfaceId, introText: INTRO_TEXT })

    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`${harness.baseUrl}/project/${harness.board.id}`)
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
    await openEmPanel(page)

    const userMsgs = page.getByTestId('em-message-user')
    const assistantMsgs = page.getByTestId('em-message-assistant')
    await expect(userMsgs).toHaveCount(2, { timeout: 15_000 })
    await expect(assistantMsgs).toHaveCount(2, { timeout: 15_000 })
    await expect(page.getByTestId('em-panel')).not.toContainText('What is your name')

    // Switch to another empty board, then come back: saved thread stays intact.
    await page.goto(`${harness.baseUrl}/project/${otherBoard.id}`)
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
    await openEmPanel(page)
    await expect(page.getByTestId('em-message-user')).toHaveCount(0)

    await page.goto(`${harness.baseUrl}/project/${harness.board.id}`)
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
    await openEmPanel(page)
    await expect(userMsgs).toHaveCount(2, { timeout: 15_000 })
    await expect(assistantMsgs).toHaveCount(2, { timeout: 15_000 })
    await expect(assistantMsgs.nth(1)).toContainText('Lighting is pinned at the top')
    await expect(page.getByTestId('em-panel')).not.toContainText('What is your name')
  } finally {
    await harness.cleanup()
  }
})

test('a truly empty board still allows the first-meeting intro', async ({ page }) => {
  test.setTimeout(90_000)
  const harness = await createIsolatedBoardHarness({
    title: 'Brand new empty board',
    savedMessages: [],
  })

  try {
    const res = await page.request.post(`${harness.baseUrl}/api/muse/v2`, {
      data: {
        meetGreet: true,
        surfaceId: harness.surfaceId,
        canvasId: harness.surfaceId,
        chatHistory: [],
      },
    })
    expect(res.status()).toBe(200)
    const body = await res.text()
    expect(body).toContain(INTRO_TEXT)
    expect(body).toContain('"meetGreet":true')
    expect(body).not.toContain('"skipped"')
    expect(harness.getLlmCalls()).toBe(1)
  } finally {
    await harness.cleanup()
  }
})
