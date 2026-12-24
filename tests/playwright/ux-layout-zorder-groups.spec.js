import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

test.use({ deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } })

async function openReadyBoard(page) {
  await page.goto('/home')
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
  })
}

test('UX-89, UX-72, UX-73, UX-71, UX-70: frame z-order, arrange guards, flow layout, group paste undo/redo, and arrow clipping', async ({ page }) => {
  await openReadyBoard(page)

  // Build showcase board + verify UX-89, UX-70, UX-72, UX-73, UX-71 using live modules.
  const results = await page.evaluate(async () => {
    const store = window.__canvasStore()
    const live = () => window.__canvasStore()
    const { alignShapes } = await import('/src/canvas-engine/layout/arrangeShapes.js')
    const { pasteShapeCopies } = await import('/src/canvas-engine/utils/pasteShapeCopies.js')
    const { history } = await import('/src/canvas-engine/core/history.js')
    const { arrowPageBounds } = await import('/src/canvas-engine/utils/connectorGeometry.js')
    const { layoutPatches } = await import('/src/canvas-engine/layout/flowLayout.js')

    history.clear()

    // Section captions
    const heading = (id, x, y, w, content) => store.addShape({
      id,
      type: 'text',
      x,
      y,
      w,
      h: 28,
      props: { content, fontSize: 13, fontWeight: 600, fontFamily: 'sans', color: '#4A453F' },
    })

    // ── Section 1: UX-89 + UX-70 (top-left) ──────────────────────────────────
    heading('h-zorder', 60, 52, 560, 'UX-89 & UX-70 — Frame z-order, clipped group arrow & unclipped exit arrow')

    store.addShape({
      id: 'f-zorder',
      type: 'frame',
      x: 60,
      y: 112,
      w: 360,
      h: 236,
      props: { label: 'Frame (brought forward with child)', background: '#F6F3EC', stroke: '#D5CFC3', strokeWidth: 1.5, borderRadius: 12 },
    })
    store.addShape({
      id: 'z-child-a',
      type: 'note',
      parentId: 'f-zorder',
      x: 84,
      y: 146,
      w: 130,
      h: 74,
      props: { variant: 'card', color: '#FFFFFF', content: 'In-frame A', fontSize: 14 },
    })
    store.addShape({
      id: 'z-child-b',
      type: 'note',
      parentId: 'f-zorder',
      x: 266,
      y: 146,
      w: 130,
      h: 74,
      props: { variant: 'card', color: '#FFF4C8', content: 'In-frame B', fontSize: 14 },
    })
    const inGroupId = store.groupShapes(['z-child-a', 'z-child-b'], { id: 'g-inframe' })
    store.addShape({
      id: 'arr-inframe',
      type: 'arrow',
      parentId: inGroupId,
      x: 214,
      y: 183,
      w: 52,
      h: 2,
      props: {
        startX: 0, startY: 0, endX: 52, endY: 0,
        startBinding: { shapeId: 'z-child-a' },
        endBinding: { shapeId: 'z-child-b' },
        color: '#2F6F4E',
        strokeWidth: 2.5,
        routing: 'direct',
        arrowheadEnd: 'arrow',
      },
    })
    store.addShape({
      id: 'z-top',
      type: 'note',
      parentId: 'f-zorder',
      x: 100,
      y: 244,
      w: 158,
      h: 78,
      props: { variant: 'card', color: '#EAF2FA', content: 'Child above frame', fontSize: 14 },
    })
    store.addShape({
      id: 'z-outside',
      type: 'note',
      x: 472,
      y: 238,
      w: 144,
      h: 88,
      props: { variant: 'card', color: '#FFFFFF', content: 'Outside target', fontSize: 14 },
    })
    store.addShape({
      id: 'arr-leaving',
      type: 'arrow',
      parentId: 'f-zorder', // stale frame parentId — must still render unclipped!
      x: 258,
      y: 283,
      w: 214,
      h: 2,
      props: {
        startX: 0, startY: 0, endX: 214, endY: 0,
        startBinding: { shapeId: 'z-top' },
        endBinding: { shapeId: 'z-outside' },
        color: '#C24D2C',
        strokeWidth: 2.5,
        routing: 'direct',
        arrowheadEnd: 'arrow',
      },
    })
    // UX-89: child passed BEFORE frame
    store.bringToFront(['z-top', 'f-zorder'])
    const zOrderOk = live().shapes['z-top'].zIndex > live().shapes['f-zorder'].zIndex

    // ── Section 2: UX-72 (bottom-left) ───────────────────────────────────────
    heading('h-arrange', 60, 404, 560, 'UX-72 — Align top skips locked, carries frame child & refreshes arrow')

    store.addShape({
      id: 'arr-locked',
      type: 'note',
      x: 60,
      y: 454,
      w: 120,
      h: 74,
      locked: true,
      props: { variant: 'card', color: '#EFECE6', content: 'Locked (stays)', fontSize: 13 },
    })
    store.addShape({
      id: 'arr-a',
      type: 'note',
      x: 198,
      y: 514,
      w: 112,
      h: 74,
      props: { variant: 'card', color: '#FFFFFF', content: 'Aligned A', fontSize: 13 },
    })
    store.addShape({
      id: 'arr-b',
      type: 'note',
      x: 344,
      y: 590,
      w: 112,
      h: 74,
      props: { variant: 'card', color: '#FFFFFF', content: 'Aligned B', fontSize: 13 },
    })
    store.addShape({
      id: 'f-arrange',
      type: 'frame',
      x: 476,
      y: 584,
      w: 152,
      h: 126,
      props: { label: 'Moved frame', background: '#F6F3EC', stroke: '#D5CFC3', strokeWidth: 1.5, borderRadius: 12 },
    })
    store.addShape({
      id: 'f-arrange-child',
      type: 'note',
      parentId: 'f-arrange',
      x: 492,
      y: 620,
      w: 120,
      h: 68,
      props: { variant: 'card', color: '#FDE8E4', content: 'Child carried', fontSize: 13 },
    })
    store.addShape({
      id: 'arr-bound-arrange',
      type: 'arrow',
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      props: {
        startX: 0, startY: 0, endX: 1, endY: 1,
        startBinding: { shapeId: 'arr-a' },
        endBinding: { shapeId: 'arr-b' },
        color: '#3E5E7A',
        strokeWidth: 2,
        routing: 'direct',
        arrowheadEnd: 'arrow',
      },
    })
    const lockedBeforeY = live().shapes['arr-locked'].y
    const childOffsetBeforeY = live().shapes['f-arrange-child'].y - live().shapes['f-arrange'].y
    alignShapes(
      {
        getCurrentPageShapes: () => live().getCurrentPageShapes(),
        getShape: (id) => live().shapes[id],
        getShapePageBounds: (id) => live().getShapeBounds(id),
        updateShapes: (updates) => live().updateShapes(updates),
      },
      ['arr-locked', 'arr-a', 'arr-b', 'f-arrange', 'f-arrange-child', 'arr-bound-arrange'],
      'top',
    )
    const afterAlign = {
      lockedStayed: live().shapes['arr-locked'].y === lockedBeforeY,
      aTop: live().shapes['arr-a'].y,
      bTop: live().shapes['arr-b'].y,
      frameTop: live().shapes['f-arrange'].y,
      childOffsetAfterY: live().shapes['f-arrange-child'].y - live().shapes['f-arrange'].y,
      childOffsetBeforeY,
      arrowBox: {
        x: live().shapes['arr-bound-arrange'].x,
        y: live().shapes['arr-bound-arrange'].y,
        w: live().shapes['arr-bound-arrange'].w,
        h: live().shapes['arr-bound-arrange'].h,
      },
      arrowExpected: arrowPageBounds(live().shapes['arr-bound-arrange'], live().shapes),
    }

    // ── Section 3: UX-73 (top-right) ─────────────────────────────────────────
    heading('h-flow', 670, 52, 550, 'UX-73 — Auto-layout keeps groups, ignore badge & grow width')

    store.addShape({
      id: 'f-flow',
      type: 'frame',
      x: 670,
      y: 112,
      w: 540,
      h: 240,
      props: {
        label: 'Auto-layout stack',
        background: '#F6F3EC',
        stroke: '#D5CFC3',
        strokeWidth: 1.5,
        borderRadius: 12,
        layout: { mode: 'stack', gap: 16, padding: 18 },
      },
    })
    store.addShape({
      id: 'flow-ga',
      type: 'note',
      parentId: 'f-flow',
      x: 688,
      y: 130,
      w: 150,
      h: 58,
      props: { variant: 'card', color: '#FFFFFF', content: 'Group item 1', fontSize: 13 },
    })
    store.addShape({
      id: 'flow-gb',
      type: 'note',
      parentId: 'f-flow',
      x: 856,
      y: 130,
      w: 150,
      h: 58,
      props: { variant: 'card', color: '#FFFFFF', content: 'Group item 2', fontSize: 13 },
    })
    const flowGroupId = store.groupShapes(['flow-ga', 'flow-gb'], { id: 'g-inflow' })
    store.addShape({
      id: 'flow-row',
      type: 'frame',
      parentId: 'f-flow',
      x: 688,
      y: 154,
      w: 504,
      h: 88,
      props: {
        label: 'Nested row (overflowing grow item)',
        background: '#EFEAE0',
        stroke: '#D5CFC3',
        strokeWidth: 1,
        borderRadius: 8,
        layout: { mode: 'stack', direction: 'row', gap: 10, padding: 12 },
      },
    })
    store.addShape({
      id: 'flow-fixed',
      type: 'primitive',
      parentId: 'flow-row',
      x: 700,
      y: 166,
      w: 480,
      h: 54,
      props: { geo: 'rectangle', fill: '#FFFFFF', stroke: '#C8C1B4', strokeWidth: 1, label: 'Fixed (480 → scaled)', labelFontSize: 13, borderRadius: 8 },
    })
    store.addShape({
      id: 'flow-grow',
      type: 'primitive',
      parentId: 'flow-row',
      x: 1190,
      y: 166,
      w: 120,
      h: 54,
      props: { geo: 'rectangle', fill: '#DCECE3', stroke: '#5C9074', strokeWidth: 1.5, label: 'Grow', labelFontSize: 13, borderRadius: 8, layoutItem: { grow: 1 } },
    })
    store.addShape({
      id: 'flow-badge',
      type: 'primitive',
      parentId: 'flow-row',
      x: 990,
      y: 156,
      w: 76,
      h: 22,
      props: { geo: 'pill', fill: '#2F6F4E', stroke: 'none', label: 'Ignored', labelColor: '#FFFFFF', labelFontSize: 11, layoutItem: { ignore: true } },
    })
    const badgeBeforeY = live().shapes['flow-badge'].y
    const flowRowBeforeY = live().shapes['flow-row'].y
    const initialPatches = layoutPatches(Object.values(live().shapes))
    if (initialPatches.length) live().updateShapes(initialPatches)
    const flowAfter = {
      groupPatchW: initialPatches.find((p) => p.id === flowGroupId)?.w,
      remainingPatches: layoutPatches(Object.values(live().shapes)).length,
      growW: live().shapes['flow-grow'].w,
      badgeDy: live().shapes['flow-badge'].y - badgeBeforeY,
      rowDy: live().shapes['flow-row'].y - flowRowBeforeY,
    }

    // ── Section 4: UX-71 (bottom-right) ──────────────────────────────────────
    heading('h-paste', 670, 404, 540, 'UX-71 — Duplicated group remaps arrow & survives Undo → Redo')

    store.addShape({
      id: 'p-a',
      type: 'note',
      x: 670,
      y: 452,
      w: 184,
      h: 82,
      props: { variant: 'card', color: '#FFFFFF', content: 'Original A', fontSize: 14 },
    })
    store.addShape({
      id: 'p-b',
      type: 'note',
      x: 984,
      y: 452,
      w: 184,
      h: 82,
      props: { variant: 'card', color: '#FFFFFF', content: 'Original B', fontSize: 14 },
    })
    store.addShape({
      id: 'p-arr',
      type: 'arrow',
      x: 854,
      y: 493,
      w: 130,
      h: 2,
      props: {
        startX: 0, startY: 0, endX: 130, endY: 0,
        startBinding: { shapeId: 'p-a' },
        endBinding: { shapeId: 'p-b' },
        color: '#2A2928',
        strokeWidth: 2.5,
        routing: 'direct',
        arrowheadEnd: 'arrow',
      },
    })
    const origGroupId = store.groupShapes(['p-a', 'p-b'], { id: 'g-orig' })
    history.clear()

    const cur = live().shapes
    const { oldToNew } = pasteShapeCopies(
      { getState: live },
      [cur['p-arr'], cur['p-b'], cur['p-a'], cur[origGroupId]],
      { dx: 0, dy: 140, label: 'Duplicate' },
    )
    const copyG = oldToNew.get(origGroupId)
    const copyA = oldToNew.get('p-a')
    const copyB = oldToNew.get('p-b')
    const copyArr = oldToNew.get('p-arr')
    live().updateShape(copyA, { props: { content: 'Copy A (remapped)', color: '#EAF2FA' } })
    live().updateShape(copyB, { props: { content: 'Copy B (remapped)', color: '#EAF2FA' } })

    // Undo -> Redo round-trip via history
    live().setSelection([copyG])
    return {
      zOrderOk,
      afterAlign,
      flowAfter,
      copyG,
      copyA,
      copyB,
      copyArr,
    }
  })

  // Undo & Redo with real keyboard shortcuts (UX-71)
  await page.keyboard.press(`${MOD}+z`)
  await expect.poll(() => page.evaluate((id) => Boolean(window.__canvasStore().shapes[id]), results.copyG)).toBe(false)
  await page.keyboard.press(`${MOD}+Shift+z`)
  await expect.poll(() => page.evaluate((id) => Boolean(window.__canvasStore().shapes[id]), results.copyG)).toBe(true)

  const afterRedo = await page.evaluate(({ copyG, copyA, copyB, copyArr }) => {
    const s = window.__canvasStore().shapes
    const inframeArrowEl = document.querySelector('.nce-arrow-layer g[data-id="arr-inframe"]')
    const leavingArrowEl = document.querySelector('.nce-arrow-layer g[data-id="arr-leaving"]')
    const zTopEl = document.querySelector('.nce-shape[data-id="z-top"]')
    const rect = zTopEl?.getBoundingClientRect()
    const topHit = rect ? document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) : null
    return {
      aParent: s[copyA]?.parentId,
      bParent: s[copyB]?.parentId,
      arrParent: s[copyArr]?.parentId,
      arrStart: s[copyArr]?.props?.startBinding?.shapeId,
      arrEnd: s[copyArr]?.props?.endBinding?.shapeId,
      inframeClipped: Boolean(inframeArrowEl?.closest('[clip-path]')),
      leavingClipped: Boolean(leavingArrowEl?.closest('[clip-path]')),
      hitChild: topHit?.closest?.('.nce-shape')?.dataset?.id ?? null,
    }
  }, results)

  // Assertions
  expect(results.zOrderOk).toBe(true)
  expect(afterRedo.hitChild).toBe('z-top')

  expect(afterRedo.inframeClipped).toBe(true)
  expect(afterRedo.leavingClipped).toBe(false)

  expect(results.afterAlign.lockedStayed).toBe(true)
  expect(results.afterAlign.aTop).toBe(514)
  expect(results.afterAlign.bTop).toBe(514)
  expect(results.afterAlign.frameTop).toBe(514)
  expect(results.afterAlign.childOffsetAfterY).toBe(results.afterAlign.childOffsetBeforeY)
  expect(results.afterAlign.arrowBox.x).toBeCloseTo(results.afterAlign.arrowExpected.x, 1)
  expect(results.afterAlign.arrowBox.y).toBeCloseTo(results.afterAlign.arrowExpected.y, 1)

  expect(results.flowAfter.groupPatchW).toBeUndefined()
  expect(results.flowAfter.remainingPatches).toBe(0)
  expect(results.flowAfter.growW).toBeGreaterThan(60)
  expect(results.flowAfter.badgeDy).toBe(results.flowAfter.rowDy)

  expect(afterRedo.aParent).toBe(results.copyG)
  expect(afterRedo.bParent).toBe(results.copyG)
  expect(afterRedo.arrParent).toBe(results.copyG)
  expect(afterRedo.arrStart).toBe(results.copyA)
  expect(afterRedo.arrEnd).toBe(results.copyB)

  // Clear selection and dismiss undo/redo notice so headings are unobstructed in the 2x proof PNG.
  await page.evaluate(() => window.__canvasStore().clearSelection())
  const dismiss = page.locator('.a6-notice__dismiss').first()
  if (await dismiss.isVisible().catch(() => false)) {
    await dismiss.click()
    await expect(dismiss).toBeHidden()
  }
  await expect(page.locator('.nce-arrow-layer g[data-id="arr-leaving"]')).toBeVisible()
  await expect(page.locator(`.nce-arrow-layer g[data-id="${results.copyArr}"]`)).toBeVisible()
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))

  await page.screenshot({ path: proofPath('ux-layout-zorder-groups-after.png') })
})
