/**
 * UX regressions for MindMap atomic history, keymap guards, reparent onto
 * locked/manual maps, primary-root Flow meta transfer (UX-113..UX-116).
 */
import fs from 'node:fs'
import { test, expect } from '@playwright/test'
import { PNG } from 'pngjs'
import { proofPath } from './helpers/proof.js'

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 })

const waitReady = (page) =>
  page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })

async function openOwnBoard(page, title) {
  const res = await page.request.post('/api/canvas/create', { data: { title } })
  const made = await res.json()
  await page.goto(`/project/${made.id}`)
  await waitReady(page)
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.evaluate(() => {
    const store = window.__canvasStore()
    const ids = Object.keys(store.shapes)
    if (ids.length) store.deleteShapes(ids)
    store.clearSelection()
    store.setEditingId(null)
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
  })
  return made.id
}

function stitchVertical(bufTop, bufBottom, gap = 16) {
  const top = PNG.sync.read(bufTop)
  const bottom = PNG.sync.read(bufBottom)
  const width = Math.max(top.width, bottom.width)
  const height = top.height + gap + bottom.height
  const out = new PNG({ width, height })
  // Neutral warm-gray canvas background for letterbox / divider.
  for (let i = 0; i < out.data.length; i += 4) {
    out.data[i] = 235
    out.data[i + 1] = 233
    out.data[i + 2] = 228
    out.data[i + 3] = 255
  }
  PNG.bitblt(top, out, 0, 0, top.width, top.height, Math.floor((width - top.width) / 2), 0)
  PNG.bitblt(bottom, out, 0, 0, bottom.width, bottom.height, Math.floor((width - bottom.width) / 2), top.height + gap)
  return PNG.sync.write(out)
}

test('UX-113 & UX-114: type-to-edit undo preserves selection, Shift+Tab editing guard, Shift+Arrow nudge, boundary consume', async ({ page }) => {
  await openOwnBoard(page, `UX mindmap keymap ${Date.now().toString(36)}`)
  const ids = await page.evaluate(() => {
    const store = window.__canvasStore()
    const now = Date.now()
    const add = (id, x, y, label, parentId, order, extra = {}) =>
      store.addShape({
        id,
        type: 'mindnode',
        x,
        y,
        w: 168,
        h: 44,
        props: { content: label },
        meta: {
          mindmap: {
            mapId: 'map-km',
            parentId,
            order,
            pinned: false,
            author: 'human',
            ghost: false,
            collapsed: false,
            createdAt: now,
            updatedAt: now,
            ...extra,
          },
        },
      })
    add('root', 120, 240, 'Central', null, 1000, { layoutLocked: true })
    add('a', 384, 180, 'Alpha', 'root', 1000)
    add('a1', 648, 180, 'Nested', 'a', 1000)
    add('b', 384, 280, 'Beta', 'root', 2000)
    store.setSelection(['a'])
    return { root: 'root', a: 'a', a1: 'a1', b: 'b' }
  })

  await page.locator('.nce-root').focus()

  // Type-to-edit replaces label, Escape exits editing, Cmd/Ctrl+Z restores label AND keeps selection.
  await page.keyboard.press('x')
  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].props.content, ids.a)).toBe('x')
  await page.keyboard.press('Escape')
  await expect.poll(() => page.evaluate(() => window.__canvasStore().editingId)).toBeNull()
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => page.evaluate((id) => {
    const st = window.__canvasStore()
    return { label: st.shapes[id].props.content, selected: st.selectedIds.has(id) }
  }, ids.a)).toEqual({ label: 'Alpha', selected: true })

  // Shift+ArrowRight nudges instead of navigating into child.
  const beforeX = await page.evaluate((id) => window.__canvasStore().shapes[id].x, ids.a)
  await page.keyboard.press('Shift+ArrowRight')
  await expect.poll(() => page.evaluate((id) => {
    const st = window.__canvasStore()
    return { x: st.shapes[id].x, sel: [...st.selectedIds] }
  }, ids.a)).toEqual({ x: beforeX + 10, sel: [ids.a] })

  // ArrowUp on first sibling stays put.
  await page.keyboard.press('ArrowUp')
  await expect.poll(() => page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual([ids.a])

  // Shift+Tab while editing does NOT promote; when not editing it promotes.
  await page.evaluate((id) => {
    const st = window.__canvasStore()
    st.setSelection([id])
    st.setEditingId(id)
  }, ids.a1)
  await expect(page.locator(`[data-id="${ids.a1}"] .ProseMirror`)).toBeVisible()
  await page.keyboard.press('Shift+Tab')
  expect(await page.evaluate((id) => window.__canvasStore().shapes[id].meta.mindmap.parentId, ids.a1)).toBe(ids.a)

  await page.keyboard.press('Escape')
  await expect.poll(() => page.evaluate(() => window.__canvasStore().editingId)).toBeNull()
  await page.keyboard.press('Shift+Tab')
  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id].meta.mindmap.parentId, ids.a1)).toBe(ids.root)
})

test('UX-115 & UX-114 (?): skips locked target, shifts reparented subtree on manual map, ? opens Shortcut Help without overwriting label', async ({ page }) => {
  await openOwnBoard(page, `UX mindmap reparent ${Date.now().toString(36)}`)
  const ids = await page.evaluate(() => {
    const store = window.__canvasStore()
    const now = Date.now()
    const add = (id, mapId, x, y, label, parentId, order, opts = {}) =>
      store.addShape({
        id,
        type: 'mindnode',
        x,
        y,
        w: 168,
        h: 44,
        locked: Boolean(opts.locked),
        props: { content: label },
        meta: {
          mindmap: {
            mapId,
            parentId,
            order,
            pinned: Boolean(opts.pinned),
            author: 'human',
            ghost: false,
            collapsed: false,
            createdAt: now,
            updatedAt: now,
            ...(opts.meta || {}),
          },
        },
      })
    // Manually arranged target map
    add('hub', 'map-hub', 120, 260, 'Hub', null, 1000, { meta: { layoutLocked: true } })
    add('pinned-a', 'map-hub', 384, 150, 'Pinned A', 'hub', 1000, { pinned: true })
    // Locked node (must be skipped as drop target)
    add('locked', 'map-locked', 120, 410, 'Locked', null, 1000, { locked: true })
    // Second map subtree to reparent onto Hub
    add('branch-b', 'map-src', 560, 410, 'Branch B', null, 1000)
    add('leaf-b1', 'map-src', 780, 410, 'Leaf B1', 'branch-b', 1000)
    return { hub: 'hub', pinnedA: 'pinned-a', locked: 'locked', branchB: 'branch-b', leafB1: 'leaf-b1' }
  })

  const box = await page.locator('.nce-root').boundingBox()
  const centerOf = (id) => page.evaluate((shapeId) => {
    const s = window.__canvasStore().shapes[shapeId]
    return { x: s.x + s.w / 2, y: s.y + s.h / 2 }
  }, id)

  const from = await centerOf(ids.branchB)
  const lockedPt = await centerOf(ids.locked)
  const hubPt = await centerOf(ids.hub)

  // Drag Branch B over Locked first: drop preview edge must NOT appear.
  await page.mouse.move(box.x + from.x, box.y + from.y)
  await page.mouse.down()
  await page.mouse.move(box.x + lockedPt.x, box.y + lockedPt.y, { steps: 10 })
  await expect(page.locator('.nce-minddrop-edge')).toHaveCount(0)

  // Continue dragging onto Hub: preview edge appears, then release.
  await page.mouse.move(box.x + hubPt.x, box.y + hubPt.y, { steps: 10 })
  await expect(page.locator('.nce-minddrop-edge')).toHaveCount(1)
  await page.mouse.up()

  await expect.poll(() => page.evaluate(({ branchB }) =>
    window.__canvasStore().shapes[branchB].meta.mindmap.parentId, ids)).toBe(ids.hub)

  const after = await page.evaluate(({ pinnedA, branchB, leafB1 }) => {
    const s = window.__canvasStore().shapes
    return {
      pinnedA: { x: s[pinnedA].x, y: s[pinnedA].y },
      branchB: { x: s[branchB].x, y: s[branchB].y, label: s[branchB].props.content },
      leafB1: { x: s[leafB1].x, y: s[leafB1].y },
    }
  }, ids)

  // Pinned node stays put; adopted child shifted with Branch B (offset preserved).
  expect(after.pinnedA).toEqual({ x: 384, y: 150 })
  expect(after.leafB1.x - after.branchB.x).toBe(220)
  expect(after.leafB1.y - after.branchB.y).toBe(0)

  // Clear selection/hover for clean proof capture of the reparented subtree.
  await page.evaluate(() => window.__canvasStore().clearSelection())
  await page.mouse.move(box.x + 20, box.y + 20)
  await expect(page.locator('.nce-minddrop-edge')).toHaveCount(0)
  const panelTop = await page.screenshot({
    clip: { x: 40, y: Math.max(0, box.y + 60), width: 1000, height: 460 },
  })

  // Select Branch B (not editing) and press '?': Shortcut Help opens, label stays intact.
  await page.evaluate((id) => window.__canvasStore().setSelection([id]), ids.branchB)
  await page.locator('.nce-root').focus()
  await page.keyboard.press('?')
  const help = page.getByTestId('shortcut-help')
  await expect(help).toBeVisible()
  const afterQ = await page.evaluate((id) => {
    const st = window.__canvasStore()
    return { label: st.shapes[id].props.content, editingId: st.editingId }
  }, ids.branchB)
  expect(afterQ).toEqual({ label: 'Branch B', editingId: null })

  const panelBottom = await page.screenshot({
    clip: { x: 140, y: 60, width: 1000, height: 680 },
  })
  fs.writeFileSync(proofPath('ux-mindmap-history-and-keymap-after.png'), stitchVertical(panelTop, panelBottom))

  // Esc closes Shortcut Help; Cmd/Ctrl+Z undoes reparent (both root and child return).
  await page.keyboard.press('Escape')
  await expect(help).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => page.evaluate(({ branchB, leafB1 }) => {
    const s = window.__canvasStore().shapes
    return {
      parentId: s[branchB].meta.mindmap.parentId,
      mapId: s[branchB].meta.mindmap.mapId,
      bx: s[branchB].x,
      by: s[branchB].y,
      lx: s[leafB1].x,
      ly: s[leafB1].y,
    }
  }, ids)).toEqual({ parentId: null, mapId: 'map-src', bx: 560, by: 410, lx: 780, ly: 410 })

  // Redo reapplies reparent with subtree intact.
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect.poll(() => page.evaluate(({ branchB, leafB1 }) => {
    const s = window.__canvasStore().shapes
    return {
      parentId: s[branchB].meta.mindmap.parentId,
      dx: s[leafB1].x - s[branchB].x,
      dy: s[leafB1].y - s[branchB].y,
    }
  }, ids)).toEqual({ parentId: ids.hub, dx: 220, dy: 0 })
})

test('UX-116: deleting roots[0] transfers Flow metadata and keeps arrows on surviving root', async ({ page }) => {
  await openOwnBoard(page, `UX mindmap flow meta ${Date.now().toString(36)}`)
  await page.evaluate(() => {
    const store = window.__canvasStore()
    const now = Date.now()
    const add = (id, x, y, label, parentId, order, extra = {}) =>
      store.addShape({
        id,
        type: 'mindnode',
        x,
        y,
        w: 168,
        h: 44,
        props: { content: label },
        meta: {
          mindmap: {
            mapId: 'map-flow',
            parentId,
            order,
            pinned: false,
            author: 'human',
            ghost: false,
            collapsed: false,
            createdAt: now,
            updatedAt: now,
            ...extra,
          },
        },
      })
    add('start', 120, 200, 'Start', null, 1000, {
      layoutMode: 'flow',
      direction: 'right',
      gap: 160,
      linkSidesMarked: true,
    })
    add('next', 120, 340, 'Next', null, 2000)
    add('finish', 448, 340, 'Finish', 'next', 1000)
    store.addShape({
      id: 'edge-next-finish',
      type: 'arrow',
      x: 288,
      y: 362,
      w: 160,
      h: 1,
      props: {
        startX: 288,
        startY: 362,
        endX: 448,
        endY: 362,
        startBinding: { shapeId: 'next', anchor: { side: 'e', t: 0.5 } },
        endBinding: { shapeId: 'finish', anchor: { side: 'w', t: 0.5 } },
        arrowheadEnd: 'arrow',
      },
      meta: { mindEdge: { mapId: 'map-flow', childId: 'finish' } },
    })
    store.setSelection(['start'])
  })

  await page.locator('.nce-root').focus()
  await page.keyboard.press('Delete')

  await expect.poll(() => page.evaluate(() => {
    const s = window.__canvasStore().shapes
    const nextMeta = s.next?.meta?.mindmap
    return {
      startGone: !s.start,
      layoutMode: nextMeta?.layoutMode,
      gap: nextMeta?.gap,
      linkSidesMarked: nextMeta?.linkSidesMarked,
      arrowKept: Boolean(s['edge-next-finish']),
    }
  })).toEqual({
    startGone: true,
    layoutMode: 'flow',
    gap: 160,
    linkSidesMarked: true,
    arrowKept: true,
  })
})
