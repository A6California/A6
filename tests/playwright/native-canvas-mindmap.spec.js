/**
 * Native Canvas — mind-map keyboard ergonomics.
 *
 * Acceptance (per brief): build a 15+ node map using ONLY the keyboard, well
 * under 60 seconds of scripted input, exercising Tab (child), Enter (sibling),
 * arrow navigation (return to root between branches), and Cmd/Ctrl+. (collapse).
 *
 * Uses the DEV-only /canvas-bench route with a shared page.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH as BENCH_URL } from './helpers/bench.js'

/**
 * Hosted Em executor cases are omitted. Local bench binds the mind-map
 * module via Vite import and uses window.__canvasStore.
 */

let page

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  await page.goto(BENCH_URL)
  await page.waitForSelector('.nce-root', { timeout: 20000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.evaluate(async () => {
    window.__mindmap = await import('/src/canvas-engine/mindmap/index.js')
  })
  await page.waitForTimeout(800)
})

test.afterAll(async () => {
  await page?.close()
})

async function resetToRoot() {
  // Clear the canvas and seed a single selected root node.
  return page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
    const { mapId, rootId } = window.__mindmap.createMap({ label: 'Central', x: 500, y: 500 })
    store.setSelection([rootId])
    return { mapId, rootId }
  })
}

function mapStats() {
  return page.evaluate(() => {
    const mm = window.__mindmap
    const shapes = Object.values(window.__canvasStore().shapes)
    const nodes = shapes.filter(s => s.type === 'mindnode')
    const root = nodes.find(n => n.meta.mindmap.parentId === null)
    const rootChildren = mm.getChildren(shapes, root.id)
    return {
      total: nodes.length,
      rootChildren: rootChildren.length,
      branchChildCounts: rootChildren.map(c => mm.getChildren(shapes, c.id).length),
    }
  })
}

test('builds a 15+ node map with keyboard only, under 60s', async () => {
  const { rootId } = await resetToRoot()
  await page.locator('.nce-root').focus()

  const started = Date.now()

  // 3 branches, each with 4 leaves. Navigate back to root between branches
  // using only the keyboard (Escape to exit editing, ArrowLeft to ascend).
  for (let b = 0; b < 3; b++) {
    if (b > 0) {
      await page.keyboard.press('Escape')     // exit label editing
      await page.keyboard.press('ArrowLeft')  // leaf -> branch
      await page.keyboard.press('ArrowLeft')  // branch -> root
    }
    await page.keyboard.press('Tab')          // branch (child of root), now editing
    await page.keyboard.press('Tab')          // commit the empty label (does not spawn)
    await page.keyboard.press('Tab')          // leaf 1 (child of branch)
    await page.keyboard.press('Enter')        // leaf 2 (sibling)
    await page.keyboard.press('Enter')        // leaf 3
    await page.keyboard.press('Enter')        // leaf 4
  }

  const elapsed = Date.now() - started
  expect(elapsed).toBeLessThan(60000)

  const stats = await mapStats()
  expect(stats.total).toBeGreaterThanOrEqual(15)     // root + 3 + 12 = 16
  expect(stats.rootChildren).toBe(3)
  expect(stats.branchChildCounts).toEqual([4, 4, 4])

  // Root selection unaffected by rootId being defined (silence unused).
  expect(rootId).toBeTruthy()
})

test('Cmd/Ctrl+. collapses a branch and hides its subtree', async () => {
  await resetToRoot()
  await page.locator('.nce-root').focus()

  // Build one branch with two leaves.
  await page.keyboard.press('Tab')            // branch
  await page.keyboard.press('Tab')            // commit (Tab while editing no longer adds)
  await page.keyboard.press('Tab')            // leaf 1
  await page.keyboard.press('Enter')          // leaf 2
  await page.keyboard.press('Escape')         // stop editing
  await page.keyboard.press('ArrowLeft')      // leaf -> branch (select the branch)

  const visibleBefore = await page.locator('.nce-shape[data-type="mindnode"]:visible').count()

  // Collapse the branch.
  await page.keyboard.press('ControlOrMeta+.')
  await page.waitForTimeout(150)

  const visibleAfter = await page.locator('.nce-shape[data-type="mindnode"]:visible').count()
  expect(visibleAfter).toBe(visibleBefore - 2) // two leaves hidden

  // Badge shows the child count on the collapsed branch.
  await expect(page.locator('.nce-mindnode__toggle').filter({ hasText: '2' }).first()).toBeVisible()
})

test('human create flow: toolbar tool → click places root → type → "+" adds child', async () => {
  // Clear the canvas.
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
  })

  // Tool-then-click: activate the Mind map tool, then click to drop a root.
  await page.locator('button[aria-label="Mind map"]').click()
  await page.mouse.click(420, 320)

  // Root placed, in edit mode, tool reset to select — type the label immediately.
  let state = await page.evaluate(() => {
    const store = window.__canvasStore()
    const nodes = Object.values(store.shapes).filter(s => s.type === 'mindnode')
    const n = nodes[0]
    return { count: nodes.length, editing: store.editingId === n?.id, tool: store.currentTool }
  })
  expect(state.count).toBe(1)
  expect(state.editing).toBe(true)
  expect(state.tool).toBe('select')

  // Wait for the inline editor to mount + focus (same auto-focus gap as the
  // note/text tools) before typing, so no leading keystrokes are dropped.
  await page.waitForSelector('.nce-mindnode .ProseMirror')
  await page.waitForTimeout(120)
  await page.keyboard.type('Central idea')
  await page.keyboard.press('Escape')

  const rootLabel = await page.evaluate(() => {
    return Object.values(window.__canvasStore().shapes).find(s => s.type === 'mindnode').props.content
  })
  expect(rootLabel).toBe('Central idea')

  // "+" affordance: select the root, click its add button → child created + editing.
  const rootId = await page.evaluate(() => {
    const store = window.__canvasStore()
    const root = Object.values(store.shapes).find(s => s.type === 'mindnode')
    store.setSelection([root.id])
    return root.id
  })
  await page.locator(`.nce-shape[data-id="${rootId}"] .nce-mindnode__add`).click()

  state = await page.evaluate((rid) => {
    const store = window.__canvasStore()
    const mm = window.__mindmap
    const kids = mm.getChildren(store.shapes, rid)
    return { childCount: kids.length, editingChild: kids[0] && store.editingId === kids[0].id }
  }, rootId)
  expect(state.childCount).toBe(1)
  expect(state.editingChild).toBe(true)

  // The child editor is open from the "+"; wait for focus, then type into it.
  await page.waitForSelector('.nce-mindnode .ProseMirror')
  await page.waitForTimeout(120)
  await page.keyboard.type('First branch')
  const childLabel = await page.evaluate((rid) => {
    const mm = window.__mindmap
    return mm.getChildren(window.__canvasStore().shapes, rid)[0].props.content
  }, rootId)
  expect(childLabel).toBe('First branch')
})

// ── Drag-to-reparent ─────────────────────────────────────────────────────────
// The human affordance for connecting existing nodes: drag a node onto another
// node to adopt it (edges stay derived from meta.mindmap.parentId — no arrow
// shapes). Camera pinned to {0,0,1} so page coords == root-relative screen px.

const NODE_CENTER = { x: 84, y: 22 } // NODE_W/2, NODE_H/2

/** Drag from one page point to another with enough steps to trip MIN_DRAG. */
async function dragPagePoint(from, to) {
  const box = await page.locator('.nce-root').boundingBox()
  await page.mouse.move(box.x + from.x, box.y + from.y)
  await page.mouse.down()
  await page.mouse.move(box.x + to.x, box.y + to.y, { steps: 12 })
  return { box }
}

function clearAndPinCamera() {
  return page.evaluate(() => {
    const store = window.__canvasStore()
    const ids = Object.keys(store.shapes)
    if (ids.length) store.deleteShapes(ids)
    store.clearSelection()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
  })
}

test('drag a node onto another node reparents it, subtree in tow, undoable', async () => {
  await clearAndPinCamera()
  const ids = await page.evaluate(() => {
    const mm = window.__mindmap
    const { mapId, rootId } = mm.createMap({ label: 'Central', x: 150, y: 300 })
    const a = mm.createNode({ mapId, parentId: rootId, label: 'A', x: 450, y: 180 })
    const b = mm.createNode({ mapId, parentId: rootId, label: 'B', x: 450, y: 420 })
    const b1 = mm.createNode({ mapId, parentId: b, label: 'B1', x: 720, y: 420 })
    return { rootId, a, b, b1 }
  })

  // Drag B's center onto A's center; the preview edge appears mid-drag.
  await dragPagePoint(
    { x: 450 + NODE_CENTER.x, y: 420 + NODE_CENTER.y },
    { x: 450 + NODE_CENTER.x, y: 180 + NODE_CENTER.y },
  )
  // The preview edge appears mid-drag (a straight-line path can have a
  // zero-height bbox, so assert presence rather than visibility).
  await expect(page.locator('.nce-minddrop-edge')).toHaveCount(1)
  await page.mouse.up()

  const after = await page.evaluate(({ b, b1 }) => {
    const shapes = window.__canvasStore().shapes
    return { bParent: shapes[b].meta.mindmap.parentId, b1Parent: shapes[b1].meta.mindmap.parentId }
  }, ids)
  expect(after.bParent).toBe(ids.a)
  expect(after.b1Parent).toBe(ids.b) // subtree intact

  // One Cmd+Z restores the previous structure.
  await page.locator('.nce-root').focus()
  await page.keyboard.press('ControlOrMeta+z')
  const undone = await page.evaluate(({ b }) => {
    return window.__canvasStore().shapes[b].meta.mindmap.parentId
  }, ids)
  expect(undone).toBe(ids.rootId)
})

test('drag a floating node onto a tree adopts it across maps (mapId migrates)', async () => {
  await clearAndPinCamera()
  const ids = await page.evaluate(() => {
    const mm = window.__mindmap
    const tree = mm.createMap({ label: 'Tree', x: 200, y: 300 })
    const orphan = mm.createMap({ label: 'Orphan', x: 640, y: 480 })
    return { treeMapId: tree.mapId, treeRootId: tree.rootId, orphanMapId: orphan.mapId, orphanRootId: orphan.rootId }
  })

  await dragPagePoint(
    { x: 640 + NODE_CENTER.x, y: 480 + NODE_CENTER.y },
    { x: 200 + NODE_CENTER.x, y: 300 + NODE_CENTER.y },
  )
  await page.mouse.up()

  const after = await page.evaluate(({ orphanRootId }) => {
    const meta = window.__canvasStore().shapes[orphanRootId].meta.mindmap
    return { parentId: meta.parentId, mapId: meta.mapId }
  }, ids)
  expect(after.parentId).toBe(ids.treeRootId)
  expect(after.mapId).toBe(ids.treeMapId)

  // Undo restores the orphan to its own map.
  await page.locator('.nce-root').focus()
  await page.keyboard.press('ControlOrMeta+z')
  const undone = await page.evaluate(({ orphanRootId }) => {
    const meta = window.__canvasStore().shapes[orphanRootId].meta.mindmap
    return { parentId: meta.parentId, mapId: meta.mapId }
  }, ids)
  expect(undone.parentId).toBe(null)
  expect(undone.mapId).toBe(ids.orphanMapId)
})

test('dropping a note onto a node promotes it into a child mind-node', async () => {
  await clearAndPinCamera()
  const ids = await page.evaluate(() => {
    const mm = window.__mindmap
    const store = window.__canvasStore()
    const { rootId } = mm.createMap({ label: 'Central', x: 200, y: 300 })
    const noteId = store.addShape({
      type: 'note', x: 620, y: 440, w: 200, h: 120,
      props: { content: 'promote me', variant: 'card', color: '#F5CA49' },
    })
    return { rootId, noteId }
  })

  // Drag the note's center onto the root node.
  await dragPagePoint(
    { x: 620 + 100, y: 440 + 60 },
    { x: 200 + NODE_CENTER.x, y: 300 + NODE_CENTER.y },
  )
  await page.mouse.up()

  const after = await page.evaluate(({ noteId }) => {
    const s = window.__canvasStore().shapes[noteId]
    return { type: s.type, content: s.props.content, parentId: s.meta.mindmap?.parentId }
  }, ids)
  expect(after.type).toBe('mindnode')
  expect(after.content).toBe('promote me')
  expect(after.parentId).toBe(ids.rootId)
})

test('dragging a node over its own descendant shows no drop affordance', async () => {
  await clearAndPinCamera()
  await page.evaluate(() => {
    const mm = window.__mindmap
    const { mapId, rootId } = mm.createMap({ label: 'Central', x: 200, y: 300 })
    const a = mm.createNode({ mapId, parentId: rootId, label: 'A', x: 500, y: 300 })
    mm.createNode({ mapId, parentId: a, label: 'A1', x: 800, y: 300 })
  })

  // Drag A over its child A1 — cycle guard: no preview edge appears.
  await dragPagePoint(
    { x: 500 + NODE_CENTER.x, y: 300 + NODE_CENTER.y },
    { x: 800 + NODE_CENTER.x, y: 300 + NODE_CENTER.y },
  )
  await expect(page.locator('.nce-minddrop-edge')).toHaveCount(0)
  await page.mouse.up()
})

// ── Auto-size + color (human & Em paths) ──────────────────────────────────

test('typing a long label widens the node and the child column follows', async () => {
  // Park the mouse on empty canvas so residue from the drag tests can't
  // interfere, then seed a fresh selected root.
  await page.mouse.move(30, 30)
  const { rootId } = await resetToRoot()
  await page.locator('.nce-root').focus()
  await page.waitForTimeout(150)

  // Tab creates a child in edit mode — type a long label into it.
  await page.keyboard.press('Tab')
  await page.waitForTimeout(150) // editor mount
  await page.keyboard.type('Progressive follow-up questions that adapt to context')
  // Tab while editing commits the label; a second Tab adds the grandchild.
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.type('leaf')
  await page.keyboard.press('Escape')

  const after = await page.evaluate((rootId) => {
    const mm = window.__mindmap
    const shapes = window.__canvasStore().shapes
    const wide = mm.getChildren(shapes, rootId)[0]
    const leaf = mm.getChildren(shapes, wide.id)[0]
    return { wideW: wide.w, wideX: wide.x, wideLabel: wide.props.content, leafX: leaf.x }
  }, rootId)

  expect(after.wideW).toBeGreaterThan(168)
  // The next depth column starts beyond the widened node, gap intact.
  expect(after.leafX).toBeGreaterThanOrEqual(after.wideX + after.wideW + 96)
})

test('right-click context menu colors a mindnode; default swatch and Cmd+Z reset it', async () => {
  await clearAndPinCamera()
  const rootId = await page.evaluate(() => {
    const { rootId } = window.__mindmap.createMap({ label: 'Menu color', x: 260, y: 260 })
    window.__canvasStore().setSelection([rootId])
    return rootId
  })

  const box = await page.locator('.nce-root').boundingBox()
  await page.mouse.click(box.x + 260 + NODE_CENTER.x, box.y + 260 + NODE_CENTER.y, { button: 'right' })
  await expect(page.locator('.nce-context-menu')).toBeVisible()

  const swatches = page.locator('.nce-context-menu__color-swatch')
  // Swatch 0 is "Default (no fill)" because a mindnode is selected.
  await expect(swatches.first()).toHaveAttribute('title', 'Default (no fill)')

  const pickedHex = await swatches.nth(3).getAttribute('title')
  await swatches.nth(3).click()
  const fillOf = () => page.evaluate((id) => window.__canvasStore().shapes[id].props.fill, rootId)
  expect((await fillOf())?.toLowerCase()).toBe(pickedHex.toLowerCase())

  // Reset via the default swatch.
  await swatches.first().click()
  expect(await fillOf() || null).toBeFalsy()

  // One undo restores the picked color (colorize is history-backed now).
  await page.keyboard.press('Escape') // close the menu
  await page.locator('.nce-root').focus()
  await page.keyboard.press('ControlOrMeta+z')
  expect((await fillOf())?.toLowerCase()).toBe(pickedHex.toLowerCase())
})

test('bottom-toolbar Style popover colors a selected mindnode (custom palette path)', async () => {
  await clearAndPinCamera()
  const rootId = await page.evaluate(() => {
    const { rootId } = window.__mindmap.createMap({ label: 'Style me', x: 200, y: 200 })
    window.__canvasStore().setSelection([rootId])
    return rootId
  })

  await page.getByTestId('native-toolbar-style').click()
  await expect(page.locator('.nce-spa')).toBeVisible()

  const swatch = page.locator('.nce-spa__swatch').nth(2)
  const pickedHex = await swatch.evaluate(el => el.style.background)
  await swatch.click()

  const fillOf = () => page.evaluate((id) => window.__canvasStore().shapes[id].props.fill, rootId)
  const fill = await fillOf()
  expect(fill).toBeTruthy()
  // style.background serializes as rgb(...) — compare via a normalized probe.
  const matches = await page.evaluate(({ fill, pickedHex }) => {
    const norm = (c) => {
      const el = document.createElement('div')
      el.style.color = c
      document.body.appendChild(el)
      const out = getComputedStyle(el).color
      el.remove()
      return out
    }
    return norm(fill) === norm(pickedHex)
  }, { fill, pickedHex })
  expect(matches).toBe(true)

  // Style colorize is history-backed — Cmd+Z restores the prior (empty) fill.
  await page.keyboard.press('Escape')
  await page.locator('.nce-root').focus()
  await page.keyboard.press('ControlOrMeta+z')
  expect(await fillOf() || null).toBeFalsy()
})

test('context menu "Accept suggestions" solidifies the ghosts in a subtree; undoable', async () => {
  await clearAndPinCamera()
  const ids = await page.evaluate(() => {
    const mm = window.__mindmap
    const { mapId, rootId } = mm.createMap({ label: 'Root', x: 260, y: 260 })
    const branch = mm.createNode({ mapId, parentId: rootId, label: 'Em branch', author: 'muse' })
    const g1 = mm.createNode({ mapId, parentId: branch, label: 'ghost idea', author: 'muse', ghost: true })
    mm.applyLayout(mapId)
    // Select the branch — accept should cover its whole subtree.
    window.__canvasStore().setSelection([branch])
    const b = window.__canvasStore().shapes[branch]
    return { branch, g1, bx: b.x, by: b.y }
  })

  const box = await page.locator('.nce-root').boundingBox()
  await page.mouse.click(box.x + ids.bx + 20, box.y + ids.by + 20, { button: 'right' })
  await expect(page.locator('.nce-context-menu')).toBeVisible()
  await page.getByText(/Accept suggestion/).click()

  const after = await page.evaluate(({ branch, g1 }) => {
    const shapes = window.__canvasStore().shapes
    return {
      branchAuthor: shapes[branch].meta.mindmap.author,
      g1Author: shapes[g1].meta.mindmap.author,
      g1Ghost: !!shapes[g1].meta.mindmap.ghost,
    }
  }, ids)
  // The asked-for Em branch was never a suggestion; only the ghost under it is accepted.
  expect(after.branchAuthor).toBe('muse')
  expect(after.g1Author).toBe('human')
  expect(after.g1Ghost).toBe(false)

  // One Cmd+Z restores the provenance styling.
  await page.locator('.nce-root').focus()
  await page.keyboard.press('ControlOrMeta+z')
  const undone = await page.evaluate(({ branch, g1 }) => {
    const shapes = window.__canvasStore().shapes
    return {
      branchAuthor: shapes[branch].meta.mindmap.author,
      g1Ghost: !!shapes[g1].meta.mindmap.ghost,
    }
  }, ids)
  expect(undone.branchAuthor).toBe('muse')
  expect(undone.g1Ghost).toBe(true)
})

test('Tab while editing commits the label and does not spawn a child', async () => {
  const { rootId } = await resetToRoot()
  await page.locator('.nce-root').focus()

  await page.keyboard.press('Tab')
  await page.waitForSelector('.nce-mindnode .ProseMirror')
  await page.waitForTimeout(120)
  await page.keyboard.type('Doorway')
  await page.keyboard.press('Tab') // accept/commit, not add-child

  const after = await page.evaluate((rid) => {
    const mm = window.__mindmap
    const shapes = window.__canvasStore().shapes
    const kids = mm.getChildren(shapes, rid)
    const child = kids[0]
    return {
      childCount: kids.length,
      grandchildCount: child ? mm.getChildren(shapes, child.id).length : 0,
      label: child?.props.content,
      editing: window.__canvasStore().editingId,
    }
  }, rootId)
  expect(after.childCount).toBe(1)
  expect(after.grandchildCount).toBe(0)
  expect(after.label).toBe('Doorway')
  expect(after.editing).toBeFalsy()
})

test('Tab on an asked-for Em node adds a child, like on your own nodes', async () => {
  const ids = await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
    const mm = window.__mindmap
    const { mapId, rootId } = mm.createMap({ label: 'System', x: 400, y: 300 })
    const doorway = mm.createNode({ mapId, parentId: rootId, label: 'Doorway', author: 'muse' })
    store.setSelection([doorway])
    return { doorway }
  })
  await page.locator('.nce-root').focus()
  await page.keyboard.press('Tab')

  const after = await page.evaluate((doorway) => {
    const mm = window.__mindmap
    const shapes = window.__canvasStore().shapes
    return {
      author: shapes[doorway].meta.mindmap.author,
      childCount: mm.getChildren(shapes, doorway).length,
    }
  }, ids.doorway)
  expect(after.author).toBe('muse')
  expect(after.childCount).toBe(1)
  // Plain look: no dashed Em styling on a node the human asked for.
  await expect(page.locator(`[data-id="${ids.doorway}"] .nce-mindnode`)).not.toHaveClass(/nce-mindnode--muse/)
})

test('Tab from an outside text box still accepts a selected Em suggestion', async () => {
  const ids = await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
    const mm = window.__mindmap
    const { mapId, rootId } = mm.createMap({ label: 'System', x: 400, y: 300 })
    const ghost = mm.createNode({
      mapId, parentId: rootId, label: 'maybe?', author: 'muse', ghost: true,
    })
    store.setSelection([ghost])
    let box = document.getElementById('em-reply-standin')
    if (!box) {
      box = document.createElement('textarea')
      box.id = 'em-reply-standin'
      box.dataset.testid = 'em-input'
      document.body.appendChild(box)
    }
    box.focus()
    return { ghost }
  })

  await page.locator('#em-reply-standin').focus()
  await page.keyboard.press('Tab')

  const after = await page.evaluate((ghost) => {
    const mm = window.__mindmap
    const shapes = window.__canvasStore().shapes
    return {
      author: shapes[ghost].meta.mindmap.author,
      ghost: !!shapes[ghost].meta.mindmap.ghost,
      childCount: mm.getChildren(shapes, ghost).length,
    }
  }, ids.ghost)
  expect(after.author).toBe('human')
  expect(after.ghost).toBe(false)
  expect(after.childCount).toBe(0)
})

test('adding a child after a free-form drag does not snap the moved node back', async () => {
  await clearAndPinCamera()
  const ids = await page.evaluate(() => {
    const mm = window.__mindmap
    const { mapId, rootId } = mm.createMap({ label: 'System', x: 160, y: 240 })
    const doorway = mm.createNode({ mapId, parentId: rootId, label: 'Doorway' })
    const room = mm.createNode({ mapId, parentId: rootId, label: 'Room' })
    mm.applyLayout(mapId)
    return { mapId, rootId, doorway, room }
  })

  const before = await page.evaluate((id) => {
    const s = window.__canvasStore().shapes[id]
    return { x: s.x, y: s.y }
  }, ids.doorway)

  // Drag Doorway down — this pins it so later add-child cannot tidy it away.
  await dragPagePoint(
    { x: before.x + NODE_CENTER.x, y: before.y + NODE_CENTER.y },
    { x: before.x + NODE_CENTER.x, y: before.y + NODE_CENTER.y + 160 },
  )
  await page.mouse.up()

  const dragged = await page.evaluate((id) => {
    const s = window.__canvasStore().shapes[id]
    return { x: s.x, y: s.y, pinned: !!s.meta.mindmap.pinned }
  }, ids.doorway)
  expect(dragged.pinned).toBe(true)
  expect(dragged.y).toBeGreaterThan(before.y + 80)

  const roomBefore = await page.evaluate((id) => {
    const s = window.__canvasStore().shapes[id]
    return { x: s.x, y: s.y }
  }, ids.room)

  // applyLayout is what Em expand / collapse still call. After one drag it
  // must not pack the rest of the map. The yellow pin stripe is gone.
  const afterTidy = await page.evaluate(({ mapId, doorway, room, rootId }) => {
    window.__mindmap.applyLayout(mapId)
    const shapes = window.__canvasStore().shapes
    return {
      doorway: { x: shapes[doorway].x, y: shapes[doorway].y },
      room: { x: shapes[room].x, y: shapes[room].y },
      locked: !!shapes[rootId].meta.mindmap.layoutLocked,
      pinnedClassCount: document.querySelectorAll('.nce-mindnode--pinned').length,
    }
  }, ids)
  expect(afterTidy.doorway.x).toBe(dragged.x)
  expect(afterTidy.doorway.y).toBe(dragged.y)
  expect(afterTidy.room.x).toBe(roomBefore.x)
  expect(afterTidy.room.y).toBe(roomBefore.y)
  expect(afterTidy.locked).toBe(true)
  expect(afterTidy.pinnedClassCount).toBe(0)

  await page.evaluate((id) => window.__canvasStore().setSelection([id]), ids.doorway)
  await page.locator('.nce-root').focus()
  await page.keyboard.press('Tab') // add child under the moved node

  const after = await page.evaluate(({ doorway, room }) => {
    const mm = window.__mindmap
    const shapes = window.__canvasStore().shapes
    return {
      doorway: { x: shapes[doorway].x, y: shapes[doorway].y },
      room: { x: shapes[room].x, y: shapes[room].y },
      childCount: mm.getChildren(shapes, doorway).length,
    }
  }, ids)
  expect(after.doorway.x).toBe(dragged.x)
  expect(after.doorway.y).toBe(dragged.y)
  expect(after.room.x).toBe(roomBefore.x)
  expect(after.room.y).toBe(roomBefore.y)
  expect(after.childCount).toBe(1)
})

test('Map / Tree / Roots grow directions reflow nodes and move the + affordance', async () => {
  await clearAndPinCamera()
  const ids = await page.evaluate(() => {
    const { mapId, rootId } = window.__mindmap.createMap({ label: 'Grow', x: 280, y: 280 })
    const a = window.__mindmap.createNode({ mapId, parentId: rootId, label: 'A' })
    const b = window.__mindmap.createNode({ mapId, parentId: rootId, label: 'B' })
    window.__mindmap.applyLayout(mapId)
    window.__canvasStore().setSelection([rootId])
    return { mapId, rootId, a, b }
  })

  const asMap = await page.evaluate(({ rootId, a, b }) => {
    const s = window.__canvasStore().shapes
    return { ax: s[a].x, ay: s[a].y, bx: s[b].x, by: s[b].y, rx: s[rootId].x, ry: s[rootId].y }
  }, ids)
  expect(asMap.ax).toBeGreaterThan(asMap.rx)
  expect(asMap.ay).not.toBe(asMap.by)

  const box = await page.locator('.nce-root').boundingBox()
  await page.mouse.click(box.x + 280 + NODE_CENTER.x, box.y + 280 + NODE_CENTER.y, { button: 'right' })
  await expect(page.locator('.nce-context-menu')).toBeVisible()
  await expect(page.getByTestId('nce-ctx-grow-right')).toHaveAttribute('aria-pressed', 'true')
  await page.getByTestId('nce-ctx-grow-down').click()

  const asTree = await page.evaluate(({ rootId, a, b }) => {
    const s = window.__canvasStore().shapes
    const root = document.querySelector('.nce-mindnode')
    return {
      ax: s[a].x, ay: s[a].y, bx: s[b].x, by: s[b].y,
      rx: s[rootId].x, ry: s[rootId].y, rh: s[rootId].h,
      growClass: root?.className || '',
      direction: window.__mindmap.getDirection(s, s[rootId].meta.mindmap.mapId),
    }
  }, ids)
  expect(asTree.direction).toBe('down')
  expect(asTree.ay).toBeGreaterThan(asTree.ry + asTree.rh - 1)
  expect(asTree.ay).toBe(asTree.by)
  expect(asTree.ax).not.toBe(asTree.bx)
  expect(asTree.growClass).toContain('nce-mindnode--grow-down')

  const treeRoot = await page.evaluate((rootId) => {
    const s = window.__canvasStore().shapes[rootId]
    return { x: s.x + s.w / 2, y: s.y + s.h / 2 }
  }, ids.rootId)
  await page.mouse.click(box.x + treeRoot.x, box.y + treeRoot.y, { button: 'right' })
  await expect(page.locator('.nce-context-menu')).toBeVisible()
  await page.getByTestId('nce-ctx-grow-up').click()

  const asRoots = await page.evaluate(({ rootId, a }) => {
    const s = window.__canvasStore().shapes
    return {
      ay: s[a].y, ah: s[a].h, ry: s[rootId].y,
      direction: window.__mindmap.getDirection(s, s[rootId].meta.mindmap.mapId),
      growClass: document.querySelector('.nce-mindnode')?.className || '',
    }
  }, ids)
  expect(asRoots.direction).toBe('up')
  expect(asRoots.ay + asRoots.ah).toBeLessThanOrEqual(asRoots.ry + 1)
  expect(asRoots.growClass).toContain('nce-mindnode--grow-up')
})

test('selected node: click inserts at the caret, double-click selects a word, drag-select does not move the node', async () => {
  await clearAndPinCamera()
  const rootId = await page.evaluate(() => {
    const store = window.__canvasStore()
    store.setEditingId(null)
    const { rootId } = window.__mindmap.createMap({
      label: 'alpha beta gamma',
      x: 280,
      y: 280,
    })
    store.setSelection([rootId])
    return rootId
  })

  const box = await page.locator('.nce-root').boundingBox()
  const node = await page.evaluate((id) => {
    const s = window.__canvasStore().shapes[id]
    return { x: s.x, y: s.y, w: s.w, h: s.h }
  }, rootId)

  // File-rename: click a selected node (no drag) opens the label at the click.
  await page.mouse.click(box.x + node.x + 18, box.y + node.y + node.h / 2)
  await expect(page.locator('.nce-shape--editing .nce-mindnode .ProseMirror')).toBeVisible({ timeout: 5000 })
  await page.waitForTimeout(200)

  const prose = page.locator('.nce-shape--editing .nce-mindnode .ProseMirror')
  const pbox = await prose.boundingBox()
  expect(pbox).not.toBeNull()

  // Click into the label and insert — not type-to-replace, not type-at-the-end.
  await page.mouse.click(pbox.x + 4, pbox.y + pbox.height / 2)
  await page.waitForTimeout(120)
  await page.keyboard.type('IN')
  const afterInsert = await page.evaluate((id) => window.__canvasStore().shapes[id].props.content, rootId)
  expect(afterInsert).toMatch(/IN/)
  expect(afterInsert).not.toBe('IN')
  expect(afterInsert.endsWith('IN')).toBe(false)
  expect(afterInsert).toMatch(/lpha|alpha/)

  // Commit. Enter would spawn a sibling — click the selected node to re-enter,
  // then double-click the ProseMirror text (same as notes).
  await page.keyboard.press('Escape')
  await expect(page.locator('.nce-shape--editing .nce-mindnode .ProseMirror')).toHaveCount(0)
  await page.evaluate((id) => {
    window.__mindmap.updateNode(id, { label: 'alpha beta gamma' })
    const store = window.__canvasStore()
    store.setEditingId(null)
    store.setSelection([id])
  }, rootId)

  // Outside the 500ms double-click window so this is a fresh file-rename click.
  await page.waitForTimeout(550)

  const box2 = await page.locator('.nce-root').boundingBox()
  const node2 = await page.evaluate((id) => {
    const s = window.__canvasStore().shapes[id]
    return { x: s.x, y: s.y, w: s.w, h: s.h }
  }, rootId)
  const shapeEl = page.locator(`.nce-shape[data-id="${rootId}"]`)
  const before = await shapeEl.boundingBox()
  expect(before).not.toBeNull()
  await page.mouse.click(box2.x + node2.x + 18, box2.y + node2.y + node2.h / 2)
  const prose2 = page.locator('.nce-shape--editing .nce-mindnode .ProseMirror')
  await expect(prose2).toBeVisible({ timeout: 5000 })
  await page.waitForTimeout(200)

  const pbox2 = await prose2.boundingBox()
  expect(pbox2).not.toBeNull()
  const dragY = pbox2.y + pbox2.height / 2
  const wordX = pbox2.x + Math.min(72, pbox2.width * 0.42)
  await page.mouse.dblclick(wordX, dragY)
  await expect.poll(async () => (
    page.evaluate(() => window.getSelection()?.toString().trim() ?? '')
  ), { timeout: 2000 }).toMatch(/^[A-Za-z]+$/)

  await page.mouse.move(pbox2.x + 8, dragY)
  await page.mouse.down()
  await page.mouse.move(pbox2.x + pbox2.width - 8, dragY, { steps: 18 })
  await page.mouse.up()
  await page.waitForTimeout(200)

  const after = await shapeEl.boundingBox()
  expect(after).not.toBeNull()
  expect(Math.abs(after.x - before.x)).toBeLessThan(4)
  expect(Math.abs(after.y - before.y)).toBeLessThan(4)

  const rangeSel = await page.evaluate(() => window.getSelection()?.toString().trim() ?? '')
  expect(rangeSel.length).toBeGreaterThan(6)
  expect(rangeSel).toMatch(/\s/)
  expect(rangeSel).toMatch(/alpha|beta|gamma/)
})
