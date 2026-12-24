/**
 * View/edit CSS, HTML, and return parity across Sticky notes, Cards, Text frames, and Documents.
 *
 * Verifies:
 *  - Computed CSS parity between static view and live TipTap editor (no ligature/wrap/whitespace drift)
 *  - Sticky preserves multi-blank returns, trailing returns, Shift+Enter, and glyph positions across edit, view, and re-edit
 *  - Cards preserve glyph positions across initial, edit, view, and re-edit for authored, plain, and markdown notes
 *  - Document plain-text, inter-block newline, <pre>, Shift+Enter, empty heading, htmlContent edit, and clear parity
 */
import { test, expect } from '@playwright/test'
import { benchUrl } from './helpers/bench.js'

test.use({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2 })
test.describe.configure({ mode: 'serial' })

const TOL_PX = 0.5
const EMPTY_CLICK = { x: 1320, y: 860 }

const STYLE_PROPS = [
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'lineHeight',
  'letterSpacing',
  'fontVariantLigatures',
  'fontFeatureSettings',
  'whiteSpace',
  'wordBreak',
  'overflowWrap',
  'textAlign',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'boxSizing',
]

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

async function inspectDocBlocks(page, id) {
  return page.evaluate((shapeId) => {
    const root = document.querySelector(`[data-doc-id="${shapeId}"]`)
    const scroll = root?.querySelector('.nce-document__scroll')
    const pm = root?.querySelector('.nce-document__content .ProseMirror')
    if (!root || !scroll || !pm) return null
    const base = scroll.getBoundingClientRect()
    const z = base.width / scroll.offsetWidth || 1
    return Array.from(pm.querySelectorAll('h1, h2, h3, p, ul, ol, li, blockquote, pre, hr, table')).map((el) => {
      const r = el.getBoundingClientRect()
      return {
        tag: el.tagName.toLowerCase(),
        text: (el.textContent || '').replace(/\s+/g, ' ').trim(),
        top: Number(((r.top - base.top) / z).toFixed(2)),
        height: Number((r.height / z).toFixed(2)),
      }
    })
  }, id)
}

test('computed CSS parity across view and TipTap edit for sticky, card, text, and document', async ({ page }) => {
  await openReadyCanvas(page)
  await resetBoard(page, 1)

  await page.evaluate(() => {
    const s = window.__canvasStore()
    s.addShape({
      id: 'css-sticky', type: 'note', x: 40, y: 40, w: 240, h: 240,
      props: { variant: 'sticky', content: 'official workflow', htmlContent: '<p>official workflow</p>', fontFamily: 'serif', fontSize: 24 },
    })
    s.addShape({
      id: 'css-card', type: 'note', x: 320, y: 40, w: 340, h: 240,
      props: { variant: 'card', content: 'official workflow', htmlContent: '<p>official workflow</p>', fontFamily: 'serif', fontSize: 18 },
    })
    s.addShape({
      id: 'css-text', type: 'text', x: 700, y: 40, w: 280, h: 48,
      props: { content: 'official workflow', htmlContent: '<p>official workflow</p>', fontFamily: 'serif', fontSize: 24 },
    })
    s.addShape({
      id: 'css-doc', type: 'document', x: 40, y: 320, w: 420, h: 240,
      props: { content: '<p>official workflow</p>', fontFamily: 'serif', fontSize: 18 },
    })
  })
  await settle(page, 3)

  const targets = [
    ['sticky', 'css-sticky', '.nce-shape[data-id="css-sticky"] .nce-note__body', '.nce-shape[data-id="css-sticky"] .ProseMirror'],
    ['card', 'css-card', '.nce-shape[data-id="css-card"] .nce-note__body', '.nce-shape[data-id="css-card"] .ProseMirror'],
    ['text', 'css-text', '.nce-shape[data-id="css-text"] .nce-text__content', '.nce-shape[data-id="css-text"] .ProseMirror'],
    ['document', 'css-doc', '[data-doc-id="css-doc"] .nce-document__static', '[data-doc-id="css-doc"] .ProseMirror[contenteditable="true"]'],
  ]

  for (const [name, id, viewSel, editSel] of targets) {
    const viewStyles = await page.evaluate(({ sel, props }) => {
      const cs = getComputedStyle(document.querySelector(sel))
      return Object.fromEntries(props.map((p) => [p, cs[p]]))
    }, { sel: viewSel, props: STYLE_PROPS })

    await page.evaluate((shapeId) => window.__canvasStore().setEditingId(shapeId), id)
    await page.waitForSelector(editSel)
    await settle(page, 2)

    const editStyles = await page.evaluate(({ sel, props }) => {
      const cs = getComputedStyle(document.querySelector(sel))
      return Object.fromEntries(props.map((p) => [p, cs[p]]))
    }, { sel: editSel, props: STYLE_PROPS })

    await page.evaluate(() => window.__canvasStore().setEditingId(null))
    await page.waitForSelector(viewSel)
    await settle(page, 2)

    expect(editStyles, `${name} style mismatch between view and edit`).toEqual(viewStyles)
  }
})

test('sticky preserves returns, Shift+Enter, and glyph positions across edit, view, and re-edit', async ({ page }) => {
  await openReadyCanvas(page)
  await resetBoard(page, 1)

  const id = 'sticky-parity'
  await page.evaluate((shapeId) => {
    const s = window.__canvasStore()
    s.addShape({
      id: shapeId,
      type: 'note',
      x: 240,
      y: 120,
      w: 280,
      h: 360,
      props: {
        content: '',
        variant: 'sticky',
        color: '#F5CA49',
        fontFamily: 'serif',
        fontSize: 24,
        textAlign: 'center',
        verticalAlign: 'middle',
      },
    })
    s.setSelection([shapeId])
    s.setEditingId(shapeId)
  }, id)
  await page.waitForSelector(`.nce-shape[data-id="${id}"] .ProseMirror[contenteditable="true"]`, {
    timeout: 5000,
  })
  await page.locator(`.nce-shape[data-id="${id}"] .ProseMirror`).click()
  await settle(page, 3)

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

test('cards preserve glyph positions across initial, edit, view, and re-edit for authored, plain, and markdown notes', async ({ page }) => {
  await openReadyCanvas(page)
  await resetBoard(page, 1)

  // 1. Roomy authored card: ligatures, multi-blank returns, Shift+Enter, trailing return
  const cardId = 'card-authored'
  await page.evaluate((shapeId) => {
    const s = window.__canvasStore()
    s.addShape({
      id: shapeId,
      type: 'note',
      x: 160,
      y: 120,
      w: 340,
      h: 340,
      props: {
        content: '',
        variant: 'card',
        color: '#F7F1E6',
        fontFamily: 'serif',
        fontSize: 18,
        textAlign: 'left',
        verticalAlign: 'top',
      },
    })
    s.setSelection([shapeId])
    s.setEditingId(shapeId)
  }, cardId)
  await page.waitForSelector(`.nce-shape[data-id="${cardId}"] .ProseMirror[contenteditable="true"]`, {
    timeout: 5000,
  })
  await page.locator(`.nce-shape[data-id="${cardId}"] .ProseMirror`).click()
  await settle(page, 3)

  await page.keyboard.type('official workflow notes', { delay: 8 })
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Second section', { delay: 8 })
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('Soft return line', { delay: 8 })
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.press('Enter')
  await settle(page, 3)

  const cardEdit = await measureSurface(page, cardId)
  await exitEditByClick(page, cardId)
  const cardView = await measureSurface(page, cardId)
  expect(cardView.h).toBe(cardEdit.h)
  expect(glyphDrift(cardEdit, cardView)).toEqual([])
  expect(cardView.emptyPs).toBe(cardEdit.emptyPs)

  await enterEditByDblClick(page, cardId)
  const cardReedit = await measureSurface(page, cardId)
  expect(cardReedit.h).toBe(cardView.h)
  expect(glyphDrift(cardView, cardReedit)).toEqual([])

  // 2. Plain-text card (newlines only, no htmlContent): initial view -> edit -> 1 char -> view -> re-edit
  await resetBoard(page, 1)
  await page.evaluate(() => {
    window.__canvasStore().addShape({
      id: 'plain-lifecycle',
      type: 'note',
      x: 160,
      y: 140,
      w: 340,
      h: 300,
      props: {
        content: 'Alpha\nBeta\n\nDelta\n',
        variant: 'card',
        color: '#F7F1E6',
        fontFamily: 'serif',
        fontSize: 18,
        textAlign: 'left',
        verticalAlign: 'top',
      },
    })
  })
  await settle(page, 3)
  const plainInitial = await measureSurface(page, 'plain-lifecycle')
  await enterEditByDblClick(page, 'plain-lifecycle')
  const plainEdit0 = await measureSurface(page, 'plain-lifecycle')
  expect(glyphDrift(plainInitial, plainEdit0)).toEqual([])

  await page.keyboard.type('!')
  await settle(page, 3)
  const plainEdit1 = await measureSurface(page, 'plain-lifecycle')
  await exitEditByClick(page, 'plain-lifecycle')
  const plainView1 = await measureSurface(page, 'plain-lifecycle')
  expect(glyphDrift(plainEdit1, plainView1)).toEqual([])
  await enterEditByDblClick(page, 'plain-lifecycle')
  const plainReedit1 = await measureSurface(page, 'plain-lifecycle')
  expect(glyphDrift(plainView1, plainReedit1)).toEqual([])

  // 3. Markdown-derived card (no htmlContent): initial view -> edit -> finalize view
  await resetBoard(page, 1)
  await page.evaluate(() => {
    window.__canvasStore().addShape({
      id: 'md-lifecycle',
      type: 'note',
      x: 160,
      y: 140,
      w: 340,
      h: 360,
      props: {
        content: '## Heading\n\nBody copy here\n\n- Bullet one\n- Bullet two',
        variant: 'card',
        color: '#F7F1E6',
        fontFamily: 'serif',
        fontSize: 18,
        textAlign: 'left',
        verticalAlign: 'top',
      },
    })
  })
  await settle(page, 3)
  const mdView0 = await measureSurface(page, 'md-lifecycle')
  await enterEditByDblClick(page, 'md-lifecycle')
  const mdEdit = await measureSurface(page, 'md-lifecycle')
  expect(glyphDrift(mdView0, mdEdit)).toEqual([])
  await exitEditByClick(page, 'md-lifecycle')
  const mdView1 = await measureSurface(page, 'md-lifecycle')
  expect(glyphDrift(mdEdit, mdView1)).toEqual([])
})

test('documents match across view and edit for returns, Shift+Enter, empty headings, plain text, inter-block newlines, htmlContent edits, and clear', async ({ page }) => {
  await openReadyCanvas(page)

  // 1. Typed paragraphs + multi-blank returns + mid & trailing Shift+Enter + empty heading
  await resetBoard(page, 1)
  await page.evaluate(() => {
    const s = window.__canvasStore()
    s.addShape({
      id: 'doc-typed',
      type: 'document',
      x: 120,
      y: 120,
      w: 480,
      h: 420,
      props: { content: '', tags: [], background: '#FFFFFF', fontFamily: 'serif', fontSize: 18 },
    })
  })
  await settle(page, 2)
  const docId = 'doc-typed'
  await enterEditByDblClick(page, docId)
  await page.locator(`[data-doc-id="${docId}"] .ProseMirror`).click()
  await page.keyboard.type('Para one')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('After blank')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('Soft line')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('## ')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Final line')
  await settle(page, 3)

  const docEdit = await inspectDocBlocks(page, docId)
  await exitEditByClick(page, docId)
  const docView = await inspectDocBlocks(page, docId)
  expect(docView.length).toBe(docEdit.length)
  for (let i = 0; i < docEdit.length; i += 1) {
    expect(docView[i].tag).toBe(docEdit[i].tag)
    expect(Math.abs(docView[i].top - docEdit[i].top)).toBeLessThanOrEqual(TOL_PX)
    expect(Math.abs(docView[i].height - docEdit[i].height)).toBeLessThanOrEqual(TOL_PX)
  }
  await enterEditByDblClick(page, docId)
  const docReedit = await inspectDocBlocks(page, docId)
  expect(docReedit.length).toBe(docView.length)
  for (let i = 0; i < docView.length; i += 1) {
    expect(Math.abs(docReedit[i].top - docView[i].top)).toBeLessThanOrEqual(TOL_PX)
  }

  // 2. Plain-text document + pretty-printed HTML document with <pre> + htmlContent persistence
  await resetBoard(page, 1)
  await page.evaluate(() => {
    const s = window.__canvasStore()
    s.addShape({
      id: 'doc-plain',
      type: 'document',
      x: 40,
      y: 60,
      w: 380,
      h: 340,
      props: { content: 'Line A\nLine B\n\nLine D', tags: [], background: '#FFFFFF', fontFamily: 'serif', fontSize: 18 },
    })
    s.addShape({
      id: 'doc-pretty',
      type: 'document',
      x: 460,
      y: 60,
      w: 420,
      h: 420,
      props: {
        content: '<h1>Heading</h1>\n<p>First</p>\n<ul>\n  <li><p>Item 1</p></li>\n  <li><p>Item 2</p></li>\n</ul>\n<pre><code>code line 1\n  code line 2</code></pre>',
        tags: [],
        background: '#FFFFFF',
      },
    })
    s.addShape({
      id: 'doc-html-prop',
      type: 'document',
      x: 920,
      y: 60,
      w: 320,
      h: 220,
      props: { content: '<p>Original</p>', htmlContent: '<p>Original</p>', tags: [], background: '#FFFFFF' },
    })
  })
  await settle(page, 3)

  for (const id of ['doc-plain', 'doc-pretty']) {
    const rest = await inspectDocBlocks(page, id)
    await page.evaluate((shapeId) => window.__canvasStore().setEditingId(shapeId), id)
    await page.waitForSelector(`[data-doc-id="${id}"] .ProseMirror[contenteditable="true"]`)
    await settle(page, 3)
    const edit = await inspectDocBlocks(page, id)
    expect(edit.length - rest.length, `${id} block count`).toBeGreaterThanOrEqual(0)
    expect(edit.length - rest.length, `${id} block count`).toBeLessThanOrEqual(1)
    expect(edit.slice(rest.length).every((b) => b.tag === 'p' && b.text === '')).toBe(true)
    for (let i = 0; i < rest.length; i += 1) {
      expect(Math.abs(edit[i].top - rest[i].top), `${id} block ${i} top`).toBeLessThanOrEqual(TOL_PX)
      expect(Math.abs(edit[i].height - rest[i].height), `${id} block ${i} height`).toBeLessThanOrEqual(TOL_PX)
    }
    await page.evaluate(() => window.__canvasStore().setEditingId(null))
    await page.waitForSelector(`[data-doc-id="${id}"] .nce-document__static`)
    await settle(page, 2)
  }

  const preText = await page.locator('[data-doc-id="doc-pretty"] .nce-document__static pre').innerText()
  expect(preText).toContain('code line 1\n  code line 2')

  // Edit doc with htmlContent, finalize, verify edit sticks and clearing shows placeholder
  await page.evaluate(() => window.__canvasStore().setEditingId('doc-html-prop'))
  await page.waitForSelector('[data-doc-id="doc-html-prop"] .ProseMirror[contenteditable="true"]')
  await page.locator('[data-doc-id="doc-html-prop"] .ProseMirror').click()
  await page.keyboard.type(' UPDATED')
  await settle(page, 2)
  await exitEditByClick(page, 'doc-html-prop')
  await expect(page.locator('[data-doc-id="doc-html-prop"] .nce-document__static')).toContainText('UPDATED')

  await enterEditByDblClick(page, 'doc-html-prop')
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  await settle(page, 2)
  await exitEditByClick(page, 'doc-html-prop')
  const placeholder = await page
    .locator('[data-doc-id="doc-html-prop"] .nce-document__static p')
    .getAttribute('data-placeholder')
  expect(placeholder).toBe('Start writing...')
})
