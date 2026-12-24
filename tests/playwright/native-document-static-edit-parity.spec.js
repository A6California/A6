/**
 * Visual parity and stroke-selection regression suite for resting DocumentShape vs live TipTap
 * and zoom-independent arrow hit paths.
 */
import { test, expect } from '@playwright/test'
import { benchUrl } from './helpers/bench.js'

test.use({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2 })

const RICH_HTML = [
  '<h1>Heading One</h1>',
  '<h2>Heading Two</h2>',
  '<h3>Heading Three</h3>',
  '<p>Body copy with <strong>bold</strong>, <em>italic</em>, <u>underline</u>, <mark>default highlight</mark>, <mark data-color="#bde0fe">blue highlight</mark>, <code>inlineCode()</code>, and <a href="https://example.com">external link</a>.</p>',
  '<p></p>',
  '<ul><li><p>Bullet item one</p></li><li><p>Bullet item two</p></li></ul>',
  '<ol><li><p>Numbered one</p></li><li><p>Numbered two</p></li></ol>',
  '<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>Compact done task</p></li><li data-type="taskItem" data-checked="false"><p>Compact open task</p></li></ul>',
  '<blockquote><p>A crisp editorial blockquote.</p></blockquote>',
  '<hr>',
  '<table><thead><tr><th>Metric</th><th>Value</th></tr></thead><tbody><tr><td>Pan</td><td>1.77ms</td></tr></tbody></table>',
].join('')

const RESEARCH_HTML = [
  '<h1>Research Report Title</h1>',
  '<p class="a6-doc-meta">Research by A6 · December 2026</p>',
  '<p>Key claim supported by literature<sup class="a6-cite"><a href="#src-1" title="Paper One">1</a></sup><span class="a6-cite-sep">,</span><sup class="a6-cite"><a href="#src-2" title="Paper Two">2</a></sup>.</p>',
  '<blockquote class="a6-callout"><p>Callout finding worth stopping on.</p></blockquote>',
  '<blockquote class="a6-pullquote"><p>Editorial pull quote.</p></blockquote>',
  '<p class="a6-margin-note">Margin note reading.</p>',
  '<ol class="a6-sources"><li id="src-1"><a href="https://example.com/1">Source One</a></li><li id="src-2"><a href="https://example.com/2">Source Two</a></li></ol>',
].join('')

async function settleRafs(page, count = 3) {
  await page.evaluate((n) => new Promise((resolve) => {
    let left = n
    const step = () => {
      left -= 1
      if (left <= 0) resolve()
      else requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  }), count)
}

async function openReadyCanvas(page) {
  await page.goto(benchUrl('test=1'), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => typeof window.__canvasStore === 'function')
  await page.evaluate(() => document.fonts?.ready)
  await page.addStyleTag({
    content: [
      '.a6-parity-hide .ProseMirror { caret-color: transparent !important; }',
      '.a6-parity-hide #nce-writing-toolbar-root { display: none !important; }',
    ].join('\n'),
  })
}

async function inspectDocBlocks(page, id) {
  return page.evaluate((shapeId) => {
    const root = document.querySelector(`[data-doc-id="${shapeId}"]`)
    const scroll = root?.querySelector('.nce-document__scroll')
    const pm = root?.querySelector('.nce-document__content .ProseMirror')
    if (!root || !scroll || !pm) return null
    const base = scroll.getBoundingClientRect()
    return Array.from(pm.querySelectorAll('h1, h2, h3, p, ul, ol, li, blockquote, hr, table')).map((el, idx) => {
      const r = el.getBoundingClientRect()
      return {
        idx,
        tag: el.tagName.toLowerCase(),
        text: (el.textContent || '').replace(/\s+/g, ' ').trim(),
        top: Number((r.top - base.top).toFixed(2)),
        height: Number(r.height.toFixed(2)),
      }
    })
  }, id)
}

async function pixelDiffPct(page, bufA, bufB) {
  return page.evaluate(async ({ a, b }) => {
    const loadImg = (src) => new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = reject
      img.src = `data:image/png;base64,${src}`
    })
    const [imgA, imgB] = await Promise.all([loadImg(a), loadImg(b)])
    const w = Math.max(imgA.width, imgB.width)
    const h = Math.max(imgA.height, imgB.height)
    const sample = (img) => {
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      const ctx = c.getContext('2d')
      ctx.drawImage(img, 0, 0)
      return ctx.getImageData(0, 0, w, h).data
    }
    const da = sample(imgA)
    const db = sample(imgB)
    let diff = 0
    for (let i = 0; i < da.length; i += 4) {
      if (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]) > 12) {
        diff += 1
      }
    }
    return Number(((diff / (w * h)) * 100).toFixed(3))
  }, { a: bufA.toString('base64'), b: bufB.toString('base64') })
}

test('rich document card matches live TipTap layout and pixels at rest and after Esc', async ({ page }) => {
  await openReadyCanvas(page)
  await page.evaluate((html) => {
    const s = window.__canvasStore()
    s.reset()
    s.setCamera({ x: 0, y: 0, z: 1 })
    s.addShape({
      id: 'parity-doc-rich',
      type: 'document',
      x: 60,
      y: 30,
      w: 480,
      h: 890,
      props: { title: 'Rich Parity', content: html, htmlContent: html, background: '#FFFFFF' },
    })
  }, RICH_HTML)

  await page.waitForSelector('[data-doc-id="parity-doc-rich"] .nce-document__static')
  await settleRafs(page, 3)

  const restState = await page.evaluate(() => {
    const root = document.querySelector('[data-doc-id="parity-doc-rich"]')
    const boxes = Array.from(root.querySelectorAll('input[type="checkbox"]'))
    return {
      checkboxCount: boxes.length,
      checkedStates: boxes.map((b) => b.checked),
      hasA6Table: Boolean(root.querySelector('table.a6-table')),
    }
  })
  expect(restState.checkboxCount).toBe(2)
  expect(restState.checkedStates).toEqual([true, false])
  expect(restState.hasA6Table).toBe(true)

  const scroll = page.locator('[data-doc-id="parity-doc-rich"] .nce-document__scroll')
  const restBlocks = await inspectDocBlocks(page, 'parity-doc-rich')
  const restPng = await scroll.screenshot()

  await page.evaluate(() => {
    document.documentElement.classList.add('a6-parity-hide')
    window.__canvasStore().setEditingId('parity-doc-rich')
  })
  await page.waitForSelector('[data-doc-id="parity-doc-rich"] .ProseMirror[contenteditable="true"]')
  await settleRafs(page, 4)
  await page.evaluate(() => {
    window.getSelection()?.removeAllRanges()
    const el = document.querySelector('[data-doc-id="parity-doc-rich"] .nce-document__scroll')
    if (el) el.scrollTop = 0
  })
  await settleRafs(page, 2)

  const editBlocks = await inspectDocBlocks(page, 'parity-doc-rich')
  const editPng = await scroll.screenshot()

  // TipTap's TrailingNode may append one empty trailing <p> after a final table/list; all content blocks must align 1:1.
  expect(editBlocks.length - restBlocks.length).toBeGreaterThanOrEqual(0)
  expect(editBlocks.length - restBlocks.length).toBeLessThanOrEqual(1)
  expect(editBlocks.slice(restBlocks.length).every((b) => b.tag === 'p' && b.text === '')).toBe(true)
  for (let i = 0; i < restBlocks.length; i += 1) {
    expect(editBlocks[i].tag).toBe(restBlocks[i].tag)
    expect(Math.abs(editBlocks[i].top - restBlocks[i].top)).toBeLessThanOrEqual(1)
    expect(Math.abs(editBlocks[i].height - restBlocks[i].height)).toBeLessThanOrEqual(1)
  }

  const diffRestVsEdit = await pixelDiffPct(page, restPng, editPng)
  expect(diffRestVsEdit).toBeLessThan(0.25)

  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-doc-id="parity-doc-rich"] .nce-document__static')
  await settleRafs(page, 3)

  expect(await page.locator('[data-doc-id="parity-doc-rich"] input[type="checkbox"]').count()).toBe(2)
  const afterExitPng = await scroll.screenshot()
  const diffAfterVsEdit = await pixelDiffPct(page, afterExitPng, editPng)
  expect(diffAfterVsEdit).toBeLessThan(0.25)
})

test('research report preserves citation links, source ids, and pill chrome at rest', async ({ page }) => {
  await openReadyCanvas(page)
  await page.evaluate((html) => {
    const s = window.__canvasStore()
    s.reset()
    s.setCamera({ x: 0, y: 0, z: 1 })
    s.addShape({
      id: 'parity-doc-research',
      type: 'document',
      x: 60,
      y: 30,
      w: 500,
      h: 740,
      props: { title: 'Research Report Title', content: html, htmlContent: html, background: '#FFFFFF' },
      meta: { a6Kind: 'research-report' },
    })
  }, RESEARCH_HTML)

  await page.waitForSelector('[data-doc-id="parity-doc-research"] .nce-document__static')
  await settleRafs(page, 3)

  const restMeta = await page.evaluate(() => {
    const root = document.querySelector('[data-doc-id="parity-doc-research"]')
    const citeLink = root.querySelector('a[href="#src-1"]')
    const srcLi = root.querySelector('li#src-1')
    return {
      hasSrc1Href: Boolean(citeLink),
      hasSrc2Href: Boolean(root.querySelector('a[href="#src-2"]')),
      hasSrc1Id: Boolean(srcLi),
      hasSrc2Id: Boolean(root.querySelector('li#src-2')),
      pillUnderline: citeLink ? getComputedStyle(citeLink).textDecorationLine : null,
    }
  })
  expect(restMeta).toEqual({
    hasSrc1Href: true,
    hasSrc2Href: true,
    hasSrc1Id: true,
    hasSrc2Id: true,
    pillUnderline: 'none',
  })

  const scroll = page.locator('[data-doc-id="parity-doc-research"] .nce-document__scroll')
  const restBlocks = await inspectDocBlocks(page, 'parity-doc-research')
  const restPng = await scroll.screenshot()

  await page.evaluate(() => {
    document.documentElement.classList.add('a6-parity-hide')
    window.__canvasStore().setEditingId('parity-doc-research')
  })
  await page.waitForSelector('[data-doc-id="parity-doc-research"] .ProseMirror[contenteditable="true"]')
  await settleRafs(page, 4)
  await page.evaluate(() => {
    window.getSelection()?.removeAllRanges()
    const el = document.querySelector('[data-doc-id="parity-doc-research"] .nce-document__scroll')
    if (el) el.scrollTop = 0
  })
  await settleRafs(page, 2)

  const editBlocks = await inspectDocBlocks(page, 'parity-doc-research')
  const editPng = await scroll.screenshot()

  // TipTap's TrailingNode may append one empty trailing <p> after a final table/list; all content blocks must align 1:1.
  expect(editBlocks.length - restBlocks.length).toBeGreaterThanOrEqual(0)
  expect(editBlocks.length - restBlocks.length).toBeLessThanOrEqual(1)
  expect(editBlocks.slice(restBlocks.length).every((b) => b.tag === 'p' && b.text === '')).toBe(true)
  for (let i = 0; i < restBlocks.length; i += 1) {
    expect(editBlocks[i].tag).toBe(restBlocks[i].tag)
    expect(Math.abs(editBlocks[i].top - restBlocks[i].top)).toBeLessThanOrEqual(1)
    expect(Math.abs(editBlocks[i].height - restBlocks[i].height)).toBeLessThanOrEqual(1)
  }

  const diffRestVsEdit = await pixelDiffPct(page, restPng, editPng)
  expect(diffRestVsEdit).toBeLessThan(0.25)
})

test('straight, curved, and elbow arrow strokes select across zooms and double-click opens label input', async ({ page }) => {
  await openReadyCanvas(page)
  await page.evaluate(() => {
    const s = window.__canvasStore()
    s.reset()
    s.setCurrentTool('select')
    const mkNote = (id, x, y) => s.addShape({
      id, type: 'note', x, y, w: 120, h: 90,
      props: { content: id, color: '#F5CA49' },
    })
    mkNote('a1', 120, 120); mkNote('a2', 420, 120)
    mkNote('b1', 120, 290); mkNote('b2', 420, 290)
    mkNote('c1', 120, 480); mkNote('c2', 420, 480)
    mkNote('obs', 260, 475)

    s.addShape({
      id: 'arrow-straight', type: 'arrow', x: 240, y: 165, w: 180, h: 1,
      props: { startX: 0, startY: 0, endX: 180, endY: 0, startBinding: { shapeId: 'a1' }, endBinding: { shapeId: 'a2' }, strokeWidth: 2, arrowheadEnd: 'arrow', color: '#2A2928' },
    })
    s.addShape({
      id: 'arrow-curved', type: 'arrow', x: 240, y: 335, w: 180, h: 60,
      props: { startX: 0, startY: 0, endX: 180, endY: 0, bend: 0.35, startBinding: { shapeId: 'b1' }, endBinding: { shapeId: 'b2' }, strokeWidth: 2, arrowheadEnd: 'arrow', color: '#2A2928' },
    })
    s.addShape({
      id: 'arrow-elbow', type: 'arrow', x: 240, y: 525, w: 180, h: 80,
      props: { startX: 0, startY: 0, endX: 180, endY: 0, routing: 'elbow', startBinding: { shapeId: 'c1' }, endBinding: { shapeId: 'c2' }, strokeWidth: 2, arrowheadEnd: 'arrow', color: '#2A2928' },
    })
  })
  await settleRafs(page, 3)

  for (const zoom of [0.5, 1.0, 1.8]) {
    await page.evaluate((z) => {
      const s = window.__canvasStore()
      s.setCamera({ x: z < 1 ? 150 : 0, y: z < 1 ? 100 : -40, z })
      s.clearSelection()
    }, zoom)
    await settleRafs(page, 3)

    for (const arrowId of ['arrow-straight', 'arrow-curved', 'arrow-elbow']) {
      await page.evaluate(() => window.__canvasStore().clearSelection())
      await settleRafs(page, 2)
      const pt = await page.evaluate((id) => {
        const g = document.querySelector(`.nce-arrow[data-id="${id}"]`)
        const pathEl = g?.querySelector('g > path') || g?.querySelector('path.nce-arrow-hit')
        if (!pathEl || typeof pathEl.getTotalLength !== 'function') return null
        const p = pathEl.getPointAtLength(pathEl.getTotalLength() * 0.5)
        const ctm = pathEl.getScreenCTM()
        const sp = new DOMPoint(p.x, p.y).matrixTransform(ctm)
        return { x: sp.x, y: sp.y }
      }, arrowId)
      expect(pt).toBeTruthy()
      await page.mouse.click(pt.x, pt.y)
      await expect.poll(() => page.evaluate(() => [...window.__canvasStore().selectedIds])).toEqual([arrowId])
    }
  }

  await page.evaluate(() => {
    const s = window.__canvasStore()
    s.setCamera({ x: 0, y: 0, z: 1 })
    s.clearSelection()
  })
  await settleRafs(page, 2)
  const dblPt = await page.evaluate(() => {
    const g = document.querySelector('.nce-arrow[data-id="arrow-straight"]')
    const pathEl = g?.querySelector('g > path') || g?.querySelector('path.nce-arrow-hit')
    const p = pathEl.getPointAtLength(pathEl.getTotalLength() * 0.5)
    const sp = new DOMPoint(p.x, p.y).matrixTransform(pathEl.getScreenCTM())
    return { x: sp.x, y: sp.y }
  })
  await page.mouse.dblclick(dblPt.x, dblPt.y)
  await expect(page.locator('.nce-arrow-label-input')).toBeVisible()
})
