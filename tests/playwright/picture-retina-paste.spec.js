/**
 * Regression test for A6-627 (`flow-media-in`): pasting a 2880×1800 Mac Retina
 * screenshot onto the board must keep its full 2880×1800 natural resolution —
 * never silently downscaled to 1440px or ~600px during local import/upload.
 *
 * Uses an opaque, high-entropy 2880×1800 PNG (>1.5 MB) so it crosses the old
 * hosted-sync 1.5 MB / 2200 px compression threshold that caused the downscale
 * regression, then verifies:
 *   1. The pasted shape keeps `naturalW === 2880`, `naturalH === 1800` after
 *      uploading and swapping to `a6-asset://<hash>`.
 *   2. The painted `<img>` in the live DOM renders the full 2880×1800 bitmap.
 *   3. The saved board JSON and saved PNG asset on disk (IHDR header) are both
 *      2880×1800.
 *   4. Reloading and opening the board in a fresh browser context still render
 *      and report 2880×1800.
 *
 * Route: /project/<board> (real app board saved to the isolated test vault).
 */
import { readdir, readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'

const VAULT = process.env.A6_TEST_VAULT || './tmp-vault'
const RETINA_W = 2880
const RETINA_H = 1800
const OLD_SYNC_BINARY_CAP = 1.5 * 1024 * 1024

// Run at 2x DPR (Mac Retina) so any accidental division by devicePixelRatio
// (2880 → 1440) is caught alongside byte-size compression regressions.
test.use({ deviceScaleFactor: 2 })

const boardFile = (slug) => `${VAULT}/canvases/projects/${slug}.json`

const ready = (page) => page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })

async function openBoard(page, slug) {
  await page.addInitScript(installRetinaScreenshotHelper)
  await page.goto(`/project/${slug}`)
  await ready(page)
  await page.waitForFunction(() => Boolean(window.__canvasStore))
}

/**
 * Generates an opaque 2880×1800 PNG with deterministic high-entropy pixels in
 * the top band so the encoded PNG exceeds 1.5 MB (like a real Retina desktop
 * screenshot) and would trip any regression to the old 1.5 MB downscale path.
 */
function installRetinaScreenshotHelper() {
  window.__makeRetinaScreenshotPng = (w, h) => {
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#f5f4f0'
    ctx.fillRect(0, 0, w, h)
    ctx.fillStyle = '#1d1d1f'
    ctx.fillRect(0, Math.round(h * 0.6), w, Math.round(h * 0.15))

    const bandH = Math.min(h, 600)
    const imageData = ctx.createImageData(w, bandH)
    const pixels = new Uint32Array(imageData.data.buffer)
    let seed = 0x1a6c0627
    for (let i = 0; i < pixels.length; i++) {
      seed ^= seed << 13
      seed ^= seed >>> 17
      seed ^= seed << 5
      // Opaque RGBA pixel (little-endian 0xAABBGGRR with alpha = 0xff).
      pixels[i] = (seed | 0xff000000) >>> 0
    }
    ctx.putImageData(imageData, 0, 0)

    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('toBlob failed'))), 'image/png')
    })
  }
}

const imagesOn = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes)
  .filter((shape) => shape.type === 'image')
  .map((shape) => ({
    id: shape.id,
    w: shape.w,
    h: shape.h,
    src: shape.props?.src,
    naturalW: shape.props?.naturalW,
    naturalH: shape.props?.naturalH,
  })))

/** Parse PNG IHDR width/height directly from the saved vault file bytes. */
function readPngDimensions(bytes) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  expect(bytes.subarray(0, 8).equals(sig), 'vault asset is a valid PNG').toBe(true)
  expect(bytes.subarray(12, 16).toString('ascii'), 'PNG starts with IHDR chunk').toBe('IHDR')
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  }
}

async function expectAssetPaintedAtSize(page, id, expectedW, expectedH) {
  const face = page.locator(`[data-id="${id}"] .nce-image[data-nce-image-ready="1"][data-nce-image-paint="asset"]`)
  await expect(face).toBeVisible({ timeout: 20_000 })
  await expect.poll(async () => face.locator('img').first().evaluate((img) => ({
    w: img.naturalWidth,
    h: img.naturalHeight,
  })), { timeout: 15_000 }).toEqual({ w: expectedW, h: expectedH })
}

async function expectSavedRetinaAssetInVault(slug, expectedW, expectedH) {
  let savedShape = null
  await expect.poll(async () => {
    try {
      const board = JSON.parse(await readFile(boardFile(slug), 'utf8'))
      const pictures = Object.values(board.shapes || {}).filter((s) => s.type === 'image')
      const shape = pictures.length === 1 ? pictures[0] : null
      const src = shape?.props?.src
      if (typeof src === 'string' && src.startsWith('a6-asset://')) {
        savedShape = shape
        return src.slice('a6-asset://'.length)
      }
      return null
    } catch {
      return null
    }
  }, { message: 'board JSON saves the pasted Retina image as an a6-asset:// ref', timeout: 20_000 }).not.toBeNull()

  expect(savedShape.props.naturalW).toBe(expectedW)
  expect(savedShape.props.naturalH).toBe(expectedH)

  const hash = savedShape.props.src.slice('a6-asset://'.length)
  const assetFiles = (await readdir(`${VAULT}/assets`)).filter((name) => name.startsWith(`${hash}.`))
  expect(assetFiles, 'saved vault asset file exists').toHaveLength(1)

  const bytes = await readFile(`${VAULT}/assets/${assetFiles[0]}`)
  expect(bytes.length, 'saved Retina PNG was not aggressively re-compressed').toBeGreaterThan(OLD_SYNC_BINARY_CAP)
  expect(readPngDimensions(bytes)).toEqual({ width: expectedW, height: expectedH })
  return hash
}

test('Pasting a 2880x1800 Retina screenshot preserves full naturalW and naturalH', async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL })

  const slug = `picture-retina-paste-${Date.now()}`
  await openBoard(page, slug)
  expect(await page.evaluate(() => window.devicePixelRatio)).toBe(2)
  expect(await imagesOn(page)).toEqual([])

  // Put a realistic >1.5 MB opaque 2880×1800 Retina PNG on the clipboard.
  const clipboardBytes = await page.evaluate(async ({ w, h }) => {
    const blob = await window.__makeRetinaScreenshotPng(w, h)
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    return blob.size
  }, { w: RETINA_W, h: RETINA_H })
  expect(clipboardBytes, 'fixture PNG exceeds old 1.5 MB sync budget').toBeGreaterThan(OLD_SYNC_BINARY_CAP)

  // Focus the canvas and paste with Cmd/Ctrl+V.
  const view = page.locator('.nce-view')
  const box = await view.boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await page.keyboard.press('ControlOrMeta+v')

  // Wait for upload to complete and swap props.src to the durable vault asset ref.
  await expect.poll(async () => {
    const [img] = await imagesOn(page)
    return typeof img?.src === 'string' && img.src.startsWith('a6-asset://')
  }, { message: 'pasted Retina screenshot finishes uploading to a6-asset://', timeout: 25_000 }).toBe(true)

  const [pasted] = await imagesOn(page)
  expect(pasted.naturalW, 'canvas shape preserves full 2880 naturalW').toBe(RETINA_W)
  expect(pasted.naturalH, 'canvas shape preserves full 1800 naturalH').toBe(RETINA_H)
  expect(pasted.w, 'initial frame still fits DEFAULT_IMAGE_PLACE_MAX without losing naturalW').toBeLessThanOrEqual(600)

  // Verify the live painted vault asset renders at full 2880×1800 natural pixels.
  await expectAssetPaintedAtSize(page, pasted.id, RETINA_W, RETINA_H)

  // Verify board JSON and vault PNG file bytes on disk both keep 2880×1800.
  const hash = await expectSavedRetinaAssetInVault(slug, RETINA_W, RETINA_H)
  expect(pasted.src).toBe(`a6-asset://${hash}`)

  // Reload the page and verify full 2880×1800 survives reload.
  await page.reload()
  await ready(page)
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await expect.poll(async () => (await imagesOn(page)).length, { timeout: 15_000 }).toBe(1)
  const [reloaded] = await imagesOn(page)
  expect(reloaded.src).toBe(`a6-asset://${hash}`)
  expect([reloaded.naturalW, reloaded.naturalH]).toEqual([RETINA_W, RETINA_H])
  await expectAssetPaintedAtSize(page, reloaded.id, RETINA_W, RETINA_H)

  // Open in a completely fresh browser context (no cache or IndexedDB) and verify again.
  const freshContext = await browser.newContext({ deviceScaleFactor: 2 })
  try {
    const freshPage = await freshContext.newPage()
    await openBoard(freshPage, slug)
    await expect.poll(async () => (await imagesOn(freshPage)).length, { timeout: 15_000 }).toBe(1)
    const [fresh] = await imagesOn(freshPage)
    expect(fresh.src).toBe(`a6-asset://${hash}`)
    expect([fresh.naturalW, fresh.naturalH]).toEqual([RETINA_W, RETINA_H])
    await expectAssetPaintedAtSize(freshPage, fresh.id, RETINA_W, RETINA_H)
  } finally {
    await freshContext.close()
  }
})
