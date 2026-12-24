import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { FIXTURE_PATH } from '../../test/fixtures/screenshot-fixture.js'
import { autoGlanceRequest, planGlance, GLANCE_MAX_EDGE } from '../../shared/boardGlance.js'
import { buildBoardIndex } from '../../shared/boardIndex.js'
import { buildStoreState } from '../../src/runtime/store-state.js'

/**
 * Em's glance on a real canvas: notes placed through the client's action
 * executor, a circle drawn with the pen, then a scripted `board_glance`
 * request. The browser draws the plan and posts the image back through
 * /api/muse/action-result, as in a live turn. Stream is scripted.
 */

const SHOTS = process.env.A6_PROOF_DIR || 'test-results'

async function scriptEm(page) {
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
      window.__emTurns.push({
        push(event) { controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)) },
        end() { controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close() },
      })
      return Promise.resolve(new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    }
  })
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await page.route((url) => url.pathname === '/api/muse/task', (route) => route.fulfill({ json: { task: null } }))
}

// Image-pixel point inside the tag circle of the first tag whose key text starts with `kind`,
// mirroring glanceRenderer: circle at the shape's top-left minus 2px, clamped into the crop, radius 11px.
function tagPoint(plan, kind) {
  const tag = plan.tags.find((t) => t.text.startsWith(kind))
  const unit = 1 / plan.scale
  const r = 11 * unit
  const { crop } = plan
  const cx = Math.min(Math.max(tag.x - 2 * unit, crop.x + r + unit), crop.x + crop.w - r - unit)
  const cy = Math.min(Math.max(tag.y - 2 * unit, crop.y + r + unit), crop.y + crop.h - r - unit)
  // 7px below centre: inside the filled circle, clear of the white digit.
  return { x: (cx - crop.x) * plan.scale, y: (cy - crop.y) * plan.scale + 7 }
}

const push = (page, event) => page.evaluate((e) => window.__emTurns.at(-1).push(e), event)
const liveShapes = (page) => page.evaluate(() => Object.values(window.__canvasStore().shapes))

test('the browser draws a glance with tags, outline and key on a real canvas', async ({ page }) => {
  await scriptEm(page)
  const results = []
  await page.route('**/api/muse/action-result', async (route) => {
    results.push(route.request().postDataJSON())
    await route.fulfill({ json: { ok: true } })
  })
  // A board of its own, not the shared home board: other specs change what is on home
  // while this one draws. Ready means the board's saved copy has loaded.
  await page.goto(`/project/glance-canvas-${Date.now()}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await input.fill('place two notes')
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(1)
  // A new board may start with something on it (e.g. a welcome note), so count what this test adds.
  const count = async (type) => (await liveShapes(page)).filter((s) => s.type === type).length
  const baseNotes = await count('note')
  const beforeIds = new Set((await liveShapes(page)).map((s) => s.id))
  const baseDraws = await count('draw')
  await push(page, { type: 'action_request', actionId: 'c1', actionType: 'create', params: { type: 'note', config: { content: 'Trip to Lisbon', x: 200, y: 200, w: 220, h: 140 } } })
  await push(page, { type: 'action_request', actionId: 'c2', actionType: 'create', params: { type: 'note', config: { content: 'Budget', x: 520, y: 200, w: 220, h: 140 } } })
  await expect.poll(() => count('note')).toBe(baseNotes + 2)
  const before = buildBoardIndex(buildStoreState({ shapes: await liveShapes(page) }))

  // Circle the Trip note with the pen.
  const ours = (await liveShapes(page)).filter((s) => s.type === 'note' && !beforeIds.has(s.id))
  const trip = ours.find((s) => s.props?.content === 'Trip to Lisbon')
  expect(trip).toBeTruthy()
  const cam = await page.evaluate(() => window.__canvasStore().camera)
  const root = await page.locator('.nce-root').boundingBox()
  const toScreen = (x, y) => ({ x: root.x + (x + cam.x) * cam.z, y: root.y + (y + cam.y) * cam.z })
  await page.getByTestId('native-toolbar-ink').click()
  const cx = trip.x + trip.w / 2
  const cy = trip.y + trip.h / 2
  const start = toScreen(cx + trip.w * 0.75, cy)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  for (let i = 1; i <= 40; i += 1) {
    const a = (i / 40) * Math.PI * 2
    const p = toScreen(cx + Math.cos(a) * trip.w * 0.75, cy + Math.sin(a) * trip.h * 0.85)
    await page.mouse.move(p.x, p.y)
  }
  await page.mouse.up()
  await expect.poll(() => count('draw')).toBe(baseDraws + 1)

  const after = buildBoardIndex(buildStoreState({ shapes: await liveShapes(page) }))
  const { ok, plan } = planGlance({ target: 'changes', previous: before, current: after })
  expect(ok).toBe(true)
  const started = results.length
  await push(page, { type: 'action_request', actionId: 'g1', actionType: 'board_glance', params: { plan } })
  await expect.poll(() => results.length).toBeGreaterThan(started)
  const { result } = results.find((r) => r.actionId === 'g1')
  expect(result.dataUrl).toMatch(/^data:image\/(webp|png);base64,/)
  expect(Math.max(result.width, result.height)).toBeLessThanOrEqual(GLANCE_MAX_EDGE)
  expect(result.bytes).toBeLessThan(200_000)

  // Look at the pixels: accent outline and white tag digits on accent circles are there.
  const pixels = await page.evaluate(async ({ dataUrl, tag }) => {
    const img = new Image()
    img.src = dataUrl
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.naturalWidth
    c.height = img.naturalHeight
    const ctx = c.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const data = ctx.getImageData(0, 0, c.width, c.height).data
    let accent = 0
    let white = 0
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]]
      if (r > 190 && g < 90 && b > 80 && b < 160) accent += 1
      if (r > 245 && g > 245 && b > 245) white += 1
    }
    const at = ctx.getImageData(Math.round(tag.x), Math.round(tag.y), 1, 1).data
    return { w: c.width, h: c.height, accent, whiteShare: white / (c.width * c.height), tagPixel: [...at] }
  }, { dataUrl: result.dataUrl, tag: tagPoint(plan, 'drawing') })
  expect(pixels.w).toBe(plan.width)
  // The drawing's tag is an accent-filled circle (#E0217A).
  const [tr, tg, tb] = pixels.tagPixel
  expect(tr).toBeGreaterThan(190)
  expect(tg).toBeLessThan(90)
  expect(tb).toBeGreaterThan(80)
  expect(tb).toBeLessThan(160)
  expect(pixels.accent).toBeGreaterThan(400)
  expect(pixels.whiteShare).toBeGreaterThan(0.4)
  expect(plan.key).toContain('= drawing (added)')
  expect(plan.key).toContain('= note "Trip to Lisbon"')

  const buf = Buffer.from(result.dataUrl.split(',')[1], 'base64')
  const ext = result.mime === 'image/webp' ? 'webp' : 'png'
  const fs = await import('node:fs/promises')
  await fs.writeFile(join(SHOTS, `em-glance-canvas.${ext}`), buf)
  await fs.writeFile(join(SHOTS, 'em-glance-canvas.key.txt'), `${plan.key}\n`)
  console.log(`glance ${result.width}×${result.height} ${result.mime} ${result.bytes} bytes in ${result.ms} ms`)
  await page.evaluate(() => { const t = window.__emTurns.at(-1); t.push({ type: 'done', toolsUsed: [] }); t.end() })
})

test('a pasted vault image shows in the glance with its text, not as a grey box', async ({ page }) => {
  await scriptEm(page)
  const results = []
  await page.route('**/api/muse/action-result', async (route) => {
    results.push(route.request().postDataJSON())
    await route.fulfill({ json: { ok: true } })
  })
  await page.goto('/home')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })

  // Store the screenshot the way paste does: upload, then an a6-asset:// src.
  const png = await readFile(FIXTURE_PATH)
  const upload = await page.request.post('/api/images/upload', {
    data: { fileData: `data:image/png;base64,${png.toString('base64')}`, mimeType: 'image/png' },
  })
  const { href } = await upload.json()
  expect(href).toMatch(/^a6-asset:\/\//)

  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await input.fill('what does this say?')
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBe(1)
  const before = buildBoardIndex(buildStoreState({ shapes: await liveShapes(page) }))
  await push(page, { type: 'action_request', actionId: 'p1', actionType: 'create', params: { type: 'image', config: { src: href, x: 200, y: 200, w: 600, h: 380 } } })
  await expect.poll(async () => (await liveShapes(page)).some((s) => s.type === 'image' && s.props?.src === href)).toBe(true)
  const image = (await liveShapes(page)).find((s) => s.type === 'image' && s.props?.src === href)

  const after = buildBoardIndex(buildStoreState({ shapes: await liveShapes(page) }))
  const { ok, plan } = planGlance({ target: 'changes', previous: before, current: after })
  expect(ok).toBe(true)
  await push(page, { type: 'action_request', actionId: 'g2', actionType: 'board_glance', params: { plan } })
  await expect.poll(() => results.some((r) => r.actionId === 'g2')).toBe(true)
  const { result } = results.find((r) => r.actionId === 'g2')
  expect(result.dataUrl).toMatch(/^data:image\/(webp|png);base64,/)

  // Inside the image's box: dark text pixels and real contrast, not one flat fill.
  const rect = {
    x: Math.round((image.x - plan.crop.x) * plan.scale) + 4,
    y: Math.round((image.y - plan.crop.y) * plan.scale) + 4,
    w: Math.round(image.w * plan.scale) - 8,
    h: Math.round(image.h * plan.scale) - 8,
  }
  const stats = await page.evaluate(async ({ dataUrl, rect }) => {
    const img = new Image()
    img.src = dataUrl
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.naturalWidth
    c.height = img.naturalHeight
    const ctx = c.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const data = ctx.getImageData(rect.x, rect.y, rect.w, rect.h).data
    let sum = 0
    let sumSq = 0
    let dark = 0
    const n = data.length / 4
    for (let i = 0; i < data.length; i += 4) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
      sum += lum
      sumSq += lum * lum
      if (lum < 90) dark += 1
    }
    const mean = sum / n
    return { stddev: Math.sqrt(sumSq / n - mean * mean), darkShare: dark / n }
  }, { dataUrl: result.dataUrl, rect })
  expect(stats.darkShare).toBeGreaterThan(0.005)
  expect(stats.stddev).toBeGreaterThan(15)

  const ext = result.mime === 'image/webp' ? 'webp' : 'png'
  const fs = await import('node:fs/promises')
  await fs.writeFile(join(SHOTS, `em-glance-pasted-image.${ext}`), Buffer.from(result.dataUrl.split(',')[1], 'base64'))
  await page.evaluate(() => { const t = window.__emTurns.at(-1); t.push({ type: 'done', toolsUsed: [] }); t.end() })
})

for (const unchanged of [false, true]) {
test(`a dense ${unchanged ? 'unchanged' : 'changed'} sketch keeps all 320 pen strokes visible in the rendered image`, async ({ page }) => {
  await page.goto('/home')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
  const strokes = Array.from({ length: 320 }, (_, i) => ({
    id: `ink-${i}`, type: 'draw', x: (i % 40) * 14, y: Math.floor(i / 40) * 32,
    w: 8, h: 20, props: { color: '#1a1a1a', size: 'm',
      points: [{ x: 0, y: 0 }, { x: 4, y: 20 }, { x: 8, y: 0 }] },
  }))
  const current = buildBoardIndex(buildStoreState({ shapes: strokes }))
  const previous = unchanged ? current : buildBoardIndex(buildStoreState({ shapes: [] }))
  const viewport = { x: -120, y: -120, width: 800, height: 600 }
  const automatic = autoGlanceRequest(previous, current)
  if (unchanged) expect(automatic).toBeNull()
  else expect(automatic.target).toBe('changes')
  // Unchanged ink remains readable when Em explicitly requests a glance.
  const request = automatic || { target: 'view' }
  const { plan } = planGlance({ ...request, previous, current, viewport })
  const { result, counts } = await page.evaluate(async ({ plan, strokes }) => {
    const { renderGlance } = await import('/src/canvas-engine/export/glanceRenderer.js')
    const result = await renderGlance(plan, { shapes: Object.fromEntries(strokes.map(s => [s.id, s])) })
    const img = new Image()
    img.src = result.dataUrl
    await img.decode()
    const c = document.createElement('canvas')
    c.width = result.width
    c.height = result.height
    const ctx = c.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const counts = strokes.map(s => {
      const x = Math.round((s.x - plan.crop.x) * plan.scale)
      const y = Math.round((s.y - plan.crop.y) * plan.scale)
      const pixels = ctx.getImageData(x, y, Math.ceil(s.w * plan.scale), Math.ceil(s.h * plan.scale)).data
      let dark = 0
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3] > 200 && pixels[i] < 100 && pixels[i + 1] < 100 && pixels[i + 2] < 100) dark++
      return dark
    })
    return { result, counts }
  }, { plan, strokes })
  expect(counts).toHaveLength(320)
  expect(counts.every(count => count > 10)).toBe(true)
  expect(result.bytes).toBeLessThan(480_000)
  const fs = await import('node:fs/promises')
  await fs.mkdir(SHOTS, { recursive: true })
  await fs.writeFile(join(SHOTS, `em-dense-sketch.${result.mime === 'image/webp' ? 'webp' : 'png'}`), Buffer.from(result.dataUrl.split(',')[1], 'base64'))
})

}
