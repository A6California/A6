/**
 * Canvas Cmd+C must not overwrite a document text selection
 * (e.g. Em `.chat-markdown`) with `__a6_shapes__` JSON, and note editors
 * must never insert that envelope as literal text.
 *
 * Uses the DEV-only /canvas-bench route with a shared page.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const CHAT_PROSE = 'Em said: ship the clipboard fix before beta'

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForTimeout(800)
})

test.afterAll(async () => {
  await page?.close()
})

async function resetCanvas() {
  await page.evaluate(() => {
    window.__resetCanvas?.()
    document.querySelectorAll('.chat-markdown[data-a6-clipboard-poison-probe]').forEach((el) => el.remove())
    window.__clipboardWrites = []
  })
  await page.waitForTimeout(200)
}

async function focusCanvas() {
  const canvas = page.locator('.nce-root')
  await canvas.click({ position: { x: 80, y: 80 } })
  await page.keyboard.press('Escape')
}

/** Record every writeText call so overwrite-after-browser-copy is visible. */
async function installClipboardWriteRecorder() {
  await page.evaluate(() => {
    window.__clipboardWrites = []
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        read: async () => { throw new Error('clipboard.read unavailable in test') },
        readText: async () => window.__testClipboardText ?? '',
        writeText: async (textToWrite) => {
          window.__clipboardWrites.push(String(textToWrite ?? ''))
          window.__testLastClipboardWrite = textToWrite
        },
      },
    })
  })
}

test('Cmd+C with external chat-markdown selection does not write __a6_shapes__', async () => {
  await resetCanvas()
  await installClipboardWriteRecorder()
  await focusCanvas()

  await page.evaluate((prose) => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.addShape({
      id: 'poison-note',
      type: 'note',
      x: 120,
      y: 120,
      w: 160,
      h: 100,
      props: { content: 'Selected note' },
    })
    store.setSelection(['poison-note'])

    const probe = document.createElement('div')
    probe.className = 'chat-markdown'
    probe.setAttribute('data-a6-clipboard-poison-probe', '1')
    probe.textContent = prose
    probe.style.cssText = 'position:fixed;left:8px;top:8px;z-index:99999;background:#fff;padding:8px;'
    document.body.appendChild(probe)

    const range = document.createRange()
    range.selectNodeContents(probe)
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
  }, CHAT_PROSE)

  await page.keyboard.press('Control+C')
  await page.waitForTimeout(150)

  const writes = await page.evaluate(() => window.__clipboardWrites || [])
  expect(writes.some((t) => t.includes('__a6_shapes__'))).toBe(false)
})

test('Cmd+C with shape selected and no DOM text selection still writes __a6_shapes__ and pastes duplicate', async () => {
  await resetCanvas()
  await installClipboardWriteRecorder()
  await focusCanvas()

  await page.evaluate(() => {
    window.getSelection()?.removeAllRanges()
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.addShape({
      id: 'copy-note',
      type: 'note',
      x: 100,
      y: 100,
      w: 140,
      h: 90,
      props: { content: 'Duplicate me' },
    })
    store.setSelection(['copy-note'])
  })

  await page.keyboard.press('Control+C')
  await page.waitForTimeout(100)

  const writes = await page.evaluate(() => window.__clipboardWrites || [])
  expect(writes.some((t) => t.includes('__a6_shapes__'))).toBe(true)

  await page.keyboard.press('Control+V')
  await page.waitForTimeout(250)

  const result = await page.evaluate(() => {
    const store = window.__canvasStore()
    const notes = Object.values(store.shapes).filter(
      (s) => s.type === 'note' && s.props?.content === 'Duplicate me'
    )
    return {
      noteCount: notes.length,
      selectedIds: [...store.selectedIds],
    }
  })

  expect(result.noteCount).toBe(2)
  expect(result.selectedIds).toHaveLength(1)
  expect(result.selectedIds[0]).not.toBe('copy-note')
})

test('pasting __a6_shapes__ envelope into a note editor does not insert raw JSON', async () => {
  await resetCanvas()
  await focusCanvas()

  const envelope = JSON.stringify({
    __a6_shapes__: [{
      id: 'note-UPH4A3Wz18',
      type: 'note',
      pageId: 'page-1',
      props: { content: 'should not appear as JSON' },
    }],
  })

  await page.evaluate((payload) => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.addShape({
      id: 'paste-target',
      type: 'note',
      x: 200,
      y: 180,
      w: 220,
      h: 140,
      props: { content: 'safe seed' },
    })
    store.setSelection(['paste-target'])
    store.setEditingId('paste-target')
    window.__testClipboardText = payload
  }, envelope)

  await page.locator('.nce-shape--editing .ProseMirror').waitFor({ state: 'visible', timeout: 5000 })
  await page.locator('.nce-shape--editing .ProseMirror').click()

  await page.evaluate((payload) => {
    const el = document.querySelector('.nce-shape--editing .ProseMirror')
    el.focus()
    const dt = new DataTransfer()
    dt.setData('text/plain', payload)
    el.dispatchEvent(new ClipboardEvent('paste', {
      clipboardData: dt,
      bubbles: true,
      cancelable: true,
    }))
  }, envelope)

  await page.waitForTimeout(300)

  const content = await page.evaluate(() => {
    return window.__canvasStore().shapes['paste-target']?.props?.content || ''
  })

  expect(content).not.toContain('__a6_shapes__')
  expect(content).not.toContain('note-UPH4A3Wz18')
  expect(content).not.toContain(envelope)
})
