/**
 * Native Canvas — clipboard paste regression tests.
 *
 * Uses the DEV-only /canvas-bench route with a shared page.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

const EM_TEXT = 'Em answer line one\nEm answer line two'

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
    document.querySelectorAll('.nce-export-toast').forEach((el) => el.remove())
  })
  await page.waitForTimeout(200)
}

async function focusCanvas() {
  const canvas = page.locator('.nce-root')
  await canvas.click({ position: { x: 80, y: 80 } })
  await page.keyboard.press('Escape')
}

async function installShapeClipboardFallback() {
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        read: async () => { throw new Error('clipboard.read unavailable in test') },
        readText: async () => { throw new Error('clipboard.readText unavailable in test') },
        writeText: async (textToWrite) => { window.__testLastClipboardWrite = textToWrite },
      },
    })
  })
}

test('plain clipboard text pastes as a text shape instead of stale shape metadata', async () => {
  await resetCanvas()
  await focusCanvas()

  const initialShapeCount = await page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)

  await page.evaluate((text) => {
    window.__canvasStore().setSelection(['bench-text-1'])
    window.__testClipboardText = text
    window.__testClipboardItems = [{
      types: ['text/plain'],
      getType: async (type) => {
        if (type !== 'text/plain') throw new Error(`Unexpected clipboard type: ${type}`)
        return new Blob([text], { type: 'text/plain' })
      },
    }]
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        read: async () => window.__testClipboardItems,
        readText: async () => window.__testClipboardText,
        writeText: async (textToWrite) => { window.__testLastClipboardWrite = textToWrite },
      },
    })
  }, EM_TEXT)

  await page.keyboard.press('Control+C')
  await page.waitForTimeout(100)

  await page.evaluate((text) => {
    window.__testClipboardText = text
    window.__testClipboardItems = [{
      types: ['text/plain'],
      getType: async () => new Blob([text], { type: 'text/plain' }),
    }]
  }, EM_TEXT)

  await page.keyboard.press('Control+V')
  await page.waitForTimeout(300)

  const result = await page.evaluate((text) => {
    const shapes = Object.values(window.__canvasStore().shapes)
    const pastedTextShapes = shapes.filter(shape =>
      shape.type === 'text' && shape.props?.content === text
    )
    return {
      total: shapes.length,
      pastedTextCount: pastedTextShapes.length,
      selectedIds: Array.from(window.__canvasStore().selectedIds),
      duplicatedBenchTextCount: shapes.filter(shape =>
        shape.type === 'text' && shape.props?.content === 'A6 Canvas Engine'
      ).length,
    }
  }, EM_TEXT)

  expect(result.total).toBe(initialShapeCount + 1)
  expect(result.pastedTextCount).toBe(1)
  expect(result.duplicatedBenchTextCount).toBe(1)
  expect(result.selectedIds).toHaveLength(1)
})

test('shape paste preserves offscreen coordinates and gently moves camera toward selection', async () => {
  await resetCanvas()
  await installShapeClipboardFallback()
  await focusCanvas()

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'copy-source',
      type: 'note',
      x: 100,
      y: 100,
      w: 120,
      h: 90,
      props: { content: 'Copy me' },
    })
    store.setSelection(['copy-source'])
  })

  await page.keyboard.press('Control+C')
  await page.evaluate(() => window.__canvasStore().setCamera({ x: -2000, y: -2000, z: 1 }))
  await page.keyboard.press('Control+V')

  await expect(page.locator('.nce-export-toast')).toContainText('Pasted item outside view')

  await expect.poll(async () => page.evaluate(() => {
    const store = window.__canvasStore()
    const selectedIds = [...store.selectedIds]
    const pasted = selectedIds.map(id => store.shapes[id]).find(shape => shape?.id !== 'copy-source')
    if (!pasted) return false
    const viewport = store.getViewport(window.innerWidth, window.innerHeight)
    const center = { x: pasted.x + pasted.w / 2, y: pasted.y + pasted.h / 2 }
    return (
      center.x >= viewport.x &&
      center.x <= viewport.x + viewport.w &&
      center.y >= viewport.y &&
      center.y <= viewport.y + viewport.h
    )
  }), { timeout: 2000 }).toBe(true)

  const result = await page.evaluate(() => {
    const store = window.__canvasStore()
    const selectedIds = [...store.selectedIds]
    const pasted = selectedIds.map(id => store.shapes[id]).find(shape => shape?.id !== 'copy-source')
    const viewport = store.getViewport(window.innerWidth, window.innerHeight)
    const center = { x: pasted.x + pasted.w / 2, y: pasted.y + pasted.h / 2 }
    return {
      pasted: { x: pasted.x, y: pasted.y },
      selectedCount: selectedIds.length,
      centerInViewport:
        center.x >= viewport.x &&
        center.x <= viewport.x + viewport.w &&
        center.y >= viewport.y &&
        center.y <= viewport.y + viewport.h,
      zoom: store.camera.z,
    }
  })

  expect(result.pasted).toEqual({ x: 124, y: 124 })
  expect(result.selectedCount).toBe(1)
  expect(result.centerInViewport).toBe(true)
  expect(result.zoom).toBe(1)
})

test('visible shape paste keeps staircase behavior without moving camera or showing toast', async () => {
  await resetCanvas()
  await installShapeClipboardFallback()
  await focusCanvas()

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'visible-copy-source',
      type: 'note',
      x: 100,
      y: 100,
      w: 120,
      h: 90,
      props: { content: 'Copy me nearby' },
    })
    store.setSelection(['visible-copy-source'])
  })

  await page.keyboard.press('Control+C')
  const beforeCamera = await page.evaluate(() => ({ ...window.__canvasStore().camera }))
  await page.keyboard.press('Control+V')
  await page.waitForTimeout(150)

  const result = await page.evaluate(() => {
    const store = window.__canvasStore()
    const selectedIds = [...store.selectedIds]
    const pasted = selectedIds.map(id => store.shapes[id]).find(shape => shape?.id !== 'visible-copy-source')
    return {
      camera: store.camera,
      pasted: pasted ? { x: pasted.x, y: pasted.y } : null,
      toastText: document.querySelector('.nce-export-toast')?.textContent ?? '',
    }
  })

  expect(result.pasted).toEqual({ x: 124, y: 124 })
  expect(result.camera).toEqual(beforeCamera)
  expect(result.toastText).toBe('')
})

test('large offscreen paste zooms out enough to show the pasted selection', async () => {
  await resetCanvas()
  await installShapeClipboardFallback()
  await focusCanvas()

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'large-copy-source',
      type: 'frame',
      x: 100,
      y: 100,
      w: 1800,
      h: 1100,
      props: { title: 'Large paste' },
    })
    store.setSelection(['large-copy-source'])
  })

  await page.keyboard.press('Control+C')
  await page.evaluate(() => window.__canvasStore().setCamera({ x: -3000, y: -3000, z: 1 }))
  await page.keyboard.press('Control+V')

  await expect(page.locator('.nce-export-toast')).toContainText('Pasted item outside view')

  await expect.poll(async () => page.evaluate(() => {
    const store = window.__canvasStore()
    return store.getViewport(window.innerWidth, window.innerHeight).w
  }), { timeout: 2000 }).toBeGreaterThan(1800)

  const result = await page.evaluate(() => {
    const store = window.__canvasStore()
    const pasted = [...store.selectedIds].map(id => store.shapes[id]).find(shape => shape?.id !== 'large-copy-source')
    const viewport = store.getViewport(window.innerWidth, window.innerHeight)
    return {
      pasted: { x: pasted.x, y: pasted.y, w: pasted.w, h: pasted.h },
      viewport,
      zoom: store.camera.z,
    }
  })

  expect(result.pasted).toEqual({ x: 124, y: 124, w: 1800, h: 1100 })
  expect(result.zoom).toBeLessThan(1)
  expect(result.viewport.w).toBeGreaterThan(1800)
})
