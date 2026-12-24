/**
 * Live DOM height measurement & smooth growth parity across sticky notes and cards.
 *
 * Verifies:
 *  - Brand-new toolbar sticky grows smoothly across returns and Shift+Enter without finalize jump
 *  - Word-by-word and line-by-line note/card growth never scrolls, lags, prematurely grows, or jumps on finalize (including >800px)
 *  - Word-by-word growth and edit-to-view parity hold across zoomed-out and zoomed-in canvas scales (0.57 and 1.4)
 */
import { test, expect } from '@playwright/test'
import { benchUrl } from './helpers/bench.js'

test.use({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2 })
test.describe.configure({ mode: 'serial' })

const TOL_PX = 0.5
const EMPTY_CLICK = { x: 1320, y: 860 }

async function settle(page, count = 3) {
  await page.evaluate(
    (n) =>
      document.fonts.ready.then(
        () =>
          new Promise((resolve) => {
            let left = n
            const tick = () => {
              left -= 1
              if (left <= 0) resolve()
              else requestAnimationFrame(tick)
            }
            requestAnimationFrame(tick)
          }),
      ),
    count,
  )
}

async function openReadyCanvas(page) {
  await page.goto(benchUrl('test=1'), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => typeof window.__canvasStore === 'function')
  await settle(page, 3)
}

async function resetBoard(page, zoom = 1) {
  await page.evaluate((z) => {
    const store = window.__canvasStore()
    store.reset()
    store.setEditingId(null)
    store.clearSelection()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z })
  }, zoom)
  await settle(page, 2)
}

async function placeByTool(page, tool, screenX = 420, screenY = 380) {
  const before = await page.evaluate((t) => {
    const store = window.__canvasStore()
    store.setCurrentTool(t)
    return Object.keys(store.shapes)
  }, tool)
  await page.mouse.click(screenX, screenY)
  await page.waitForFunction(
    (prev) => Object.keys(window.__canvasStore().shapes).some((id) => !prev.includes(id)),
    before,
    { timeout: 5000 },
  )
  const id = await page.evaluate((prev) => {
    const store = window.__canvasStore()
    return Object.keys(store.shapes).find((k) => !prev.includes(k))
  }, before)
  await page.waitForSelector(`.nce-shape[data-id="${id}"] .ProseMirror[contenteditable="true"]`, {
    timeout: 5000,
  })
  await page.locator(`.nce-shape[data-id="${id}"] .ProseMirror`).click()
  await settle(page, 3)
  return id
}

async function enterEditByDblClick(page, id) {
  const shape = page.locator(`.nce-shape[data-id="${id}"]`)
  const box = await shape.boundingBox()
  expect(box).toBeTruthy()
  await page.mouse.dblclick(box.x + box.width / 2, box.y + Math.min(48, box.height / 2))
  await page.waitForSelector(`.nce-shape[data-id="${id}"] .ProseMirror[contenteditable="true"]`, {
    timeout: 5000,
  })
  await expect.poll(() => page.evaluate(() => window.__canvasStore().editingId)).toBe(id)
  await settle(page, 3)
}

async function exitEditByClick(page, id) {
  await page.mouse.click(EMPTY_CLICK.x, EMPTY_CLICK.y)
  await expect.poll(() => page.evaluate(() => window.__canvasStore().editingId)).toBeFalsy()
  await page.waitForFunction(
    (shapeId) => !document.querySelector(`.nce-shape[data-id="${shapeId}"] .ProseMirror[contenteditable="true"]`),
    id,
    { timeout: 5000 },
  )
  await settle(page, 3)
}

async function measureSurface(page, id) {
  return page.evaluate((shapeId) => {
    const store = window.__canvasStore()
    const shape = store.shapes[shapeId]
    const root = document.querySelector(`.nce-shape[data-id="${shapeId}"]`)
    const frame = root?.querySelector('.nce-note, .nce-text, .nce-document')
    const surface =
      root?.querySelector('.ProseMirror') ||
      root?.querySelector('.nce-note__body, .nce-text__content, .nce-document__static')
    const wrap = root?.querySelector('.nce-note__tiptap-wrap, .nce-document__scroll')
    if (!frame || !surface) return null
    const fr = frame.getBoundingClientRect()
    const z = fr.width / frame.offsetWidth || 1
    const chars = []
    const lineTops = []
    let maxBottom = 0
    const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    let node
    while ((node = walker.nextNode())) {
      const text = node.textContent || ''
      for (let i = 0; i < text.length; i += 1) {
        if (/[\s\u200b]/.test(text[i])) continue
        range.setStart(node, i)
        range.setEnd(node, i + 1)
        const r = range.getBoundingClientRect()
        if (!r.width && !r.height) continue
        const x = Number(((r.left - fr.left) / z).toFixed(2))
        const y = Number(((r.top - fr.top) / z).toFixed(2))
        const b = Number(((r.bottom - fr.top) / z).toFixed(2))
        maxBottom = Math.max(maxBottom, b)
        chars.push({ ch: text[i], x, y })
        const prev = lineTops[lineTops.length - 1]
        if (prev === undefined || Math.abs(prev - y) > 2) lineTops.push(y)
      }
    }
    const ps = Array.from(surface.querySelectorAll('p'))
    const emptyPs = ps.filter((p) => (p.textContent || '').trim() === '').length
    return {
      h: shape?.h ?? 0,
      w: shape?.w ?? 0,
      scrollTop: wrap?.scrollTop ?? 0,
      scrollH: wrap?.scrollHeight ?? surface.scrollHeight,
      clientH: wrap?.clientHeight ?? frame.clientHeight,
      maxBottom,
      chars,
      lineTops,
      pCount: ps.length,
      emptyPs,
      html: shape?.props?.htmlContent ?? shape?.props?.content ?? '',
    }
  }, id)
}

function glyphDrift(a, b, tol = TOL_PX) {
  const issues = []
  if (a.chars.length !== b.chars.length) {
    issues.push(`char count ${a.chars.length} vs ${b.chars.length}`)
  }
  const n = Math.min(a.chars.length, b.chars.length)
  for (let i = 0; i < n; i += 1) {
    const dx = Math.abs(b.chars[i].x - a.chars[i].x)
    const dy = Math.abs(b.chars[i].y - a.chars[i].y)
    if (dx > tol || dy > tol) {
      issues.push(`char #${i} "${a.chars[i].ch}" moved dx=${dx.toFixed(2)} dy=${dy.toFixed(2)}`)
      if (issues.length >= 5) break
    }
  }
  return issues
}

test('brand-new toolbar sticky grows smoothly across returns and Shift+Enter without finalize jump', async ({ page }) => {
  await openReadyCanvas(page)
  await resetBoard(page, 1)

  const id = await placeByTool(page, 'sticky', 400, 360)

  await page.keyboard.type('official workflow', { delay: 8 })
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('After two blanks', { delay: 8 })
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('Soft break', { delay: 8 })
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.press('Enter')
  await settle(page, 3)

  const editState = await measureSurface(page, id)
  expect(editState.emptyPs).toBeGreaterThanOrEqual(3)

  await exitEditByClick(page, id)
  const viewState = await measureSurface(page, id)
  expect(viewState.h).toBe(editState.h)
  expect(viewState.pCount).toBe(editState.pCount)
  expect(viewState.emptyPs).toBe(editState.emptyPs)
  expect(glyphDrift(editState, viewState)).toEqual([])

  await enterEditByDblClick(page, id)
  const reeditState = await measureSurface(page, id)
  expect(reeditState.h).toBe(viewState.h)
  expect(reeditState.pCount).toBe(viewState.pCount)
  expect(reeditState.emptyPs).toBe(viewState.emptyPs)
  expect(glyphDrift(viewState, reeditState)).toEqual([])
})

test('word-by-word and line-by-line note/card growth never scrolls, lags, prematurely grows, or jumps on finalize', async ({ page }) => {
  await openReadyCanvas(page)

  // A. Card word-by-word wrapping (340x160, 18px serif)
  await resetBoard(page, 1)
  await page.evaluate(() => {
    const s = window.__canvasStore()
    s.addShape({
      id: 'grow-words',
      type: 'note',
      x: 160,
      y: 120,
      w: 340,
      h: 160,
      props: {
        content: '',
        variant: 'card',
        color: '#F7F1E6',
        fontFamily: 'serif',
        textAlign: 'left',
        fontSize: 18,
        verticalAlign: 'top',
      },
    })
    s.setSelection(['grow-words'])
    s.setEditingId('grow-words')
  })
  await page.waitForSelector('.nce-shape[data-id="grow-words"] .ProseMirror[contenteditable="true"]')
  await page.locator('.nce-shape[data-id="grow-words"] .ProseMirror').click()
  await settle(page, 2)

  const words =
    'When writing paragraphs word by word inside an index card the height should grow smoothly without jumping or scrolling back when finished'.split(' ')
  let prev = await measureSurface(page, 'grow-words')
  // An empty card has no text line to measure, so the first typed word sets
  // the baseline. Its exact pixel top depends on the platform's serif font
  // (the old fixed 34 is 35 on the Linux CI runner); what matters is that it
  // never moves after that.
  let baseTop = prev.lineTops[0]

  for (let i = 0; i < words.length; i += 1) {
    await page.keyboard.type((i ? ' ' : '') + words[i])
    await settle(page, 2)
    const cur = await measureSurface(page, 'grow-words')
    baseTop ??= cur.lineTops[0]
    expect(cur.scrollTop, `word[${i}] "${words[i]}" scrolled`).toBe(0)
    expect(cur.h, `word[${i}] "${words[i]}" shrank`).toBeGreaterThanOrEqual(prev.h)
    expect(Math.abs(cur.lineTops[0] - baseTop), `word[${i}] y0 shifted`).toBeLessThanOrEqual(TOL_PX)
    if (cur.lineTops.length === prev.lineTops.length) {
      expect(cur.h, `word[${i}] "${words[i]}" grew without a new line`).toBe(prev.h)
    }
    expect(cur.scrollH, `word[${i}] overflowed without growing`).toBeLessThanOrEqual(cur.clientH + 1)
    prev = cur
  }

  await exitEditByClick(page, 'grow-words')
  const cardFinal = await measureSurface(page, 'grow-words')
  expect(cardFinal.h).toBe(prev.h)
  expect(glyphDrift(prev, cardFinal)).toEqual([])

  // B. Long card growing past 800px (old fitNoteToContent cap) with Enter line-by-line
  await resetBoard(page, 1)
  await page.evaluate(() => {
    const s = window.__canvasStore()
    const ps = Array.from({ length: 26 }, (_, idx) => `<p>Row ${idx + 1} of long card</p>`).join('')
    s.addShape({
      id: 'grow-tall',
      type: 'note',
      x: 160,
      y: 60,
      w: 340,
      h: 745,
      props: {
        content: Array.from({ length: 26 }, (_, idx) => `Row ${idx + 1} of long card`).join('\n'),
        htmlContent: ps,
        variant: 'card',
        color: '#F7F1E6',
        fontFamily: 'serif',
        textAlign: 'left',
        fontSize: 18,
        verticalAlign: 'top',
      },
    })
    s.setSelection(['grow-tall'])
    s.setEditingId('grow-tall')
  })
  await page.waitForSelector('.nce-shape[data-id="grow-tall"] .ProseMirror[contenteditable="true"]')
  await page.locator('.nce-shape[data-id="grow-tall"] .ProseMirror').click()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
  await settle(page, 2)

  for (let row = 27; row <= 30; row += 1) {
    const beforeEnter = await measureSurface(page, 'grow-tall')
    await page.keyboard.press('Enter')
    await settle(page, 2)
    const afterEnter = await measureSurface(page, 'grow-tall')
    expect(afterEnter.scrollTop, `Enter row ${row} scrolled`).toBe(0)
    expect(afterEnter.h, `Enter row ${row} must grow immediately`).toBeGreaterThan(beforeEnter.h)
    await page.keyboard.type(`Row ${row} beyond 800px`)
    await settle(page, 2)
    const afterType = await measureSurface(page, 'grow-tall')
    expect(afterType.scrollTop, `type row ${row} scrolled`).toBe(0)
    expect(afterType.scrollH).toBeLessThanOrEqual(afterType.clientH + 1)
  }

  const tallBeforeExit = await measureSurface(page, 'grow-tall')
  expect(tallBeforeExit.h).toBeGreaterThan(800)
  await exitEditByClick(page, 'grow-tall')
  const tallView = await measureSurface(page, 'grow-tall')
  expect(tallView.h).toBe(tallBeforeExit.h)
  expect(tallView.maxBottom).toBeLessThanOrEqual(tallView.h)
  expect(glyphDrift(tallBeforeExit, tallView)).toEqual([])

  // C. Sticky growing line-by-line past 240px (verticalAlign: middle) + 5-frame rAF monotonicity check
  await resetBoard(page, 1)
  const stickyId = await placeByTool(page, 'sticky', 420, 380)
  let overflowTop = null

  for (let i = 1; i <= 9; i += 1) {
    await page.keyboard.type(`Item ${i}`)
    await settle(page, 2)
    const typed = await measureSurface(page, stickyId)
    expect(typed.scrollTop, `sticky type ${i} scrolled`).toBe(0)

    if (typed.h > 240) {
      if (overflowTop == null) overflowTop = typed.lineTops[0]
      else expect(Math.abs(typed.lineTops[0] - overflowTop), `sticky y0 sawtooth at type ${i}`).toBeLessThanOrEqual(1)
    }

    if (i < 9) {
      const preEnterH = typed.h
      await page.keyboard.press('Enter')
      const frames = await page.evaluate(async (id) => {
        const out = []
        for (let f = 0; f < 5; f += 1) {
          const wrap = document.querySelector(`.nce-shape[data-id="${id}"] .nce-note__tiptap-wrap`)
          out.push({
            h: window.__canvasStore().shapes[id].h,
            scrollTop: wrap?.scrollTop ?? 0,
          })
          await new Promise((r) => requestAnimationFrame(r))
        }
        return out
      }, stickyId)
      for (const sample of frames) {
        expect(sample.scrollTop, `sticky frame scrolled after Enter ${i}`).toBe(0)
        expect(sample.h, `sticky frame shrank after Enter ${i}`).toBeGreaterThanOrEqual(preEnterH)
      }
      const afterEnter = await measureSurface(page, stickyId)
      if (i >= 6) {
        expect(afterEnter.h, `sticky Enter ${i} must grow immediately`).toBeGreaterThan(preEnterH)
      }
      if (afterEnter.h > 240) {
        if (overflowTop == null) overflowTop = afterEnter.lineTops[0]
        else expect(Math.abs(afterEnter.lineTops[0] - overflowTop), `sticky y0 sawtooth on Enter ${i}`).toBeLessThanOrEqual(1)
      }
    }
  }

  const stickyEdit = await measureSurface(page, stickyId)
  await exitEditByClick(page, stickyId)
  const stickyView = await measureSurface(page, stickyId)
  expect(stickyView.h).toBe(stickyEdit.h)
  expect(glyphDrift(stickyEdit, stickyView)).toEqual([])

  await enterEditByDblClick(page, stickyId)
  const stickyReedit = await measureSurface(page, stickyId)
  expect(stickyReedit.h).toBe(stickyView.h)
  expect(glyphDrift(stickyView, stickyReedit)).toEqual([])
})

test('word-by-word growth and edit-to-view parity hold across zoomed-out and zoomed-in canvas scales', async ({ page }) => {
  await openReadyCanvas(page)

  for (const zoom of [0.57, 1.4]) {
    await resetBoard(page, zoom)
    await page.evaluate(() => {
      const s = window.__canvasStore()
      s.addShape({
        id: 'z-card',
        type: 'note',
        x: 120,
        y: 120,
        w: 340,
        h: 160,
        props: {
          content: '',
          variant: 'card',
          color: '#F7F1E6',
          fontFamily: 'serif',
          textAlign: 'left',
          fontSize: 18,
          verticalAlign: 'top',
        },
      })
      s.addShape({
        id: 'z-sticky',
        type: 'note',
        x: 540,
        y: 120,
        w: 240,
        h: 240,
        props: {
          content: '',
          variant: 'sticky',
          color: '#F5CA49',
          fontFamily: 'serif',
          textAlign: 'center',
          fontSize: 24,
          verticalAlign: 'middle',
        },
      })
      s.setSelection(['z-card'])
      s.setEditingId('z-card')
    })
    await page.waitForSelector('.nce-shape[data-id="z-card"] .ProseMirror[contenteditable="true"]')
    await page.locator('.nce-shape[data-id="z-card"] .ProseMirror').click()
    await settle(page, 2)

    const phrase = 'Zoomed paragraphs must grow smoothly and hold every line steady when finished'.split(' ')
    for (let i = 0; i < phrase.length; i += 1) {
      await page.keyboard.type((i ? ' ' : '') + phrase[i])
      await settle(page, 2)
      const st = await measureSurface(page, 'z-card')
      expect(st.scrollTop, `z=${zoom} card word[${i}] scrolled`).toBe(0)
    }
    const cardEdit = await measureSurface(page, 'z-card')
    await exitEditByClick(page, 'z-card')
    const cardView = await measureSurface(page, 'z-card')
    expect(cardView.h, `z=${zoom} card h changed`).toBe(cardEdit.h)
    expect(glyphDrift(cardEdit, cardView), `z=${zoom} card drift`).toEqual([])

    await enterEditByDblClick(page, 'z-sticky')
    for (let i = 1; i <= 8; i += 1) {
      await page.keyboard.type(`Line ${i}`)
      await settle(page, 2)
      const st = await measureSurface(page, 'z-sticky')
      expect(st.scrollTop, `z=${zoom} sticky line ${i} scrolled`).toBe(0)
      if (i < 8) {
        await page.keyboard.press('Enter')
        await settle(page, 2)
      }
    }
    const stickyEdit = await measureSurface(page, 'z-sticky')
    await exitEditByClick(page, 'z-sticky')
    const stickyView = await measureSurface(page, 'z-sticky')
    expect(stickyView.h, `z=${zoom} sticky h changed`).toBe(stickyEdit.h)
    expect(glyphDrift(stickyEdit, stickyView), `z=${zoom} sticky drift`).toEqual([])
  }
})
