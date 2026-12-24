/**
 * Computed SVG graphic (renderer: 'svg') on the native canvas.
 *
 * Hand-written (or Em-written) SVG markup goes through the same computed-shape
 * path as Mermaid: buildComputedRenderPatch validates and sanitizes it, the
 * shape draws it as an <img>, and the same Source / re-render chrome edits it.
 * Unlike Mermaid, the graphic scales with its box when resized, and a lone
 * computed SVG copies as its own vector document (real paths, no <image>
 * wrapper, no padded white backdrop) so a paste into Figma stays editable.
 *
 * Route: a fresh board from /api/canvas/create (native canvas).
 */
import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

const SHAPE_ID = 'em-svg-graphic'
const VIEWBOX = '0 0 240 160'

/** A small badge: circle, path, line, rect. viewBox only, so it scales with its box. */
const BADGE_SVG = [
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${VIEWBOX}">`,
  '<rect x="8" y="8" width="224" height="144" rx="12" fill="#F5F1E8" stroke="#2A2928" stroke-width="4"/>',
  '<circle cx="70" cy="80" r="44" fill="#2A2928"/>',
  '<path d="M140 40 L210 80 L140 120 Z" fill="#C2410C" stroke="#2A2928" stroke-width="3"/>',
  '<line x1="20" y1="140" x2="220" y2="140" stroke="#2A2928" stroke-width="6"/>',
  '</svg>',
].join('')

/** Same frame, a different drawing: a blue square where the dark circle was. */
const EDITED_SVG = [
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${VIEWBOX}">`,
  '<rect x="8" y="8" width="224" height="144" rx="12" fill="#F5F1E8" stroke="#2A2928" stroke-width="4"/>',
  '<rect id="em-edited-square" x="30" y="40" width="80" height="80" fill="#1D4ED8"/>',
  '<path d="M140 40 L210 80 L140 120 Z" fill="#C2410C" stroke="#2A2928" stroke-width="3"/>',
  '</svg>',
].join('')

/** Passes the <svg>…</svg> shape check but is not well-formed XML (unclosed <g>, unquoted attr). */
const MALFORMED_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${VIEWBOX}"><g><circle cx=120 cy="80" r="40"></svg>`

async function openBoard(page, request, title) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
  })
  const board = await (await request.post('/api/canvas/create', { data: { title } })).json()
  await page.goto(board.href)
  await page.waitForSelector('.canvas-view[data-board-ready="true"]', { timeout: 20_000 })
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setSelection([])
    store.setCurrentTool?.('select')
    store.setCamera?.({ x: 0, y: 0, z: 1 })
  })
}

/** Create the computed SVG shape and render it through the real render path. */
async function addRenderedSvgGraphic(page, source = BADGE_SVG) {
  const rendered = await page.evaluate(async ({ id, source }) => {
    const { createComputedShapeData } = await import('/src/canvas-engine/computed/computedObject.js')
    const { buildComputedRenderPatch } = await import('/src/canvas-engine/computed/renderComputed.js')
    const { history, updateShapesCommand } = await import('/src/canvas-engine/core/history.js')
    const store = window.__canvasStore()
    const assignedId = store.addShape(createComputedShapeData({
      id, x: 200, y: 160, w: 300, h: 200, source, props: { renderer: 'svg' },
    }))
    const result = await buildComputedRenderPatch(window.__canvasStore().shapes[assignedId], { actor: 'user' })
    history.execute(updateShapesCommand(window.__canvasStore(), [{ id: assignedId, ...result.patch }]))
    const shape = window.__canvasStore().shapes[assignedId]
    return {
      ok: result.ok,
      id: shape.id,
      renderer: shape.props.renderer,
      w: shape.w,
      h: shape.h,
      hash: shape.props.lastGoodOutputHash,
      output: shape.props.lastGoodOutput,
      renderedRevision: shape.props.renderedRevision,
      sourceRevision: shape.props.sourceRevision,
    }
  }, { id: SHAPE_ID, source })
  expect(rendered.ok).toBe(true)
  expect(rendered).toMatchObject({ id: SHAPE_ID, renderer: 'svg' })
  expect(rendered.hash).toMatch(/^fnv1a:/)
  expect(rendered.renderedRevision).toBe(rendered.sourceRevision)
  return rendered
}

const shapeProps = (page) => page.evaluate((id) => {
  const shape = window.__canvasStore().shapes[id]
  return { w: shape.w, h: shape.h, ...shape.props }
}, SHAPE_ID)

const outputImg = (page) => page.locator(`.nce-shape[data-id="${SHAPE_ID}"] [data-testid="computed-output"]`)

/** Decoded SVG markup the <img> is currently drawing. */
const imgSvg = (page) => outputImg(page).evaluate((img) => {
  const src = img.getAttribute('src') || ''
  return decodeURIComponent(src.slice(src.indexOf(',') + 1))
})

/**
 * Pixel bounds of the drawn graphic inside the shape on screen (non-white
 * pixels), measured from a real element screenshot.
 */
async function drawnBounds(page) {
  const png = await page.locator(`.nce-shape[data-id="${SHAPE_ID}"] .nce-computed__face`).screenshot()
  return page.evaluate(async (b64) => {
    const img = new Image()
    img.src = `data:image/png;base64,${b64}`
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.naturalWidth
    c.height = img.naturalHeight
    const ctx = c.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const { data } = ctx.getImageData(0, 0, c.width, c.height)
    let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1, dark = 0
    for (let y = 0; y < c.height; y += 1) {
      for (let x = 0; x < c.width; x += 1) {
        const i = (y * c.width + x) * 4
        if (data[i] < 200 || data[i + 1] < 200 || data[i + 2] < 200) {
          dark += 1
          if (x < minX) minX = x
          if (y < minY) minY = y
          if (x > maxX) maxX = x
          if (y > maxY) maxY = y
        }
      }
    }
    return { w: maxX - minX + 1, h: maxY - minY + 1, dark, boxW: c.width, boxH: c.height }
  }, png.toString('base64'))
}

/** Capture what "Copy as SVG" writes, whichever clipboard API the export uses. */
async function captureClipboard(page) {
  await page.addInitScript(() => {
    window.__emClipboardWrites = []
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        read: async () => [],
        readText: async () => '',
        writeText: async (text) => { window.__emClipboardWrites.push({ api: 'writeText', types: { 'text/plain': String(text) } }) },
        write: async (items) => {
          for (const item of items) {
            const types = {}
            for (const type of item.types) types[type] = await (await item.getType(type)).text()
            window.__emClipboardWrites.push({ api: 'write', types })
          }
        },
      },
    })
  })
}

test.describe('computed SVG graphic', () => {
  test('renders through the canvas path and Glance captures its real pixels', async ({ page, request }) => {
    await openBoard(page, request, 'Computed SVG glance')
    const rendered = await addRenderedSvgGraphic(page)

    // Fit-to-output sizes the box to the viewBox (240x160), aspect kept.
    expect({ w: rendered.w, h: rendered.h }).toEqual({ w: 240, h: 160 })
    expect(rendered.output).toContain('<circle')
    expect(rendered.output).toContain('<path')
    await expect(outputImg(page)).toBeVisible()
    await expect(outputImg(page)).toHaveAttribute('alt', 'SVG graphic')
    await expect.poll(() => outputImg(page).evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true)

    const result = await page.evaluate(async (id) => {
      const { renderGlance } = await import('/src/canvas-engine/export/glanceRenderer.js')
      const shapes = window.__canvasStore().shapes
      const s = shapes[id]
      const crop = { x: s.x, y: s.y, w: s.w, h: s.h }
      const plan = { crop, width: s.w, height: s.h, scale: 1, shapeIds: [id], tags: [], outlined: [] }
      const live = await renderGlance(plan, { shapes })
      const img = new Image()
      img.src = live.dataUrl
      await img.decode()
      const c = document.createElement('canvas')
      c.width = s.w
      c.height = s.h
      const ctx = c.getContext('2d')
      ctx.drawImage(img, 0, 0, s.w, s.h)
      const data = ctx.getImageData(0, 0, s.w, s.h).data
      let nonWhite = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 200 || data[i + 1] < 200 || data[i + 2] < 200) nonWhite += 1
      }
      return { source: live.source, nonWhite, pngUrl: c.toDataURL('image/png') }
    }, SHAPE_ID)

    const fs = await import('node:fs/promises')
    await fs.writeFile(proofPath('computed-svg-glance.png'), Buffer.from(result.pngUrl.split(',')[1], 'base64'))

    expect(result.source).toBe('board')
    // A blank box gives 0; the dark circle, triangle, border and rule give thousands.
    expect(result.nonWhite).toBeGreaterThan(3000)
  })

  test('shows the same Source / re-render chrome and re-renders an edited source', async ({ page, request }) => {
    await openBoard(page, request, 'Computed SVG source edit')
    await addRenderedSvgGraphic(page)
    await page.evaluate((id) => window.__canvasStore().setSelection([id]), SHAPE_ID)

    const shapeEl = page.locator(`.nce-shape[data-id="${SHAPE_ID}"]`)
    const sourceChip = shapeEl.locator('[data-testid="computed-edit-source"]')
    await expect(sourceChip).toBeVisible()
    await expect(sourceChip).toContainText('Source')
    await expect(shapeEl.locator('[data-testid="computed-rerender"]')).toBeVisible()
    await expect(shapeEl.locator('[data-testid="computed-rerender"]')).toHaveAttribute('aria-label', 'Re-render')

    await sourceChip.click()
    const panel = shapeEl.locator('[data-testid="computed-source-panel"]')
    await expect(panel).toBeVisible()
    await expect(panel.locator('.nce-computed__source-title')).toHaveText('SVG')
    const sourceBox = panel.locator('[data-testid="computed-source"]')
    await expect(sourceBox).toHaveValue(BADGE_SVG)
    await expect(sourceBox).toHaveAttribute('aria-label', 'SVG source')

    const before = await shapeProps(page)
    await sourceBox.fill(EDITED_SVG)
    await panel.locator('[data-testid="computed-source-render"]').click()

    await expect.poll(async () => (await shapeProps(page)).lastGoodOutput).toContain('em-edited-square')
    const after = await shapeProps(page)
    expect(after.source).toBe(EDITED_SVG)
    expect(after.renderError ?? null).toBeNull()
    expect(after.lastGoodOutputHash).not.toBe(before.lastGoodOutputHash)
    expect(after.renderedRevision).toBe(after.sourceRevision)
    expect(after.lastGoodOutput).not.toContain('<circle')
    await expect(panel.locator('[data-testid="computed-source-error"]')).toHaveCount(0)

    // The face now draws the edited markup.
    await expect.poll(() => imgSvg(page)).toContain('em-edited-square')
    await expect.poll(() => outputImg(page).evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true)
    await shapeEl.screenshot({ path: proofPath('computed-svg-source-edited.png') })
  })

  test('malformed XML shows an error and keeps the last good graphic', async ({ page, request }) => {
    await openBoard(page, request, 'Computed SVG malformed')
    const rendered = await addRenderedSvgGraphic(page)
    await page.evaluate((id) => window.__canvasStore().setSelection([id]), SHAPE_ID)

    const shapeEl = page.locator(`.nce-shape[data-id="${SHAPE_ID}"]`)
    await shapeEl.locator('[data-testid="computed-edit-source"]').click()
    const panel = shapeEl.locator('[data-testid="computed-source-panel"]')
    await expect(panel).toBeVisible()
    const goodImgSvg = await imgSvg(page)

    await panel.locator('[data-testid="computed-source"]').fill(MALFORMED_SVG)
    await panel.locator('[data-testid="computed-source-render"]').click()

    const error = panel.locator('[data-testid="computed-source-error"]')
    await expect(error).toBeVisible()
    await expect(error).toContainText(/SVG source syntax error/i)
    await expect(panel.locator('[data-testid="computed-provenance"]')).toHaveText('Couldn’t render')

    const after = await shapeProps(page)
    expect(after.source).toBe(MALFORMED_SVG)
    expect(String(after.renderError)).toMatch(/syntax error/i)
    expect(after.lastGoodOutput).toBe(rendered.output)
    expect(after.lastGoodOutputHash).toBe(rendered.hash)

    // The face keeps drawing the last good graphic.
    await expect(outputImg(page)).toBeVisible()
    expect(await imgSvg(page)).toBe(goodImgSvg)
    expect((await drawnBounds(page)).dark).toBeGreaterThan(3000)

    // Closing the panel leaves the on-canvas error badge in place of the panel error.
    await panel.locator('[data-testid="computed-source-close"]').click()
    await expect(panel).toHaveCount(0)
    await expect(shapeEl.locator('[data-testid="computed-error"]')).toBeVisible()
    await expect(outputImg(page)).toBeVisible()
    await shapeEl.screenshot({ path: proofPath('computed-svg-malformed-kept.png') })
  })

  test('scales proportionally with the box when resized', async ({ page, request }) => {
    await openBoard(page, request, 'Computed SVG resize')
    await addRenderedSvgGraphic(page)
    await expect.poll(() => outputImg(page).evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true)

    const small = await drawnBounds(page)
    const smallImg = await outputImg(page).boundingBox()
    expect(Math.round(smallImg.width)).toBe(240)
    expect(Math.round(smallImg.height)).toBe(160)

    // Double the box, same aspect.
    await page.evaluate((id) => {
      window.__canvasStore().updateShape(id, { w: 480, h: 320 })
    }, SHAPE_ID)
    await expect.poll(async () => Math.round((await outputImg(page).boundingBox()).width)).toBe(480)
    const bigImg = await outputImg(page).boundingBox()
    expect(Math.round(bigImg.height)).toBe(320)
    // object-fit: contain, so the graphic itself fills the box rather than sitting at natural size.
    expect(await outputImg(page).evaluate((img) => getComputedStyle(img).objectFit)).toBe('contain')

    const big = await drawnBounds(page)
    await page.locator(`.nce-shape[data-id="${SHAPE_ID}"]`).screenshot({ path: proofPath('computed-svg-resized.png') })
    // The drawn graphic doubles in both directions (within anti-aliasing).
    expect(big.w / small.w).toBeGreaterThan(1.9)
    expect(big.w / small.w).toBeLessThan(2.1)
    expect(big.h / small.h).toBeGreaterThan(1.9)
    expect(big.h / small.h).toBeLessThan(2.1)
    // Area grows ~4x: it scaled, not cropped or padded.
    expect(big.dark / small.dark).toBeGreaterThan(3.5)
    // It fills the box (border rect sits 8/240 in from each edge).
    expect(big.w / big.boxW).toBeGreaterThan(0.9)
    expect(big.h / big.boxH).toBeGreaterThan(0.9)
  })

  test('right-click Copy as SVG writes the graphic as direct vectors at the resized size', async ({ page, request }) => {
    await captureClipboard(page)
    await openBoard(page, request, 'Computed SVG copy')
    await addRenderedSvgGraphic(page)
    await page.evaluate((id) => {
      window.__canvasStore().updateShape(id, { w: 360, h: 240 })
      window.__canvasStore().setSelection([])
    }, SHAPE_ID)
    await expect.poll(async () => Math.round((await outputImg(page).boundingBox()).width)).toBe(360)

    await page.locator(`.nce-shape[data-id="${SHAPE_ID}"]`).click({ button: 'right', position: { x: 180, y: 120 } })
    const menu = page.locator('.nce-context-menu')
    await expect(menu).toBeVisible()
    await menu.getByRole('button', { name: 'Copy as SVG' }).click()

    await expect.poll(() => page.evaluate(() => window.__emClipboardWrites.length)).toBeGreaterThan(0)
    const writes = await page.evaluate(() => window.__emClipboardWrites)
    const last = writes[writes.length - 1]
    const svg = last.types['text/plain']
    if (last.types['text/html']) expect(last.types['text/html']).toBe(svg)

    // Standalone vector document.
    expect(svg.startsWith('<svg')).toBe(true)
    expect(svg.trim().endsWith('</svg>')).toBe(true)
    const root = svg.match(/^<svg\b[^>]*>/)[0]
    expect(root).toContain('xmlns="http://www.w3.org/2000/svg"')
    expect(root).toContain('width="360"')
    expect(root).toContain('height="240"')
    expect(root).toContain(`viewBox="${VIEWBOX}"`)

    // The real primitives, not a picture of them.
    expect(svg).toContain('<circle cx="70" cy="80" r="44"')
    expect(svg).toContain('<path d="M140 40 L210 80 L140 120 Z"')
    expect(svg).toContain('<line x1="20" y1="140" x2="220" y2="140"')
    expect(svg).not.toMatch(/<image\b/i)
    expect(svg).not.toContain('data:image/svg+xml')
    // No padded white backdrop: the only <rect> is the badge's own border.
    const rects = svg.match(/<rect\b[^>]*>/g) || []
    expect(rects).toHaveLength(1)
    expect(rects[0]).toContain('fill="#F5F1E8"')
    expect(svg).not.toMatch(/<rect\b[^>]*fill="(?:#fff|#ffffff|white)"/i)
    // Exactly one root <svg> (not the multi-shape export wrapping a nested one).
    expect(svg.match(/<svg\b/g)).toHaveLength(1)

    // It parses as well-formed SVG XML with the expected root.
    const parsed = await page.evaluate((markup) => {
      const doc = new DOMParser().parseFromString(markup, 'image/svg+xml')
      return {
        error: Boolean(doc.getElementsByTagName('parsererror')[0]),
        root: doc.documentElement.localName,
        ns: doc.documentElement.namespaceURI,
        circles: doc.getElementsByTagName('circle').length,
        paths: doc.getElementsByTagName('path').length,
        lines: doc.getElementsByTagName('line').length,
      }
    }, svg)
    expect(parsed).toEqual({ error: false, root: 'svg', ns: 'http://www.w3.org/2000/svg', circles: 1, paths: 1, lines: 1 })
    await expect(menu).toHaveCount(0)
  })
})
