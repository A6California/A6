import { expect, test } from '@playwright/test'

test('an oversized visual checkpoint only encodes successively smaller images', async ({ page }) => {
  await page.goto('/home')
  await page.waitForFunction(() => Boolean(window.__NCE_EDITOR__ && window.__canvasStore))
  await page.waitForLoadState('networkidle')
  const ids = await page.evaluate(async () => {
    const { executeEmCanvasAction } = await import('/src/services/museCanvasActionExecutor.js')
    const before = new Set(Object.keys(window.__canvasStore().shapes))
    await executeEmCanvasAction(window.__NCE_EDITOR__, 'create', { type: 'document', config: {
      x: 100, y: 100, w: 520, h: 800,
      content: '<h1>Research notes</h1>' + '<p>Evidence and implications for the family design.</p>'.repeat(10),
    } })
    const ids = Object.keys(window.__canvasStore().shapes).filter(id => !before.has(id))
    window.__canvasStore().zoomToShapes(ids)
    return ids
  })
  expect(ids).toHaveLength(1)
  await expect(page.locator(`.nce-shape[data-id="${ids[0]}"]`)).toBeVisible()
  const result = await page.evaluate(async ids => {
    const { captureShapesAsPngDataUrl } = await import('/src/canvas-engine/export/pngExporter.js')
    const encoded = []
    const original = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      encoded.push({ width: this.width, height: this.height })
      return original.apply(this, args)
    }
    try {
      // Deliberately impossible payload budget exercises every fallback scale.
      const capture = await captureShapesAsPngDataUrl(ids, { scale: 0.7, minScale: 0.45, maxChars: 1 })
      const image = new Image(); image.src = capture.dataUrl; await image.decode()
      return { encoded, scale: capture.scale, width: image.naturalWidth, height: image.naturalHeight }
    } finally { HTMLCanvasElement.prototype.toBlob = original }
  }, ids)
  expect(result.encoded.length).toBeGreaterThan(1)
  for (let i = 1; i < result.encoded.length; i++) {
    expect(result.encoded[i].width).toBeLessThan(result.encoded[i - 1].width)
    expect(result.encoded[i].height).toBeLessThan(result.encoded[i - 1].height)
  }
  expect(result.scale).toBe(0.45)
  expect(result.encoded.at(-1)).toEqual({ width: result.width, height: result.height })
})
