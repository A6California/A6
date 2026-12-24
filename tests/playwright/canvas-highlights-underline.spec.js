/**
 * Real-browser proof for `canvas-write-format`: multicolour inline highlights
 * and underline render distinctly on documents, cards, and text shapes,
 * survive TipTap edit round-trips, and persist across a full page reload from
 * the vault.
 *
 * Runs against a real isolated local runtime (`startServer` on port 0) with a
 * local `127.0.0.1:0` mock model endpoint for Em's `change_board` marks turn.
 * Zero external network calls.
 */
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { initVault } from '../../src/commands/init.js'
import { startServer } from './helpers/ownServer.js'
import { createProjectBoard, saveCanvas } from '../../src/storage/store.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'

function startMockModelServer(handler) {
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      let body = {}
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { body = {} }
      handler({ body, req, res })
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        close: () => {
          server.closeAllConnections?.()
          return new Promise((done) => server.close(done))
        },
      })
    })
  })
}

function replyJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(payload))
}

function assistantMessage(content, toolCalls = undefined) {
  return {
    choices: [{
      message: {
        role: 'assistant',
        content,
        ...(toolCalls ? { tool_calls: toolCalls } : {}),
      },
    }],
  }
}

async function openBoardHarness(page, { shapes, mockHandler = null }) {
  const t = await tempCtx()
  const mock = mockHandler ? await startMockModelServer(mockHandler) : null
  let started = null
  try {
    await initVault(t.vault, t.ctx)
    const board = await createProjectBoard(t.vault, { title: 'Highlights and underline' }, t.ctx)
    await saveCanvas(t.vault, {
      kind: 'project',
      id: board.id,
      title: 'Highlights and underline',
      expectedRev: board.rev ?? 1,
      snapshot: {
        version: 2,
        currentPageId: 'page-1',
        pages: { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } },
        camera: { x: 0, y: 0, z: 1 },
        shapes: Object.fromEntries(shapes.map((s, i) => [s.id, { pageId: 'page-1', zIndex: i + 1, ...s }])),
      },
    }, t.ctx)

    started = await startServer(t.vault, {
      ...t.ctx,
      port: 0,
      env: {
        ...t.env,
        ...(mock ? { A6_BASE_URL: `http://127.0.0.1:${mock.port}/v1` } : {}),
        A6_JEV_PREFLIGHT: '0',
        A6_NOD: '0',
        A6_PORT: '',
      },
      jobRunner: false,
      jevFetch: async () => { throw new Error('offline') },
    })

    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    const url = `http://127.0.0.1:${started.port}/project/${board.id}`
    await page.goto(url)
    await waitForBoardReady(page, shapes.length)

    const boardFile = join(t.vault, 'canvases', 'projects', `${board.id}.json`)
    return {
      url,
      board,
      boardFile,
      cleanup: async () => {
        started?.server?.closeAllConnections?.()
        await started?.close()
        await mock?.close()
        await rmTempRoot(t.root)
      },
    }
  } catch (err) {
    started?.server?.closeAllConnections?.()
    await started?.close()
    await mock?.close()
    await rmTempRoot(t.root)
    throw err
  }
}

async function waitForBoardReady(page, expectedShapeCount) {
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
  await page.waitForFunction(() => typeof window.__canvasStore === 'function', { timeout: 20_000 })
  await expect.poll(
    () => page.evaluate(() => Object.keys(window.__canvasStore().shapes || {}).length),
    { timeout: 15_000 },
  ).toBe(expectedShapeCount)
}

async function enterEdit(page, shapeId) {
  await page.evaluate((id) => {
    const store = window.__canvasStore()
    store.setEditingId(null)
    store.setSelection([id])
    store.setEditingId(id)
  }, shapeId)
  const editor = page.locator(`.nce-shape[data-id="${shapeId}"] .ProseMirror`)
  await expect(editor).toBeVisible({ timeout: 10_000 })
  await page.waitForFunction(
    (id) => {
      const pm = document.querySelector(`.nce-shape[data-id="${id}"] .ProseMirror`)
      return Boolean(pm && pm.getAttribute('contenteditable') === 'true')
    },
    shapeId,
    { timeout: 10_000 },
  )
  // Wait for TipTap's post-mount double-rAF focus/caret placement to settle so
  // it never clears the word selection that follows.
  await page.waitForFunction(
    (id) => {
      const pm = document.querySelector(`.nce-shape[data-id="${id}"] .ProseMirror`)
      return Boolean(pm && (document.activeElement === pm || pm.contains(document.activeElement)))
    },
    shapeId,
    { timeout: 10_000 },
  )
  return editor
}

async function selectSubstringInEditor(page, shapeId, targetText) {
  await page.evaluate(({ id, text }) => {
    const root = document.querySelector(`.nce-shape[data-id="${id}"] .ProseMirror`)
    if (!root) throw new Error(`Missing .ProseMirror for ${id}`)
    root.focus()
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let node
    while ((node = walker.nextNode())) {
      const idx = node.nodeValue?.indexOf(text) ?? -1
      if (idx !== -1) {
        const range = document.createRange()
        range.setStart(node, idx)
        range.setEnd(node, idx + text.length)
        const sel = window.getSelection()
        sel.removeAllRanges()
        sel.addRange(range)
        document.dispatchEvent(new Event('selectionchange'))
        return
      }
    }
    throw new Error(`Could not find "${text}" inside ${id}`)
  }, { id: shapeId, text: targetText })

  await page.waitForFunction(
    (expected) => window.getSelection()?.toString() === expected,
    targetText,
    { timeout: 5_000 },
  )
}

async function readMarkStyle(locator) {
  return locator.evaluate((el) => {
    const cs = getComputedStyle(el)
    return {
      text: el.textContent?.trim() || '',
      dataColor: el.getAttribute('data-color'),
      backgroundColor: cs.backgroundColor,
      color: cs.color,
      textDecorationLine: cs.textDecorationLine,
    }
  })
}

async function readVaultBoard(boardFile) {
  return JSON.parse(await readFile(boardFile, 'utf8'))
}

async function sendEmTurn(page, text) {
  const assistantMessages = page.getByTestId('em-message-assistant')
  const beforeCount = await assistantMessages.count()
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled({ timeout: 15_000 })
  await input.fill(text)
  await input.press('Enter')
  await expect.poll(() => assistantMessages.count(), { timeout: 25_000 }).toBeGreaterThan(beforeCount)
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0, { timeout: 25_000 })
  await expect(input).toBeEnabled({ timeout: 15_000 })
  return assistantMessages.last()
}

test('toolbar UI and editor shortcuts apply highlight and underline on document and card, and persist across reload', async ({ page }) => {
  test.setTimeout(90_000)
  const harness = await openBoardHarness(page, {
    shapes: [
      {
        id: 'doc-ui',
        type: 'document',
        x: 60,
        y: 60,
        w: 440,
        h: 320,
        props: {
          title: 'Draft Notes',
          content: '<p>Keep the deadline underlined and keep the budget highlighted today.</p>',
        },
      },
      {
        id: 'card-ui',
        type: 'note',
        x: 560,
        y: 60,
        w: 320,
        h: 220,
        props: {
          variant: 'card',
          color: 'white',
          content: 'Check the keyphrase and spotlight the launch date.',
          htmlContent: '<p>Check the keyphrase and spotlight the launch date.</p>',
        },
      },
    ],
  })

  try {
    // 1. Document: apply Underline and Highlight via the real TextFormatToolbar buttons.
    const docEditor = await enterEdit(page, 'doc-ui')
    const toolbar = page.locator('.nce-rich-text-toolbar')
    await expect(toolbar.getByRole('button', { name: 'Underline' })).toBeVisible()
    await expect(toolbar.getByRole('button', { name: 'Highlight' })).toBeVisible()

    await selectSubstringInEditor(page, 'doc-ui', 'underlined')
    await toolbar.getByRole('button', { name: 'Underline' }).click()
    await expect(docEditor.locator('u')).toHaveText('underlined')

    await selectSubstringInEditor(page, 'doc-ui', 'highlighted')
    await toolbar.getByRole('button', { name: 'Highlight' }).click()
    await expect(docEditor.locator('mark')).toHaveText('highlighted')

    const docU = await readMarkStyle(docEditor.locator('u'))
    const docMark = await readMarkStyle(docEditor.locator('mark'))
    expect(docU.textDecorationLine).toContain('underline')
    expect(docMark.backgroundColor).not.toBe('rgba(0, 0, 0, 0)')

    // 2. Card: apply Underline via keyboard shortcut (ControlOrMeta+u) and Highlight via toolbar button.
    const cardEditor = await enterEdit(page, 'card-ui')
    await selectSubstringInEditor(page, 'card-ui', 'keyphrase')
    await page.keyboard.press('ControlOrMeta+u')
    await expect(cardEditor.locator('u')).toHaveText('keyphrase')

    await selectSubstringInEditor(page, 'card-ui', 'spotlight')
    await toolbar.getByRole('button', { name: 'Highlight' }).click()
    await expect(cardEditor.locator('mark')).toHaveText('spotlight')

    // Exit editing so the board saves cleanly to the vault on disk.
    await page.evaluate(() => window.__canvasStore().setEditingId(null))

    await expect.poll(async () => {
      const saved = await readVaultBoard(harness.boardFile)
      const docHtml = saved.shapes?.['doc-ui']?.props?.content || ''
      const cardHtml = saved.shapes?.['card-ui']?.props?.htmlContent || ''
      return (
        docHtml.includes('<u>underlined</u>')
        && docHtml.includes('<mark')
        && docHtml.includes('highlighted</mark>')
        && cardHtml.includes('<u>keyphrase</u>')
        && cardHtml.includes('<mark')
        && cardHtml.includes('spotlight</mark>')
      )
    }, { timeout: 20_000, message: 'vault file persists underline and highlight marks' }).toBe(true)

    // 3. Full page reload: verify both shapes render underline and highlight from the vault.
    await page.reload()
    await waitForBoardReady(page, 2)

    const reloadedDocU = page.locator('.nce-shape[data-id="doc-ui"] u')
    const reloadedDocMark = page.locator('.nce-shape[data-id="doc-ui"] mark')
    await expect(reloadedDocU).toHaveText('underlined')
    await expect(reloadedDocMark).toHaveText('highlighted')
    expect((await readMarkStyle(reloadedDocU)).textDecorationLine).toContain('underline')
    expect((await readMarkStyle(reloadedDocMark)).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')

    const reloadedCardU = page.locator('.nce-shape[data-id="card-ui"] u')
    const reloadedCardMark = page.locator('.nce-shape[data-id="card-ui"] mark')
    await expect(reloadedCardU).toHaveText('keyphrase')
    await expect(reloadedCardMark).toHaveText('spotlight')
    expect((await readMarkStyle(reloadedCardU)).textDecorationLine).toContain('underline')
    expect((await readMarkStyle(reloadedCardMark)).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
  } finally {
    await harness.cleanup()
  }
})

test('multicolour highlights (with dark-ink reversal) and underline render across document, card, and text, survive edit mode, and persist across reload', async ({ page }) => {
  test.setTimeout(90_000)

  let round = 0
  const harness = await openBoardHarness(page, {
    shapes: [
      {
        id: 'doc-multi',
        type: 'document',
        x: 40,
        y: 60,
        w: 440,
        h: 320,
        props: {
          title: 'Q3 Review',
          content: '<p>Sunny launch, ocean runway, rose risk, obsidian freeze, and core thesis.</p>',
        },
      },
      {
        id: 'card-multi',
        type: 'note',
        x: 520,
        y: 60,
        w: 320,
        h: 220,
        props: {
          variant: 'card',
          color: 'white',
          content: 'Amber note, mint metric, coral warning, and signed off.',
          htmlContent: '<p>Amber note, mint metric, coral warning, and signed off.</p>',
        },
      },
      {
        id: 'text-multi',
        type: 'text',
        x: 520,
        y: 320,
        w: 360,
        h: 80,
        props: {
          content: 'Sky headline, lavender tag, and final call.',
          htmlContent: '<p>Sky headline, lavender tag, and final call.</p>',
          fontFamily: 'sans',
          fontSize: 18,
          textAlign: 'left',
        },
      },
    ],
    mockHandler: ({ res }) => {
      round += 1
      if (round === 1) {
        replyJson(res, 200, assistantMessage('', [{
          id: 'cb-marks-1',
          type: 'function',
          function: {
            name: 'change_board',
            arguments: JSON.stringify({
              goal: 'Annotate document, card, and text with multicolour highlights and underlines',
              changes: [
                {
                  op: 'update',
                  id: 'doc-multi',
                  marks: [
                    { text: 'Sunny launch', style: 'highlight', color: 'yellow' },
                    { text: 'ocean runway', style: 'highlight', color: 'blue' },
                    { text: 'rose risk', style: 'highlight', color: 'pink' },
                    { text: 'obsidian freeze', style: 'highlight', color: 'black' },
                    { text: 'core thesis', style: 'underline' },
                  ],
                },
                {
                  op: 'update',
                  id: 'card-multi',
                  marks: [
                    { text: 'Amber note', style: 'highlight', color: 'orange' },
                    { text: 'mint metric', style: 'highlight', color: 'green' },
                    { text: 'coral warning', style: 'highlight', color: 'pink' },
                    { text: 'signed off', style: 'underline' },
                  ],
                },
                {
                  op: 'update',
                  id: 'text-multi',
                  marks: [
                    { text: 'Sky headline', style: 'highlight', color: 'blue' },
                    { text: 'lavender tag', style: 'highlight', color: 'purple' },
                    { text: 'final call', style: 'underline' },
                  ],
                },
              ],
            }),
          },
        }]))
        return
      }
      replyJson(res, 200, assistantMessage('Applied the multicolour highlights and underlines across all three items.'))
    },
  })

  async function assertAllMarksRendered() {
    // Document marks (4 distinct highlight colours + dark ink reversal + underline).
    const docMarks = page.locator('.nce-shape[data-id="doc-multi"] mark')
    await expect(docMarks).toHaveCount(4, { timeout: 15_000 })
    const [yellow, blue, pink, black] = await Promise.all([
      readMarkStyle(docMarks.nth(0)),
      readMarkStyle(docMarks.nth(1)),
      readMarkStyle(docMarks.nth(2)),
      readMarkStyle(docMarks.nth(3)),
    ])
    expect(yellow).toMatchObject({ text: 'Sunny launch', dataColor: '#f6d45a', backgroundColor: 'rgb(246, 212, 90)', color: 'rgb(26, 26, 26)' })
    expect(blue).toMatchObject({ text: 'ocean runway', dataColor: '#cfe8ff', backgroundColor: 'rgb(207, 232, 255)', color: 'rgb(26, 26, 26)' })
    expect(pink).toMatchObject({ text: 'rose risk', dataColor: '#ffd4dc', backgroundColor: 'rgb(255, 212, 220)', color: 'rgb(26, 26, 26)' })
    expect(black).toMatchObject({ text: 'obsidian freeze', dataColor: '#18181b', backgroundColor: 'rgb(24, 24, 27)', color: 'rgb(255, 255, 255)' })
    expect(new Set([yellow.backgroundColor, blue.backgroundColor, pink.backgroundColor, black.backgroundColor]).size).toBe(4)

    const docUnder = await readMarkStyle(page.locator('.nce-shape[data-id="doc-multi"] u'))
    expect(docUnder.text).toBe('core thesis')
    expect(docUnder.textDecorationLine).toContain('underline')

    // Card marks (3 distinct highlight colours + underline).
    const cardMarks = page.locator('.nce-shape[data-id="card-multi"] mark')
    await expect(cardMarks).toHaveCount(3)
    const [orange, green, coral] = await Promise.all([
      readMarkStyle(cardMarks.nth(0)),
      readMarkStyle(cardMarks.nth(1)),
      readMarkStyle(cardMarks.nth(2)),
    ])
    expect(orange).toMatchObject({ text: 'Amber note', dataColor: '#ffe0b8', backgroundColor: 'rgb(255, 224, 184)' })
    expect(green).toMatchObject({ text: 'mint metric', dataColor: '#c8f2d4', backgroundColor: 'rgb(200, 242, 212)' })
    expect(coral).toMatchObject({ text: 'coral warning', dataColor: '#ffd4dc', backgroundColor: 'rgb(255, 212, 220)' })
    const cardUnder = await readMarkStyle(page.locator('.nce-shape[data-id="card-multi"] u'))
    expect(cardUnder.text).toBe('signed off')
    expect(cardUnder.textDecorationLine).toContain('underline')

    // Text shape marks (2 distinct highlight colours + underline).
    const textMarks = page.locator('.nce-shape[data-id="text-multi"] mark')
    await expect(textMarks).toHaveCount(2)
    const [sky, lavender] = await Promise.all([
      readMarkStyle(textMarks.nth(0)),
      readMarkStyle(textMarks.nth(1)),
    ])
    expect(sky).toMatchObject({ text: 'Sky headline', dataColor: '#cfe8ff', backgroundColor: 'rgb(207, 232, 255)' })
    expect(lavender).toMatchObject({ text: 'lavender tag', dataColor: '#e5d4ff', backgroundColor: 'rgb(229, 212, 255)' })
    const textUnder = await readMarkStyle(page.locator('.nce-shape[data-id="text-multi"] u'))
    expect(textUnder.text).toBe('final call')
    expect(textUnder.textDecorationLine).toContain('underline')
  }

  try {
    await page.getByTestId('em-toggle').click()
    const reply = await sendEmTurn(page, 'Highlight each phrase in its matching colour and underline the endings.')
    await expect(reply).toContainText('Applied the multicolour highlights and underlines')

    // 1. Live DOM immediately shows distinct multicolour marks + dark ink reversal + underline.
    await assertAllMarksRendered()

    // 2. Round-trip card and text shapes through TipTap edit mode to prove A6Highlight
    //    and StarterKit Underline parse and preserve distinct data-color values and <u>.
    const cardEditor = await enterEdit(page, 'card-multi')
    await expect(cardEditor.locator('mark')).toHaveCount(3)
    await expect(cardEditor.locator('u')).toHaveText('signed off')
    const textEditor = await enterEdit(page, 'text-multi')
    await expect(textEditor.locator('mark')).toHaveCount(2)
    await expect(textEditor.locator('u')).toHaveText('final call')
    await page.evaluate(() => window.__canvasStore().setEditingId(null))

    // 3. Vault JSON on disk carries all distinct highlight colours and underlines.
    await expect.poll(async () => {
      const saved = await readVaultBoard(harness.boardFile)
      const docHtml = saved.shapes?.['doc-multi']?.props?.content || ''
      const cardHtml = saved.shapes?.['card-multi']?.props?.htmlContent || ''
      const textHtml = saved.shapes?.['text-multi']?.props?.htmlContent || ''
      return (
        docHtml.includes('#f6d45a')
        && docHtml.includes('#cfe8ff')
        && docHtml.includes('#ffd4dc')
        && docHtml.includes('#18181b')
        && docHtml.includes('<u>core thesis</u>')
        && cardHtml.includes('#ffe0b8')
        && cardHtml.includes('#c8f2d4')
        && cardHtml.includes('<u>signed off</u>')
        && textHtml.includes('#e5d4ff')
        && textHtml.includes('<u>final call</u>')
      )
    }, { timeout: 20_000, message: 'vault file persists all multicolour highlights and underlines' }).toBe(true)

    // 4. Full page reload from the vault: every highlight colour, ink contrast, and underline survives.
    await page.reload()
    await waitForBoardReady(page, 3)
    await assertAllMarksRendered()
  } finally {
    await harness.cleanup()
  }
})
