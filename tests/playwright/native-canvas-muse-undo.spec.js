/**
 * Native Canvas — Em executor undo/redo regression tests.
 *
 * Uses /canvas-bench and the real browser executor hook so Em delete + batch
 * transactions behave like production canvas actions.
 */
import { test, expect } from '@playwright/test'
import { benchUrl } from './helpers/bench.js'

const BENCH_URL = benchUrl('test=1')

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForFunction(() => typeof window.__executeEmAction === 'function', { timeout: 20000 })
  await page.waitForTimeout(300)
})

test.afterAll(async () => {
  await page?.close()
})

async function resetCanvas() {
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(200)
}

async function shapeIds() {
  return page.evaluate(() => Object.keys(window.__canvasStore?.().shapes || {}).sort())
}

test('Em delete followed by canvas-program batch can undo and redo both stages', async () => {
  await resetCanvas()

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'old-1',
      type: 'note',
      x: 100,
      y: 100,
      w: 150,
      h: 150,
      props: { content: 'Original one', color: 'black', variant: 'sticky' },
    })
    store.addShape({
      id: 'old-2',
      type: 'note',
      x: 274,
      y: 100,
      w: 150,
      h: 150,
      props: { content: 'Original two', color: 'black', variant: 'sticky' },
    })
  })

  await expect.poll(shapeIds).toEqual(['old-1', 'old-2'])

  const deleteResult = await page.evaluate(() => window.__executeEmAction('manipulate', {
    operation: 'delete',
    targets: ['old-1', 'old-2'],
  }))
  expect(deleteResult?.undo?.available).toBe(true)
  await expect.poll(shapeIds).toEqual([])

  const batchResult = await page.evaluate(() => window.__executeEmAction('batch', {
    batch: {
      id: 'em-tx-playwright-undo',
      transactionId: 'em-tx-playwright-undo',
      goal: 'Replace old notes',
      operations: [
        { id: 'create-1', actionType: 'create', params: { type: 'note', config: { id: 'new-1', x: 100, y: 100, text: 'Replacement one', color: 'black' } } },
        { id: 'create-2', actionType: 'create', params: { type: 'note', config: { id: 'new-2', x: 274, y: 100, text: 'Replacement two', color: 'black' } } },
      ],
    },
  }))
  expect(batchResult?.success).toBe(true)
  await expect.poll(shapeIds).toEqual(['new-1', 'new-2'])

  await page.keyboard.press('Control+Z')
  await expect.poll(shapeIds).toEqual([])

  await page.keyboard.press('Control+Z')
  await expect.poll(shapeIds).toEqual(['old-1', 'old-2'])

  const restoredContent = await page.evaluate(() => window.__canvasStore().shapes['old-1']?.props?.content)
  expect(restoredContent).toBe('Original one')

  await page.keyboard.press('Control+Y')
  await expect.poll(shapeIds).toEqual([])

  await page.keyboard.press('Control+Y')
  await expect.poll(shapeIds).toEqual(['new-1', 'new-2'])
})

test('Em style resize is undoable with keyboard shortcut', async () => {
  await resetCanvas()

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'resize-note',
      type: 'note',
      x: 100,
      y: 100,
      w: 150,
      h: 150,
      props: { content: 'Resize me', color: 'black', variant: 'sticky' },
    })
  })

  await expect.poll(async () => {
    const shape = await page.evaluate(() => window.__canvasStore().shapes['resize-note'])
    return shape?.h
  }).toBe(150)

  const styleResult = await page.evaluate(() => window.__executeEmAction('manipulate', {
    operation: 'style',
    targets: ['resize-note'],
    params: { h: 220 },
  }))
  expect(styleResult?.undo?.available).toBe(true)

  await expect.poll(async () => {
    const shape = await page.evaluate(() => window.__canvasStore().shapes['resize-note'])
    return shape?.h
  }).toBe(220)

  await page.keyboard.press('Control+Z')

  await expect.poll(async () => {
    const shape = await page.evaluate(() => window.__canvasStore().shapes['resize-note'])
    return shape?.h
  }).toBe(150)
})

test('Em standalone create is undoable with keyboard shortcut', async () => {
  await resetCanvas()

  const createResult = await page.evaluate(() => window.__executeEmAction('create', {
    type: 'note',
    config: { id: 'create-note', x: 120, y: 120, text: 'Undo me', color: 'black', variant: 'sticky' },
  }))
  expect(createResult?.undo?.available).toBe(true)
  await expect.poll(shapeIds).toEqual(['create-note'])

  await page.keyboard.press('Control+Z')
  await expect.poll(shapeIds).toEqual([])

  await page.keyboard.press('Control+Y')
  await expect.poll(shapeIds).toEqual(['create-note'])
})

test('Em stream-service create undoes from empty em-input focus (A6-217)', async () => {
  await resetCanvas()

  await page.waitForFunction(() => typeof window.__executeEmStreamAction === 'function', { timeout: 10000 })

  const createResult = await page.evaluate(() => window.__executeEmStreamAction('create', {
    type: 'note',
    config: { id: 'stream-note', x: 140, y: 140, text: 'Stream undo', color: 'black', variant: 'sticky' },
  }))
  expect(createResult?.undo?.available).toBe(true)
  await expect.poll(shapeIds).toEqual(['stream-note'])

  // Simulate post-turn Em chat focus: empty textarea with em-input test id
  // (undoKeyRouting carve-out + history from stream executor path).
  await page.evaluate(() => {
    let el = document.querySelector('[data-testid="em-input"]')
    if (!el) {
      el = document.createElement('textarea')
      el.setAttribute('data-testid', 'em-input')
      el.value = ''
      document.body.appendChild(el)
    } else {
      el.value = ''
    }
    el.focus()
  })

  await page.locator('[data-testid="em-input"]').focus()
  await page.keyboard.press('Meta+Z')
  await expect.poll(shapeIds).toEqual([])
})

async function mindnodeSnapshot() {
  return page.evaluate(() => {
    const shapes = Object.values(window.__canvasStore?.().shapes || {})
    return {
      mindnodeCount: shapes.filter((s) => s.type === 'mindnode').length,
      placeholderCount: shapes.filter((s) => s.props?.content === '[mindnode]').length,
      contents: shapes
        .filter((s) => s.type === 'mindnode')
        .map((s) => s.props?.content)
        .sort(),
    }
  })
}

test('Em create_map undo removes all mindnodes with no [mindnode] shells (A6-232)', async () => {
  await resetCanvas()

  const baseline = await mindnodeSnapshot()
  expect(baseline.mindnodeCount).toBe(0)

  const createResult = await page.evaluate(() => window.__executeEmAction('create_map', {
    label: 'RL-OBJECTIONS',
    labels: ['Pricing transparency', 'Integration complexity'],
    x: 400,
    y: 300,
  }))
  expect(createResult?.error).toBeFalsy()

  await expect.poll(async () => (await mindnodeSnapshot()).mindnodeCount).toBe(3)
  const afterCreate = await mindnodeSnapshot()
  expect(afterCreate.placeholderCount).toBe(0)
  expect(afterCreate.contents).toEqual([
    'Integration complexity',
    'Pricing transparency',
    'RL-OBJECTIONS',
  ])

  await page.evaluate(() => {
    let el = document.querySelector('[data-testid="em-input"]')
    if (!el) {
      el = document.createElement('textarea')
      el.setAttribute('data-testid', 'em-input')
      el.value = ''
      document.body.appendChild(el)
    } else {
      el.value = ''
    }
    el.focus()
  })
  await page.locator('[data-testid="em-input"]').focus()
  await page.keyboard.press('Control+Z')

  await expect.poll(async () => (await mindnodeSnapshot()).mindnodeCount).toBe(0)
  const afterUndo = await mindnodeSnapshot()
  expect(afterUndo.placeholderCount).toBe(0)
})

test('Generic Em create type mindnode is rejected with no shapes (A6-232)', async () => {
  await resetCanvas()

  const before = await shapeIds()
  const createResult = await page.evaluate(() => window.__executeEmAction('create', {
    type: 'mindnode',
    config: { id: 'raw-mindnode', x: 120, y: 120, text: 'RL-OBJECTIONS' },
  }))

  expect(createResult?.success).toBe(false)
  expect(createResult?.error).toMatch(/mind_map|create_map/i)
  await expect.poll(shapeIds).toEqual(before)

  const snap = await mindnodeSnapshot()
  expect(snap.mindnodeCount).toBe(0)
  expect(snap.placeholderCount).toBe(0)
})
