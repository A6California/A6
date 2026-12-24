import { expect, test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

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

async function centerOf(page, id) {
  const box = await page.locator(`.nce-shape[data-id="${id}"]`).boundingBox()
  if (!box) throw new Error(`Shape ${id} not found on screen`)
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }
}

test.describe('persistent canvas groups', () => {
  test('Cmd+G groups shapes, moves together, drills in on double-click, resizes corner proportionally, and ungroups', async ({ page }) => {
    await openReadyBoard(page)

    await page.evaluate(() => {
      const store = window.__canvasStore()
      store.addShape({
        id: 'note-a',
        type: 'note',
        x: 120,
        y: 120,
        w: 200,
        h: 160,
        props: { variant: 'sticky', color: 'yellow', content: 'Problem framing', fontSize: 18 },
      })
      store.addShape({
        id: 'note-b',
        type: 'note',
        x: 380,
        y: 160,
        w: 200,
        h: 160,
        props: { variant: 'sticky', color: 'blue', content: 'Key evidence', fontSize: 18 },
      })
      store.addShape({
        id: 'loose-note',
        type: 'note',
        x: 900,
        y: 160,
        w: 200,
        h: 160,
        props: { variant: 'sticky', color: 'green', content: 'Outside note', fontSize: 18 },
      })
      store.setSelection(['note-a', 'note-b'])
    })

    // 1. Group via Cmd/Ctrl+G
    await page.keyboard.press(`${MOD}+g`)
    const groupId = await page.evaluate(() => {
      const s = window.__canvasStore()
      const [sel] = [...s.selectedIds]
      return s.shapes[sel]?.type === 'group' ? sel : null
    })
    expect(groupId).toBeTruthy()

    const groupMeta = await page.evaluate((gid) => {
      const s = window.__canvasStore()
      return {
        aParent: s.shapes['note-a']?.parentId,
        bParent: s.shapes['note-b']?.parentId,
        looseParent: s.shapes['loose-note']?.parentId,
        group: s.shapes[gid],
      }
    }, groupId)
    expect(groupMeta.aParent).toBe(groupId)
    expect(groupMeta.bParent).toBe(groupId)
    expect(groupMeta.looseParent).toBeNull()

    // Corner handles are visible; edge handles are hidden for groups (FigJam/Miro style)
    const visibleAnchors = await page.evaluate(() => {
      const els = [...document.querySelectorAll('.nce-selection-layer [data-resize-anchor]')]
      return els
        .filter((el) => {
          const rect = el.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0
        })
        .map((el) => el.getAttribute('data-resize-anchor'))
        .sort()
    })
    expect(visibleAnchors).toEqual(['ne', 'nw', 'se', 'sw'])

    // 2. Click outside, then single-click member -> selects outermost group
    const loose = await centerOf(page, 'loose-note')
    await page.mouse.click(loose.x, loose.y)
    await expect.poll(() => page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual(['loose-note'])

    const noteA = await centerOf(page, 'note-a')
    await page.mouse.click(noteA.x, noteA.y)
    await expect.poll(() => page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual([groupId])

    // 3. Drag group -> both children move together by the same delta
    const beforeDrag = await page.evaluate(() => {
      const s = window.__canvasStore()
      return {
        ax: s.shapes['note-a'].x,
        ay: s.shapes['note-a'].y,
        bx: s.shapes['note-b'].x,
        by: s.shapes['note-b'].y,
      }
    })
    await page.mouse.move(noteA.x, noteA.y)
    await page.mouse.down()
    await page.mouse.move(noteA.x + 80, noteA.y + 60, { steps: 6 })
    await page.mouse.up()

    const afterDrag = await page.evaluate(() => {
      const s = window.__canvasStore()
      return {
        ax: s.shapes['note-a'].x,
        ay: s.shapes['note-a'].y,
        bx: s.shapes['note-b'].x,
        by: s.shapes['note-b'].y,
      }
    })
    expect(Math.round(afterDrag.ax - beforeDrag.ax)).toBeGreaterThanOrEqual(70)
    expect(Math.round(afterDrag.bx - beforeDrag.bx)).toBeCloseTo(Math.round(afterDrag.ax - beforeDrag.ax), 0)
    expect(Math.round(afterDrag.by - beforeDrag.by)).toBeCloseTo(Math.round(afterDrag.ay - beforeDrag.ay), 0)

    // 4. Corner-handle proportional resize scales boxes while preserving fontSize
    const beforeResize = await page.evaluate((gid) => {
      const s = window.__canvasStore()
      return {
        gw: s.shapes[gid].w,
        gh: s.shapes[gid].h,
        aw: s.shapes['note-a'].w,
        bw: s.shapes['note-b'].w,
        aFont: s.shapes['note-a'].props.fontSize,
        bFont: s.shapes['note-b'].props.fontSize,
      }
    }, groupId)

    const seHandle = page.locator('.nce-selection-layer [data-resize-anchor="se"]').first()
    const seBox = await seHandle.boundingBox()
    expect(seBox).toBeTruthy()
    await page.mouse.move(seBox.x + seBox.width / 2, seBox.y + seBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(seBox.x + seBox.width / 2 + 120, seBox.y + seBox.height / 2 + 60, { steps: 6 })
    await page.mouse.up()

    const afterResize = await page.evaluate((gid) => {
      const s = window.__canvasStore()
      return {
        gw: s.shapes[gid].w,
        gh: s.shapes[gid].h,
        aw: s.shapes['note-a'].w,
        bw: s.shapes['note-b'].w,
        aFont: s.shapes['note-a'].props.fontSize,
        bFont: s.shapes['note-b'].props.fontSize,
      }
    }, groupId)
    expect(afterResize.gw).toBeGreaterThan(beforeResize.gw + 80)
    expect(afterResize.aw).toBeGreaterThan(beforeResize.aw + 20)
    expect(afterResize.bw).toBeGreaterThan(beforeResize.bw + 20)
    // Typography stays crisp — font sizes are not scaled
    expect(afterResize.aFont).toBe(beforeResize.aFont)
    expect(afterResize.bFont).toBe(beforeResize.bFont)

    // 5. Double-click drills into the group (dashed outline + direct child selected)
    const noteBPos = await centerOf(page, 'note-b')
    await page.mouse.dblclick(noteBPos.x, noteBPos.y)
    await expect.poll(() => page.evaluate(() => ({
      activeGroupId: window.__canvasStore().activeGroupId,
      selected: [...window.__canvasStore().selectedIds],
    }))).toEqual({ activeGroupId: groupId, selected: ['note-b'] })
    await expect(page.locator('.nce-active-group-outline')).toBeVisible()

    // Capture proof screenshot showing drilled-in group dashed outline + selected member
    await page.screenshot({ path: proofPath('canvas-groups.png') })

    // Esc steps back out to the group
    await page.keyboard.press('Escape')
    await expect.poll(() => page.evaluate(() => ({
      activeGroupId: window.__canvasStore().activeGroupId,
      selected: [...window.__canvasStore().selectedIds],
    }))).toEqual({ activeGroupId: null, selected: [groupId] })

    // Right-click menu offers Ungroup for a selected group and ungroups on click
    const noteAPost = await centerOf(page, 'note-a')
    await page.mouse.click(noteAPost.x, noteAPost.y, { button: 'right' })
    const ungroupBtn = page.getByTestId('nce-ctx-ungroup')
    await expect(ungroupBtn).toBeVisible()
    await ungroupBtn.click()
    await expect.poll(() => page.evaluate((gid) => {
      const s = window.__canvasStore()
      return {
        groupExists: Boolean(s.shapes[gid]),
        aParent: s.shapes['note-a']?.parentId,
        bParent: s.shapes['note-b']?.parentId,
        selected: [...s.selectedIds].sort(),
      }
    }, groupId)).toEqual({
      groupExists: false,
      aParent: null,
      bParent: null,
      selected: ['note-a', 'note-b'],
    })

    // 6. Re-group with Cmd/Ctrl+G, then ungroup via Shift+Cmd/Ctrl+G shortcut
    await page.keyboard.press(`${MOD}+g`)
    const groupId2 = await page.evaluate(() => {
      const s = window.__canvasStore()
      const [sel] = [...s.selectedIds]
      return s.shapes[sel]?.type === 'group' ? sel : null
    })
    expect(groupId2).toBeTruthy()
    await page.keyboard.press(`${MOD}+Shift+g`)
    await expect.poll(() => page.evaluate((gid) => {
      const s = window.__canvasStore()
      return {
        groupExists: Boolean(s.shapes[gid]),
        aParent: s.shapes['note-a']?.parentId,
        bParent: s.shapes['note-b']?.parentId,
        selected: [...s.selectedIds].sort(),
      }
    }, groupId2)).toEqual({
      groupExists: false,
      aParent: null,
      bParent: null,
      selected: ['note-a', 'note-b'],
    })
  })

  test('grouping a mind-map node with another item auto-includes the whole mind-map', async ({ page }) => {
    await openReadyBoard(page)

    await page.evaluate(() => {
      const store = window.__canvasStore()
      store.addShape({
        id: 'mm-root',
        type: 'mindnode',
        x: 120,
        y: 200,
        w: 160,
        h: 44,
        props: { label: 'Root' },
        meta: { mindmap: { mapId: 'map-1', parentId: null, order: 0, author: 'human' } },
      })
      store.addShape({
        id: 'mm-child',
        type: 'mindnode',
        x: 340,
        y: 200,
        w: 160,
        h: 44,
        props: { label: 'Child' },
        meta: { mindmap: { mapId: 'map-1', parentId: 'mm-root', order: 0, author: 'human' } },
      })
      store.addShape({
        id: 'side-note',
        type: 'note',
        x: 120,
        y: 300,
        w: 200,
        h: 120,
        props: { variant: 'sticky', color: 'yellow', content: 'Summary note' },
      })
      // Select only the mind-map root + side note
      store.setSelection(['mm-root', 'side-note'])
    })

    await page.keyboard.press(`${MOD}+g`)

    const result = await page.evaluate(() => {
      const s = window.__canvasStore()
      const [gid] = [...s.selectedIds]
      return {
        groupType: s.shapes[gid]?.type,
        rootParent: s.shapes['mm-root']?.parentId,
        childParent: s.shapes['mm-child']?.parentId,
        noteParent: s.shapes['side-note']?.parentId,
      }
    })
    expect(result.groupType).toBe('group')
    expect(result.rootParent).toBeTruthy()
    expect(result.childParent).toBe(result.rootParent)
    expect(result.noteParent).toBe(result.rootParent)
  })
})
