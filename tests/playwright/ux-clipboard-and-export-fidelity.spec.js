/**
 * UX clipboard, rich HTML paste, meeting-transcript paste guard, and NotesEditor
 * multicolor highlight / text color preservation.
 *
 * Uses isolated fresh daily boards via /canvas/${DATE} and captures a 2x proof
 * screenshot under proofPath('ux-clipboard-notes-rich-after.png').
 */
import { test, expect } from '@playwright/test'
import { freshDailyDate } from './helpers/freshDaily.js'
import { proofPath } from './helpers/proof.js'

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 })

const LONG_TRANSCRIPT = Array.from(
  { length: 12 },
  (_, i) => `00:0${i % 10} ${i % 2 === 0 ? 'Ana' : 'Ben'}: Reviewing milestone ${i + 1} deliverables and launch timeline notes for the team.`,
).join('\n')

const RICH_ONLY_NEW_TAGS_HTML = [
  '<table>',
  '<tr><th>Item</th><th>Owner</th></tr>',
  '<tr><td>Launch</td><td>Ana</td></tr>',
  '</table>',
  '<p>',
  '<mark data-color="#cfe8ff" style="background-color: #cfe8ff; color: #1a1a1a">Highlighted</mark> ',
  '<s>Deprecated</s> ',
  '<code>npm test</code> ',
  '<span style="color: #c2410c">Terracotta</span>',
  '</p>',
].join('')

const RICH_ONLY_NEW_TAGS_PLAIN = 'Item\tOwner\nLaunch\tAna\nHighlighted Deprecated npm test Terracotta'

const DOC_RICH_HTML = [
  '<h2>Q1 Launch Notes</h2>',
  '<p>',
  '<mark data-color="#f6d45a" style="background-color: #f6d45a; color: #1a1a1a">Yellow highlight</mark> ',
  '<mark data-color="#cfe8ff" style="background-color: #cfe8ff; color: #1a1a1a">Blue tint</mark> ',
  '<mark data-color="#18181b" style="background-color: #18181b; color: #ffffff">Dark ink</mark>',
  '</p>',
  '<p>',
  '<span style="color: #c2410c">Terracotta status</span> and ',
  '<span style="color: #2563eb">Cobalt milestone</span>.',
  '</p>',
  '<p>Summary</p>',
].join('')

async function openBoard(page, testInfo) {
  const date = freshDailyDate(testInfo)
  await page.addInitScript(() => {
    if (sessionStorage.getItem('ux-clip-spec-init')) return
    sessionStorage.setItem('ux-clip-spec-init', '1')
    localStorage.removeItem('a6:notes-pane')
    localStorage.removeItem('a6:notes-pane-width')
    localStorage.setItem('a6:muse-greeted', '1')
  })
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await page.goto(`/canvas/${date}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
}

async function focusCanvas(page) {
  await page.locator('.nce-root').click({ position: { x: 40, y: 40 } })
  await page.keyboard.press('Escape')
}

async function installEchoClipboard(page) {
  await page.evaluate(() => {
    window.__echoClipText = ''
    window.__echoClipHtml = ''
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.__echoClipText = String(text ?? '')
          window.__echoClipHtml = ''
        },
        readText: async () => window.__echoClipText,
        read: async () => {
          const types = ['text/plain']
          if (window.__echoClipHtml) types.push('text/html')
          return [{
            types,
            getType: async (type) => new Blob(
              [type === 'text/html' ? window.__echoClipHtml : window.__echoClipText],
              { type },
            ),
          }]
        },
      },
    })
  })
}

test('UX-28 repeated Cmd+V staircases copied shapes at +24, +48, +72', async ({ page }, testInfo) => {
  await openBoard(page, testInfo)
  await installEchoClipboard(page)
  await focusCanvas(page)

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'stair-src',
      type: 'note',
      x: 80,
      y: 90,
      w: 160,
      h: 90,
      props: { content: 'Staircase copy', color: '#F5CA49', variant: 'sticky' },
    })
    store.setSelection(['stair-src'])
  })

  await page.keyboard.press('Control+C')
  await expect.poll(() => page.evaluate(() => window.__echoClipText)).toContain('__a6_shapes__')

  for (const expectedCount of [2, 3, 4]) {
    await page.keyboard.press('Control+V')
    await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)).toBe(expectedCount)
  }

  const coords = await page.evaluate(() => Object.values(window.__canvasStore().shapes)
    .map((s) => [s.x, s.y])
    .sort((a, b) => a[0] - b[0]))
  expect(coords).toEqual([
    [80, 90],
    [104, 114],
    [128, 138],
    [152, 162],
  ])
})

test('UX-30 rich HTML paste keeps table, mark, strike, code, and colored span', async ({ page }, testInfo) => {
  await openBoard(page, testInfo)
  await installEchoClipboard(page)
  await focusCanvas(page)

  await page.evaluate(([plain, html]) => {
    window.__echoClipText = plain
    window.__echoClipHtml = html
  }, [RICH_ONLY_NEW_TAGS_PLAIN, RICH_ONLY_NEW_TAGS_HTML])

  await page.keyboard.press('Control+V')
  await expect.poll(() => page.evaluate(() => Object.values(window.__canvasStore().shapes)
    .filter((s) => s.type === 'text').length)).toBe(1)

  const pasted = await page.evaluate(() => {
    const shape = Object.values(window.__canvasStore().shapes).find((s) => s.type === 'text')
    const el = shape ? document.querySelector(`.nce-shape[data-id="${shape.id}"]`) : null
    return {
      htmlContent: shape?.props?.htmlContent || '',
      hasTable: Boolean(el?.querySelector('table')),
      hasMark: Boolean(el?.querySelector('mark[data-color="#cfe8ff"]')),
      hasStrike: Boolean(el?.querySelector('s')),
      hasCode: Boolean(el?.querySelector('code')),
      hasColorSpan: Boolean(el?.querySelector('span[style*="color"]')),
    }
  })

  expect(pasted.htmlContent).toContain('<table')
  expect(pasted.htmlContent).toContain('data-color="#cfe8ff"')
  expect(pasted.htmlContent).toContain('<s>')
  expect(pasted.htmlContent).toContain('<code>')
  expect(pasted.htmlContent).toMatch(/style="color:\s*(?:#c2410c|rgb\(194,\s*65,\s*12\));?"/i)
  expect(pasted.hasTable).toBe(true)
  expect(pasted.hasMark).toBe(true)
  expect(pasted.hasStrike).toBe(true)
  expect(pasted.hasCode).toBe(true)
  expect(pasted.hasColorSpan).toBe(true)
})

test('UX-39 NotesEditor preserves multicolor highlights and colored text on edit (+ 2x proof)', async ({ page }, testInfo) => {
  await openBoard(page, testInfo)
  await installEchoClipboard(page)
  await focusCanvas(page)

  await page.evaluate(({ docHtml, richHtml, richPlain }) => {
    const store = window.__canvasStore()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({ id: 'proof-s1', type: 'note', x: 60, y: 96, w: 180, h: 120, props: { content: 'Step 1', color: '#F5CA49', variant: 'sticky', fontSize: 20 } })
    store.addShape({ id: 'proof-s2', type: 'note', x: 84, y: 120, w: 180, h: 120, props: { content: 'Step 2', color: '#F5CA49', variant: 'sticky', fontSize: 20 } })
    store.addShape({ id: 'proof-s3', type: 'note', x: 108, y: 144, w: 180, h: 120, props: { content: 'Step 3', color: '#F5CA49', variant: 'sticky', fontSize: 20 } })
    store.addShape({
      id: 'proof-rich-paste',
      type: 'text',
      x: 60,
      y: 310,
      w: 360,
      h: 160,
      props: { content: richPlain, htmlContent: richHtml, fontSize: 16, fontFamily: 'sans' },
    })
    store.addShape({
      id: 'doc-rich',
      type: 'document',
      x: 440,
      y: 116,
      w: 390,
      h: 340,
      props: { title: 'Rich Color Notes', content: docHtml, fontFamily: 'sans' },
    })
    store.setSelection(['doc-rich'])
  }, { docHtml: DOC_RICH_HTML, richHtml: RICH_ONLY_NEW_TAGS_HTML, richPlain: RICH_ONLY_NEW_TAGS_PLAIN })

  await page.getByTestId('notes-toggle').click()
  const editor = page.getByTestId('notes-editor')
  await expect(editor).toBeVisible()

  await editor.locator('p').last().click()
  await page.keyboard.press('End')
  await page.keyboard.type(' verified')

  await expect.poll(() => page.evaluate(() => window.__canvasStore().shapes['doc-rich'].props.content))
    .toContain('Summary verified')

  const result = await page.evaluate(() => {
    const html = window.__canvasStore().shapes['doc-rich'].props.content
    const editorEl = document.querySelector('[data-testid="notes-editor"]')
    const marks = [...editorEl.querySelectorAll('mark')].map((m) => m.getAttribute('data-color'))
    const colors = [...editorEl.querySelectorAll('span[style*="color"]')].map((el) => el.style.color)
    return { html, marks, colors }
  })

  expect(result.marks).toEqual(['#f6d45a', '#cfe8ff', '#18181b'])
  expect(result.colors).toHaveLength(2)
  expect(result.html).toContain('data-color="#f6d45a"')
  expect(result.html).toContain('data-color="#cfe8ff"')
  expect(result.html).toContain('data-color="#18181b"')
  expect(result.html).toMatch(/color:\s*(?:#ffffff|rgb\(255,\s*255,\s*255\))/i)
  expect(result.html).toMatch(/#c2410c|rgb\(194,\s*65,\s*12\)/i)
  expect(result.html).toMatch(/#2563eb|rgb\(37,\s*99,\s*235\)/i)

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setSelection(['proof-s1', 'proof-s2', 'proof-s3', 'proof-rich-paste', 'doc-rich'])
  })
  await page.locator('.nce-root').focus()
  await page.evaluate(() => {
    window.getSelection()?.removeAllRanges()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  })
  await page.keyboard.press('Control+C')
  await expect(page.locator('.nce-export-toast.nce-export-toast--visible')).toHaveText('Copied 5 items')
  await expect.poll(() => page.evaluate(() => {
    const el = document.querySelector('.nce-export-toast')
    return el ? getComputedStyle(el).opacity : '0'
  })).toBe('1')
  await page.evaluate(() => window.__canvasStore().setSelection(['doc-rich']))

  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: proofPath('ux-clipboard-notes-rich-after.png') })
})

test('large or slow canvas copies show pasteboard toast while small fast copies stay silent', async ({ page }, testInfo) => {
  await openBoard(page, testInfo)
  await installEchoClipboard(page)
  await focusCanvas(page)

  await page.evaluate(() => {
    window.__copyDelayMs = 0
    const origWrite = navigator.clipboard.writeText
    navigator.clipboard.writeText = (text) => new Promise((resolve) => {
      setTimeout(() => {
        origWrite(text).then(resolve)
      }, window.__copyDelayMs)
    })
    const store = window.__canvasStore()
    store.setCurrentTool('select')
    for (let i = 0; i < 5; i += 1) {
      store.addShape({
        id: `copy-toast-${i}`,
        type: 'note',
        x: 60 + i * 32,
        y: 100,
        w: 120,
        h: 80,
        props: { content: `Item ${i + 1}`, color: '#F5CA49', variant: 'sticky' },
      })
    }
    store.setSelection(['copy-toast-0'])
  })

  // 1 small shape: silent.
  await page.keyboard.press('Control+C')
  await expect.poll(() => page.evaluate(() => window.__echoClipText)).toContain('copy-toast-0')
  await expect(page.locator('.nce-export-toast')).toHaveCount(0)

  // 5 shapes, fast write: Copied 5 items.
  await page.evaluate(() => {
    window.__echoClipText = ''
    window.__canvasStore().setSelection(['copy-toast-0', 'copy-toast-1', 'copy-toast-2', 'copy-toast-3', 'copy-toast-4'])
  })
  await page.keyboard.press('Control+C')
  await expect(page.locator('.nce-export-toast')).toHaveText('Copied 5 items')

  // Slow write (>= 250ms): Copying 5 items… -> Copied 5 items.
  await page.evaluate(() => {
    document.querySelectorAll('.nce-export-toast').forEach((el) => el.remove())
    window.__copyDelayMs = 450
  })
  await page.keyboard.press('Control+C')
  await expect(page.locator('.nce-export-toast')).toHaveText('Copying 5 items…')
  await expect(page.locator('.nce-export-toast')).toHaveText('Copied 5 items')
})

test('UX-33 meeting transcript paste stays local in Em composer and NotesPane, still spawns on canvas', async ({ page }, testInfo) => {
  await openBoard(page, testInfo)

  const transcriptCount = () => page.evaluate(() => Object.values(window.__canvasStore().shapes)
    .filter((s) => s.props?.title === 'Pasted Transcript').length)

  const dispatchTranscriptPaste = (selector) => page.evaluate(([sel, text]) => {
    const target = sel ? document.querySelector(sel) : document.body
    target.focus?.()
    const dt = new DataTransfer()
    dt.setData('text/plain', text)
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, [selector, LONG_TRANSCRIPT])

  // Em composer ignores transcript paste detection.
  await page.getByTestId('em-toggle').click()
  const emInput = page.getByTestId('em-input')
  await expect(emInput).toBeEnabled()
  await emInput.click()
  await dispatchTranscriptPaste('[data-testid="em-input"]')
  expect(await transcriptCount()).toBe(0)

  // NotesPane TipTap editor ignores transcript paste detection.
  await page.getByTestId('notes-toggle').click()
  const notesEditor = page.getByTestId('notes-editor')
  await expect(notesEditor).toBeVisible()
  await notesEditor.click()
  await dispatchTranscriptPaste('[data-testid="notes-editor"]')
  expect(await transcriptCount()).toBe(0)

  // Closing panes and pasting on the canvas still triggers transcript capture.
  await page.getByTestId('notes-close').click()
  await page.getByTestId('em-toggle').click()
  await focusCanvas(page)
  await dispatchTranscriptPaste(null)
  await expect.poll(transcriptCount).toBe(1)
})
