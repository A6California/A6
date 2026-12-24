import { expect, test } from '@playwright/test'
import { initVault } from '../../src/commands/init.js'
import { saveModelKeys } from '../../src/runtime/keys.js'
import { startServer } from '../../src/runtime/serve.js'
import { createProjectBoard } from '../../src/storage/store.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'

/**
 * A6-638 browser regression proof: a comment pinned directly on a long document
 * delivers the document's full text past the old 320-character index label limit
 * to Em, renders Em's grounded reply in the on-board reply card beside the pin,
 * and keeps the board's main chat thread untouched.
 *
 * What is real: browser canvas, document shape, comment pin composer & reply
 * card, vault storage, and A6 runtime turn assembly (`commentTurn` ->
 * `describeCommentTurn` -> `describePinnedItem`). What is scripted: only the
 * model callback (`llm`), so no live model key or spend is needed.
 */

const KEY_FACT = 'Final release date: Friday 14 November at 09:00 PST (code name: Cedar).'
const LEAD_PARAGRAPHS = [
  'Launch readiness review for the local-first canvas release covers packaging, storage integrity, offline persistence, and migration verification across existing user vaults.',
  'Each team confirmed that keyboard navigation, undo history, and export fidelity pass the release checklist, while documentation and release notes wait on final sign-off.',
  'Customer support reviewed the troubleshooting steps for vault recovery and confirmed that backup diagnostics remain accurate across macOS arm64 builds.',
]
const DOC_PLAIN_TEXT = `Launch Plan\n\n${LEAD_PARAGRAPHS.join('\n\n')}\n\n${KEY_FACT}`
const DOC_HTML = [
  '<h1>Launch Plan</h1>',
  ...LEAD_PARAGRAPHS.map((paragraph) => `<p>${paragraph}</p>`),
  `<p>${KEY_FACT}</p>`,
].join('')

const MAIN_PROMPT = 'Hello board'
const MAIN_REPLY = 'Board chat baseline reply.'
const PIN_QUESTION = 'What is the final release date and code name in this document?'
const PIN_GROUNDED_REPLY = 'The pinned document sets the final release date for Friday 14 November at 09:00 PST under code name Cedar.'

function extractMessageText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n')
}

async function centerOf(page, id) {
  const box = await page.locator(`[data-id="${id}"]`).first().boundingBox()
  expect(box).toBeTruthy()
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** A click with the Comment tool (C), then back to the pointer. */
async function commentClick(page, point) {
  await page.evaluate(() => window.__canvasStore().setCurrentTool('comment'))
  await page.mouse.click(point.x, point.y)
  await page.evaluate(() => window.__canvasStore().setCurrentTool('select'))
}

function createScriptedLlm(capturedCalls) {
  return async ({ messages }) => {
    const lastMessage = messages.at(-1)
    const userText = extractMessageText(lastMessage?.content)
    capturedCalls.push({
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
      userText,
    })

    if (!userText.includes('[Comment pinned')) {
      return { content: MAIN_REPLY, toolCalls: [] }
    }
    if (userText.includes(KEY_FACT)) {
      return { content: PIN_GROUNDED_REPLY, toolCalls: [] }
    }
    return { content: 'Missing pinned document context past character 320.', toolCalls: [] }
  }
}

test('pinned comment on a long document passes text past char 320 to Em and renders reply beside pin without polluting main chat', async ({ page }) => {
  test.setTimeout(90_000)

  // Guard fixture preconditions: substantial document (>500 chars) with key fact past char 400 (past old 320-char cap).
  expect(DOC_PLAIN_TEXT.length).toBeGreaterThan(500)
  expect(DOC_PLAIN_TEXT.indexOf(KEY_FACT)).toBeGreaterThan(400)

  const t = await tempCtx()
  const capturedCalls = []
  let started = null

  try {
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const board = await createProjectBoard(t.vault, { title: 'Launch Plan' }, t.ctx)

    started = await startServer(t.vault, {
      ...t.ctx,
      port: 0,
      env: { ...t.env, A6_JEV_PREFLIGHT: '0', A6_NOD: '0', A6_PORT: '' },
      jobRunner: false,
      emActionTimeoutMs: 20_000,
      jevFetch: async () => { throw new Error('offline') },
      llm: createScriptedLlm(capturedCalls),
    })

    const baseUrl = `http://127.0.0.1:${started.port}`
    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`${baseUrl}${board.href}`, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
    await page.waitForFunction(() => Boolean(window.__canvasStore))

    // Seed the board with a long document and an unrelated sticky note.
    await page.evaluate((html) => {
      const store = window.__canvasStore()
      const pageId = store.currentPageId
      store.addShape({
        id: 'doc-launch-plan',
        type: 'document',
        x: 120,
        y: 100,
        w: 440,
        h: 480,
        pageId,
        props: { title: 'Launch Plan', content: html },
      })
      store.addShape({
        id: 'note-budget',
        type: 'note',
        x: 620,
        y: 140,
        w: 200,
        h: 140,
        pageId,
        props: { variant: 'sticky', color: 'yellow', content: 'Budget' },
      })
    }, DOC_HTML)

    await expect(page.locator('[data-id="doc-launch-plan"]').first()).toBeVisible()

    // Establish a baseline conversation in the main board chat sidebar.
    await page.getByTestId('em-toggle').click()
    const sidebarInput = page.getByTestId('em-input')
    await expect(sidebarInput).toBeEnabled()
    await sidebarInput.fill(MAIN_PROMPT)
    await sidebarInput.press('Enter')
    await expect(page.getByTestId('em-message-assistant').last()).toContainText(MAIN_REPLY, { timeout: 20_000 })
    await expect.poll(() => capturedCalls.length).toBe(1)

    // Pin a comment directly onto the long document and ask about the key fact past char 400.
    const docCenter = await centerOf(page, 'doc-launch-plan')
    await commentClick(page, docCenter)
    await expect(page.getByTestId('comment-composer')).toBeVisible()
    await expect(page.getByTestId('comment-composer-on')).toContainText('Launch Plan')
    const composerInput = page.getByTestId('comment-composer-input')
    await expect(composerInput).toBeFocused()
    await composerInput.fill(PIN_QUESTION)
    await composerInput.press('Enter')

    // The pin and its on-board reply card open beside the pin and render Em's grounded answer.
    const pin = page.getByTestId('comment-pin').first()
    const card = page.getByTestId('comment-card')
    await expect(page.getByTestId('comment-pin')).toHaveCount(1)
    await expect(pin).toHaveAttribute('data-active', 'true')
    await expect(card).toBeVisible()
    await expect(page.getByTestId('comment-card-message-assistant').last()).toContainText('Friday 14 November at 09:00 PST', { timeout: 20_000 })
    await expect(page.getByTestId('comment-card-message-assistant').last()).toContainText('Cedar')

    const pinId = await pin.getAttribute('data-pin-id')
    expect(pinId).toBeTruthy()
    await expect.poll(() => page.evaluate(() => window.__commentPins().pins[0]?.shapeId)).toBe('doc-launch-plan')

    // Reply card renders beside the pin on screen.
    const pinBox = await pin.boundingBox()
    const cardBox = await card.boundingBox()
    expect(pinBox && cardBox).toBeTruthy()
    const horizontalGap = Math.min(
      Math.abs(cardBox.x - (pinBox.x + pinBox.width)),
      Math.abs(pinBox.x - (cardBox.x + cardBox.width)),
    )
    expect(horizontalGap).toBeLessThan(120)

    // Verify the scripted Em backend received the pinned document's full text past char 320.
    await expect.poll(() => capturedCalls.length).toBe(2)
    const pinCall = capturedCalls[1]
    expect(pinCall.userText).toMatch(/^\[Comment pinned at \(\d+, \d+\) on "Launch Plan/)
    expect(pinCall.userText).toContain('(document)')
    expect(pinCall.userText).toContain('[The question is about the pinned document: read it first.]')
    expect(pinCall.userText).toContain('Pinned document text:')
    expect(pinCall.userText).toContain(KEY_FACT)
    expect(pinCall.userText).toContain(PIN_QUESTION)

    // Pin turn is isolated from the main board chat history (not generic board-only chat).
    const chatTurns = pinCall.messages.filter((m) => m.role === 'user' || m.role === 'assistant')
    expect(chatTurns).toHaveLength(1)
    expect(pinCall.userText).not.toContain(MAIN_PROMPT)
    expect(pinCall.userText).not.toContain(MAIN_REPLY)

    // Main board chat UI stayed untouched and unpolluted.
    await expect(page.getByTestId('em-pin-thread')).toHaveCount(0)
    await expect(page.getByTestId('em-message-assistant')).toHaveCount(1)
    await expect(page.getByTestId('em-message-assistant').last()).toContainText(MAIN_REPLY)
    await expect(page.getByTestId('em-panel')).not.toContainText('Cedar')
    await expect(page.getByTestId('em-panel')).not.toContainText(PIN_QUESTION)

    // Vault conversation files confirm main chat and pin thread are persisted separately.
    await expect.poll(async () => {
      const res = await page.request.get(`${baseUrl}/api/muse/surface-conversation?surfaceId=${board.canvasId}.pin-${pinId}`)
      const data = await res.json()
      return data.messages?.map((m) => m.content)
    }).toEqual([PIN_QUESTION, PIN_GROUNDED_REPLY])

    const mainConvRes = await page.request.get(`${baseUrl}/api/muse/surface-conversation?surfaceId=${board.canvasId}`)
    const mainConv = await mainConvRes.json()
    expect(mainConv.messages.map((m) => m.content)).toEqual([MAIN_PROMPT, MAIN_REPLY])
  } finally {
    await Promise.race([started?.close?.() ?? Promise.resolve(), new Promise((done) => setTimeout(done, 5_000))])
    await rmTempRoot(t.root)
  }
})
