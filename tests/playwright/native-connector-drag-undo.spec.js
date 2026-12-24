/**
 * Native Canvas — bound arrow body-drag undo/redo regression test (A6-481).
 *
 * Body-dragging a bound arrow detaches it in place. One Undo must restore both
 * its original coordinates and its startBinding/endBinding so moving a bound
 * shape keeps dragging the arrow endpoint with it; Redo must re-apply the
 * detached position.
 */
import { test, expect } from '@playwright/test'
import { benchUrl } from './helpers/bench.js'
import { proofPath } from './helpers/proof.js'

async function openCleanBench(page) {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(benchUrl('test=1'))
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.evaluate(() => {
    window.__resetCanvas?.()
    const store = window.__canvasStore()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
  })
  await expect.poll(() => page.evaluate(() => Object.keys(window.__canvasStore().shapes).length)).toBe(0)
}

async function seedBoundArrow(page) {
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.addShape({
      id: 'drag-undo-note-a',
      type: 'note',
      x: 180,
      y: 260,
      w: 160,
      h: 100,
      props: { content: 'Start', color: '#F5CA49' },
    })
    store.addShape({
      id: 'drag-undo-note-b',
      type: 'note',
      x: 560,
      y: 260,
      w: 160,
      h: 100,
      props: { content: 'End', color: '#7BB3D6' },
    })
    store.addShape({
      id: 'drag-undo-arrow',
      type: 'arrow',
      x: 180,
      y: 260,
      w: 380,
      h: 100,
      props: {
        startX: 0,
        startY: 50,
        endX: 380,
        endY: 50,
        routing: 'direct',
        color: '#2A2928',
        strokeWidth: 4,
        arrowheadEnd: 'arrow',
        startBinding: { shapeId: 'drag-undo-note-a', anchor: { side: 'e', t: 0.5 } },
        endBinding: { shapeId: 'drag-undo-note-b', anchor: { side: 'w', t: 0.5 } },
      },
    })
  })
  await expect(page.locator('.nce-arrow-layer [data-id="drag-undo-arrow"]')).toHaveCount(1)
}

async function pageToScreen(page, pageX, pageY) {
  return page.evaluate(({ x, y }) => {
    const root = document.querySelector('.nce-root').getBoundingClientRect()
    const { camera } = window.__canvasStore()
    return {
      x: root.left + (x + camera.x) * camera.z,
      y: root.top + (y + camera.y) * camera.z,
    }
  }, { x: pageX, y: pageY })
}

async function readArrowState(page) {
  return page.evaluate(() => {
    const arrow = window.__canvasStore().shapes['drag-undo-arrow']
    const path = document.querySelector('.nce-arrow-layer [data-id="drag-undo-arrow"] path[stroke="#2A2928"]')
    return arrow ? {
      x: arrow.x,
      y: arrow.y,
      startX: arrow.props.startX,
      startY: arrow.props.startY,
      endX: arrow.props.endX,
      endY: arrow.props.endY,
      startBinding: arrow.props.startBinding ?? null,
      endBinding: arrow.props.endBinding ?? null,
      d: path?.getAttribute('d') ?? '',
    } : null
  })
}

function parsePathEndY(d) {
  const nums = d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? []
  return nums.length >= 4 ? nums[nums.length - 1] : null
}

test('undo after body-dragging a bound arrow restores position and bindings in one step', async ({ page }) => {
  await openCleanBench(page)
  await seedBoundArrow(page)

  const before = await readArrowState(page)
  expect(before.startBinding).toEqual({ shapeId: 'drag-undo-note-a', anchor: { side: 'e', t: 0.5 } })
  expect(before.endBinding).toEqual({ shapeId: 'drag-undo-note-b', anchor: { side: 'w', t: 0.5 } })

  // Body-drag the arrow downward off the two notes.
  const mid = await pageToScreen(page, 450, 310)
  await page.mouse.move(mid.x, mid.y)
  await page.mouse.down()
  await page.mouse.move(mid.x, mid.y + 90, { steps: 8 })
  await page.mouse.up()

  await expect.poll(async () => {
    const s = await readArrowState(page)
    return {
      unbound: s.startBinding === null && s.endBinding === null,
      movedDown: s.y > before.y + 60,
    }
  }).toEqual({ unbound: true, movedDown: true })

  const afterDrag = await readArrowState(page)

  // One Undo must restore both original coordinates and both bindings.
  await page.keyboard.press('Control+Z')

  await expect.poll(async () => {
    const s = await readArrowState(page)
    return {
      x: s.x,
      y: s.y,
      startX: s.startX,
      startY: s.startY,
      endX: s.endX,
      endY: s.endY,
      startBinding: s.startBinding,
      endBinding: s.endBinding,
    }
  }).toEqual({
    x: before.x,
    y: before.y,
    startX: before.startX,
    startY: before.startY,
    endX: before.endX,
    endY: before.endY,
    startBinding: before.startBinding,
    endBinding: before.endBinding,
  })

  // Moving note B must still pull the arrow's rendered end with it.
  const endYBeforeMove = parsePathEndY((await readArrowState(page)).d)
  await page.evaluate(() => {
    window.__canvasStore().updateShape('drag-undo-note-b', { y: 440 })
  })
  await expect.poll(async () => parsePathEndY((await readArrowState(page)).d))
    .toBeGreaterThan(endYBeforeMove + 120)

  const topLeft = await pageToScreen(page, 140, 175)
  const bottomRight = await pageToScreen(page, 760, 580)
  await page.screenshot({
    path: proofPath('a6-481-arrow-drag-undo-after.png'),
    clip: {
      x: Math.max(0, topLeft.x),
      y: Math.max(0, topLeft.y),
      width: bottomRight.x - topLeft.x,
      height: bottomRight.y - topLeft.y,
    },
  })

  // Restore note B and verify Redo puts the arrow back at its unbound dragged position.
  await page.evaluate(() => {
    window.__canvasStore().updateShape('drag-undo-note-b', { y: 260 })
  })
  await page.keyboard.press('Control+Y')

  await expect.poll(async () => {
    const s = await readArrowState(page)
    return {
      y: s.y,
      startBinding: s.startBinding,
      endBinding: s.endBinding,
    }
  }).toEqual({
    y: afterDrag.y,
    startBinding: null,
    endBinding: null,
  })
})

test('multi-selecting a bound arrow with its connected shapes keeps bindings intact', async ({ page }) => {
  await openCleanBench(page)
  await seedBoundArrow(page)

  await page.evaluate(() => {
    window.__canvasStore().setSelection(['drag-undo-note-a', 'drag-undo-note-b', 'drag-undo-arrow'])
  })

  const mid = await pageToScreen(page, 450, 310)
  await page.mouse.move(mid.x, mid.y)
  await page.mouse.down()
  await page.mouse.move(mid.x + 60, mid.y + 50, { steps: 6 })
  await page.mouse.up()

  await expect.poll(() => page.evaluate(() => {
    const s = window.__canvasStore().shapes
    return {
      noteAX: s['drag-undo-note-a'].x,
      noteBX: s['drag-undo-note-b'].x,
      startBinding: s['drag-undo-arrow'].props.startBinding ?? null,
      endBinding: s['drag-undo-arrow'].props.endBinding ?? null,
    }
  })).toEqual({
    noteAX: 240,
    noteBX: 620,
    startBinding: { shapeId: 'drag-undo-note-a', anchor: { side: 'e', t: 0.5 } },
    endBinding: { shapeId: 'drag-undo-note-b', anchor: { side: 'w', t: 0.5 } },
  })
})
