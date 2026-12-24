/**
 * One Cmd+Z takes back one thing the person sees as one thing:
 * - everything Em changed in one reply (and one redo puts it all back),
 * - a context-menu Duplicate (not the text edit made before it),
 * - an Em delete of a cropped image comes back with its crop,
 * - a shape label typed and left with Escape is kept, and undoes on its own.
 */
import { join } from 'node:path'
import { test, expect } from '@playwright/test'
import { benchUrl } from './helpers/bench.js'

const SHOTS = process.env.A6_PROOF_DIR || 'test-results'

async function openBench(page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(benchUrl('test=1'))
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => typeof window.__executeEmAction === 'function', { timeout: 20_000 })
  await page.evaluate(() => window.__resetCanvas?.())
  await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)).toBe(0)
}

const shapes = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__canvasStore().shapes)))

/** Where each shape is, how big, and what it says: what a person sees. */
async function seen(page) {
  const all = await shapes(page)
  return Object.values(all)
    .map((s) => `${s.id}:${Math.round(s.x)},${Math.round(s.y)},${Math.round(s.w)}x${Math.round(s.h)}:${s.props?.content ?? s.props?.label ?? ''}`)
    .sort()
}

/** Em's turn scripted through the stream, the way a real reply reaches the window. */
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
  await page.route((url) => url.pathname === '/api/muse/action-result', (route) => route.fulfill({ json: { ok: true } }))
}

test('one undo takes back a whole Em turn, one redo puts it all back', async ({ page }) => {
  await scriptEm(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  // A board of its own, so nothing from an earlier run is on it.
  await page.goto(`/project/undo-steps-${Date.now()}-${test.info().repeatEachIndex}-${test.info().workerIndex}`)
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({ id: 'milk', type: 'note', x: 200, y: 160, w: 260, h: 160, props: { content: 'Buy milk', color: 'yellow', variant: 'card' } })
    store.addShape({ id: 'eggs', type: 'note', x: 260, y: 380, w: 260, h: 160, props: { content: 'Buy eggs', color: 'yellow', variant: 'card' } })
  })
  const before = await seen(page)

  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled()
  await input.fill('make Buy milk smaller and line everything up to the same left edge')
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length)).toBeGreaterThan(0)
  const events = [
    { type: 'action_request', actionId: 'u1', actionType: 'update', params: { id: 'milk', config: { w: 180, h: 110 } } },
    { type: 'action_request', actionId: 'm1', actionType: 'manipulate', params: { operation: 'move', targets: ['eggs'], params: { x: 200, y: 380 } } },
    { type: 'action_request', actionId: 'c1', actionType: 'create', params: { type: 'note', config: { id: 'bread', x: 200, y: 600, text: 'Buy bread' } } },
    { type: 'content', content: 'Done.' },
    { type: 'done', toolsUsed: ['change_board'] },
  ]
  for (const event of events) await page.evaluate((e) => window.__emTurns.at(-1).push(e), event)
  await page.evaluate(() => window.__emTurns.at(-1).end())
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0)
  await expect.poll(async () => (await shapes(page)).bread?.props?.content).toBe('Buy bread')
  const after = await seen(page)
  expect(after).not.toEqual(before)

  // The Em box keeps focus with no draft; Cmd+Z still reaches the board.
  await page.keyboard.press('Control+Z')
  await expect.poll(() => seen(page)).toEqual(before)
  await page.screenshot({ path: join(SHOTS, 'undo-steps-em-turn-undone.png') })

  await page.keyboard.press('Control+Y')
  await expect.poll(() => seen(page)).toEqual(after)
  await page.screenshot({ path: join(SHOTS, 'undo-steps-em-turn-redone.png') })
})

test('undo after a context-menu Duplicate removes the copies and keeps the text typed before', async ({ page }) => {
  await openBench(page)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({ id: 'tree', type: 'note', x: 700, y: 120, w: 320, h: 200, props: { content: '', color: 'yellow', variant: 'card' } })
    store.addShape({ id: 'house', type: 'primitive', x: 260, y: 240, w: 160, h: 200, props: { geo: 'rectangle', fill: '#6E9AC9', stroke: 'none', label: '' } })
    store.addShape({ id: 'door', type: 'primitive', x: 320, y: 360, w: 40, h: 80, props: { geo: 'rectangle', fill: '#2A2929', stroke: 'none', label: '' } })
    store.setSelection(['tree'])
    store.setEditingId('tree')
  })
  const editor = page.locator('.nce-shape[data-id="tree"] .ProseMirror')
  await editor.waitFor({ timeout: 5000 })
  await editor.click()
  await page.keyboard.type('Tree')
  await page.keyboard.press('Escape')
  await expect.poll(() => page.evaluate(() => window.__canvasStore().editingId)).toBeNull()
  await expect.poll(async () => (await shapes(page)).tree.props.content).toBe('Tree')

  await page.evaluate(() => window.__canvasStore().setSelection(['house', 'door']))
  const box = await page.locator('.nce-shape[data-id="house"]').boundingBox()
  await page.mouse.click(box.x + 20, box.y + 20, { button: 'right' })
  await page.locator('.nce-context-menu__item', { hasText: 'Duplicate' }).click()
  await expect.poll(async () => Object.keys(await shapes(page)).length).toBe(5)
  // The copies come out selected, like Cmd+D.
  const selected = await page.evaluate(() => [...window.__canvasStore().selectedIds])
  expect(selected).toHaveLength(2)
  expect(selected).not.toContain('house')
  await page.screenshot({ path: join(SHOTS, 'undo-steps-duplicate.png') })

  await page.keyboard.press('Control+Z')
  await expect.poll(async () => Object.keys(await shapes(page)).sort()).toEqual(['door', 'house', 'tree'])
  expect((await shapes(page)).tree.props.content).toBe('Tree')
  await page.screenshot({ path: join(SHOTS, 'undo-steps-duplicate-undone.png') })
})

test('undo of an Em delete brings a cropped image back with its crop', async ({ page }) => {
  await openBench(page)
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#F5CA49"/><text x="40" y="190" font-size="140" font-family="sans-serif">SUN</text></svg>'
  const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
  await page.evaluate((imageSrc) => {
    window.__canvasStore().addShape({
      id: 'sun',
      type: 'image',
      x: 240,
      y: 200,
      w: 180,
      h: 165,
      props: { src: imageSrc, alt: 'SUN', fit: 'cover', imageFillScale: 1.8, imagePanX: -40, imagePanY: 12 },
    })
  }, src)
  const before = (await shapes(page)).sun
  await page.screenshot({ path: join(SHOTS, 'undo-steps-image-cropped.png') })

  const result = await page.evaluate(() => window.__executeEmAction('manipulate', { operation: 'delete', targets: ['sun'] }))
  expect(result?.success).toBe(true)
  await expect.poll(async () => Boolean((await shapes(page)).sun)).toBe(false)

  await page.locator('.nce-root').click({ position: { x: 1200, y: 700 } })
  await page.keyboard.press('Control+Z')
  await expect.poll(async () => (await shapes(page)).sun?.props).toEqual(before.props)
  const back = (await shapes(page)).sun
  expect([back.x, back.y, back.w, back.h, back.zIndex]).toEqual([before.x, before.y, before.w, before.h, before.zIndex])
  await page.screenshot({ path: join(SHOTS, 'undo-steps-image-restored.png') })
})

test('Escape keeps a shape label, and one undo takes it back', async ({ page }) => {
  await openBench(page)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({ id: 'box', type: 'primitive', x: 400, y: 300, w: 200, h: 120, props: { geo: 'rectangle', fill: '#6E9AC9', stroke: 'none', label: '' } })
    store.setSelection(['box'])
    store.setEditingId('box')
  })
  const input = page.locator('.nce-shape[data-id="box"] .nce-primitive__label-input')
  await expect(input).toBeFocused()
  await page.keyboard.type('Start here')
  await page.keyboard.press('Escape')

  await expect.poll(() => page.evaluate(() => window.__canvasStore().editingId)).toBeNull()
  await expect.poll(async () => (await shapes(page)).box.props.label).toBe('Start here')
  await expect(page.locator('.nce-shape[data-id="box"] .nce-primitive__label')).toHaveText('Start here')
  await page.screenshot({ path: join(SHOTS, 'undo-steps-label-escape.png') })

  await page.keyboard.press('Control+Z')
  await expect.poll(async () => (await shapes(page)).box.props.label).toBe('')
  expect((await shapes(page)).box).toBeDefined()

  await page.keyboard.press('Control+Y')
  await expect.poll(async () => (await shapes(page)).box.props.label).toBe('Start here')
})
