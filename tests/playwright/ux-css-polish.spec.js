/**
 * Real-browser proof for Wave 8 C27 CSS polish (UX-149..UX-154):
 * - writing.css: ordered-list padding/gap, wide scrollable tables, contrast, dark-card tokens, yellow <mark> ink
 * - em-connect.css: compact key width, error color, quiet text contrast, inline focus ring
 * - nux-tour.css: transform preserved during keyframes, narrow clamp, expanded dot hit area, reduced motion
 * - home-desk.css: pinned card title ellipsis, keyboard focus rings, keycap contrast
 * - comments.css, color-picker.css, bug-report.css: viewport bounds, wrapping, focus ring
 */
import { expect, test } from '@playwright/test'
import { benchUrl } from './helpers/bench.js'
import { proofPath } from './helpers/proof.js'

test.use({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2 })

async function settleFontsAndFrames(page, frames = 3) {
  await page.evaluate(async (n) => {
    await document.fonts?.ready
    await new Promise((resolve) => {
      let left = n
      const tick = () => {
        left -= 1
        if (left <= 0) resolve()
        else requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
  }, frames)
}

const OL_AND_TABLE_HTML = [
  '<h2>Ordered Steps & Tables</h2>',
  '<ol>',
  ...Array.from({ length: 12 }, (_, idx) => `<li><p>Item ${idx + 1} with crisp spacing</p></li>`),
  '</ol>',
  '<table><thead><tr><th>Metric</th><th>Value</th></tr></thead><tbody><tr><td>Pan</td><td>1.77ms</td></tr><tr><td>Frame</td><td>60fps</td></tr></tbody></table>',
  '<table><thead><tr><th>Column One</th><th>Column Two</th><th>Column Three</th><th>Column Four</th><th>Column Five</th><th>Column Six</th><th>Column Seven</th></tr></thead><tbody><tr><td>AlphaValue</td><td>BetaValue</td><td>GammaValue</td><td>DeltaValue</td><td>EpsilonValue</td><td>ZetaValue</td><td>EtaValue</td></tr></tbody></table>',
].join('')

const DARK_RESEARCH_HTML = [
  '<h1>Dark Card Research</h1>',
  '<p class="a6-doc-meta">Research by A6 · December 2026</p>',
  '<p>Default <mark>yellow highlight ink</mark> and <mark data-color="#18181b">dark highlight</mark> stay legible.</p>',
  '<ul data-type="taskList">',
  '<li data-type="taskItem" data-checked="true"><p>Completed task respects card ink</p></li>',
  '<li data-type="taskItem" data-checked="false"><p>Open task stays bright</p></li>',
  '</ul>',
].join('')

const LIGHT_RESEARCH_HTML = [
  '<h1>Light Card Research</h1>',
  '<p class="a6-doc-meta">Research by A6 · December 2026</p>',
  '<p>Claim with citations<sup class="a6-cite"><a href="#src-1">1</a></sup><span class="a6-cite-sep">,</span><sup class="a6-cite"><a href="#src-2">2</a></sup>.</p>',
].join('')

const RECENT_HEXES = ['#F5CA49', '#A8CDE8', '#A8D5BA', '#E9CEE5', '#F5B4A8', '#7BB3D6']

function parseRgb(color) {
  const m = String(color || '').match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0]
}

test('writing.css fixes ordered lists, wide table scroll, contrast, and dark-card tokens (UX-149, UX-150)', async ({ page }) => {
  await page.goto(benchUrl('test=1'), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => typeof window.__canvasStore === 'function')
  await page.evaluate(({ olTable, darkResearch, lightResearch }) => {
    const store = window.__canvasStore()
    store.reset()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'ux-ol-table',
      type: 'document',
      x: 32,
      y: 44,
      w: 420,
      h: 640,
      props: { title: 'Lists & Tables', content: olTable, htmlContent: olTable, background: '#FFFFFF' },
    })
    store.addShape({
      id: 'ux-dark-research',
      type: 'document',
      x: 476,
      y: 44,
      w: 420,
      h: 410,
      meta: { a6Kind: 'research-report' },
      props: { title: 'Dark Research', content: darkResearch, htmlContent: darkResearch, background: '#1F1D1B' },
    })
    store.addShape({
      id: 'ux-light-research',
      type: 'document',
      x: 476,
      y: 492,
      w: 420,
      h: 192,
      meta: { a6Kind: 'research-report' },
      props: { title: 'Light Research', content: lightResearch, htmlContent: lightResearch, background: '#FFFFFF' },
    })
  }, { olTable: OL_AND_TABLE_HTML, darkResearch: DARK_RESEARCH_HTML, lightResearch: LIGHT_RESEARCH_HTML })

  await page.waitForSelector('[data-doc-id="ux-ol-table"] ol li:nth-child(12)')
  await page.waitForSelector('[data-doc-id="ux-dark-research"] .a6-doc-meta')
  await page.waitForSelector('[data-doc-id="ux-light-research"] .a6-cite-sep')
  await settleFontsAndFrames(page)

  const docChecks = await page.evaluate(() => {
    const olDoc = document.querySelector('[data-doc-id="ux-ol-table"]')
    const scroll = olDoc.querySelector('.nce-document__scroll')
    const scrollRect = scroll.getBoundingClientRect()
    const ol = olDoc.querySelector('ol')
    const olStyle = getComputedStyle(ol)
    const pStyle = getComputedStyle(ol.querySelector('li > p'))
    const item10 = ol.querySelector('li:nth-child(10)')
    const tables = olDoc.querySelectorAll('table')
    const narrowTable = tables[0]
    const wideTable = tables[1]
    const wideStyle = getComputedStyle(wideTable)
    const beforeScroll = wideTable.scrollLeft
    wideTable.scrollLeft = 60
    const afterScroll = wideTable.scrollLeft
    wideTable.scrollLeft = 0

    const darkDoc = document.querySelector('[data-doc-id="ux-dark-research"]')
    const darkBody = darkDoc.querySelector('.a6-research-doc')
    const darkChecked = darkDoc.querySelector('li[data-checked="true"] > div')
    const yellowMark = darkDoc.querySelector('mark:not([data-color])')

    const lightDoc = document.querySelector('[data-doc-id="ux-light-research"]')
    const lightMeta = lightDoc.querySelector('.a6-doc-meta')
    const lightSep = lightDoc.querySelector('.a6-cite-sep')

    return {
      olPaddingLeft: olStyle.paddingLeft,
      olItemPPaddingLeft: pStyle.paddingLeft,
      item10InsideScroll: item10.getBoundingClientRect().left >= scrollRect.left,
      narrowOverflows: narrowTable.scrollWidth > narrowTable.clientWidth + 1,
      wideOverflowX: wideStyle.overflowX,
      wideOverflows: wideTable.scrollWidth > wideTable.clientWidth,
      wideRightEdgeDiff: wideTable.getBoundingClientRect().right - scrollRect.right,
      beforeScroll,
      afterScroll,
      darkBodyColor: getComputedStyle(darkBody).color,
      darkCheckedColor: getComputedStyle(darkChecked).color,
      yellowMarkBg: getComputedStyle(yellowMark).backgroundColor,
      yellowMarkColor: getComputedStyle(yellowMark).color,
      lightMetaColor: getComputedStyle(lightMeta).color,
      lightSepColor: getComputedStyle(lightSep).color,
    }
  })

  expect(docChecks.olPaddingLeft).toBe('28px')
  expect(docChecks.olItemPPaddingLeft).toBe('4px')
  expect(docChecks.item10InsideScroll).toBe(true)
  expect(docChecks.narrowOverflows).toBe(false)
  expect(docChecks.wideOverflowX).toBe('auto')
  expect(docChecks.wideOverflows).toBe(true)
  expect(docChecks.wideRightEdgeDiff).toBeLessThanOrEqual(1)
  expect(docChecks.afterScroll).toBeGreaterThan(docChecks.beforeScroll)
  expect(parseRgb(docChecks.darkBodyColor)[0]).toBeGreaterThan(200)
  expect(parseRgb(docChecks.darkCheckedColor)[0]).toBeGreaterThan(200)
  expect(docChecks.yellowMarkBg).toBe('rgb(246, 212, 90)')
  expect(docChecks.yellowMarkColor).toBe('rgb(26, 26, 26)')
  expect(docChecks.lightMetaColor).toBe('rgb(107, 107, 107)')
  expect(docChecks.lightSepColor).toBe('rgb(107, 107, 107)')
})

test('em-connect.css, nux-tour.css, home-desk.css, comments, color-picker, and bug-report polish (UX-151..UX-154)', async ({ page }) => {
  test.setTimeout(90_000)

  // UX-151: EmConnect contrast, error color, compact key width
  await page.goto('/home', { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.getByTestId('em-toggle').click()
  await expect(page.getByTestId('em-needs-key')).toBeVisible()
  await expect(page.locator('.em-connect__meta').first()).toHaveCSS('color', 'rgb(107, 107, 107)')
  await expect(page.locator('.em-connect__or')).toHaveCSS('color', 'rgb(107, 107, 107)')
  await page.getByTestId('em-connect-key').fill('bad-key')
  await page.getByTestId('em-connect-key-save').click()
  await expect(page.getByTestId('em-connect-error')).toHaveCSS('color', 'rgb(163, 38, 31)')

  await page.getByTestId('settings-toggle').click()
  await page.getByTestId('settings-nav-em').click()
  await expect(page.getByTestId('settings-em-connect')).toBeVisible()
  await expect(page.locator('.em-connect__tag')).toHaveCSS('color', 'rgb(107, 107, 107)')
  const compactFit = await page.evaluate(() => {
    const form = document.querySelector('.em-connect__key--compact')
    const ctrl = form.closest('.settings-row__control')
    const fr = form.getBoundingClientRect()
    const cr = ctrl.getBoundingClientRect()
    return { formW: fr.width, rightOverflow: fr.right - cr.right }
  })
  expect(compactFit.formW).toBeLessThanOrEqual(240.5)
  expect(compactFit.rightOverflow).toBeLessThanOrEqual(1)
  await page.keyboard.press('Escape')

  // UX-152: NuxTour transform preservation, narrow clamp, hit area, reduced motion
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('a6:open-nux-tour', { detail: { step: 0 } })))
  await expect(page.getByTestId('nux-tour')).toBeVisible()
  await page.setViewportSize({ width: 500, height: 700 })
  await expect.poll(async () => {
    const box = await page.getByTestId('nux-tour').boundingBox()
    return box.x >= 0 && box.x + box.width <= 500.5
  }).toBe(true)

  await page.setViewportSize({ width: 1280, height: 820 })
  await settleFontsAndFrames(page)
  const dotBox = await page.locator('.nux-tour__dot').first().boundingBox()
  expect(dotBox.height).toBeGreaterThanOrEqual(20)
  expect(dotBox.width).toBeGreaterThanOrEqual(14)

  await page.locator('.nux-tour__dot').nth(2).click()
  await expect(page.getByTestId('nux-tour')).toHaveClass(/nux-tour--above-toolbar/)
  await expect.poll(async () => {
    const box = await page.getByTestId('nux-tour').boundingBox()
    return Math.abs(box.x + box.width / 2 - 640)
  }).toBeLessThanOrEqual(2)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.getByTestId('nux-tour')).toHaveCSS('animation-name', 'none')
  await expect(page.getByTestId('nux-tour')).toHaveCSS('transition-duration', '0s')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.getByTestId('nux-tour-skip').click()
  await expect(page.getByTestId('nux-tour')).toHaveCount(0)

  // UX-153: HomeDesk card title ellipsis, focus rings, keycap contrast
  await page.addInitScript(() => localStorage.setItem('a6:desk-settled', '1'))
  const longTitle = 'Quarterly Architecture Review and Visual Systems Retrospective Across All Local Canvas Surfaces'
  await page.route(/\/api\/home\?/, async (route) => {
    const real = await (await route.fetch()).json()
    const pinnedBoard = {
      surfaceId: 'project-long-ellipsis',
      id: 'long-ellipsis',
      kind: 'project',
      title: longTitle,
      href: '/project/long-ellipsis',
      updatedAt: new Date().toISOString(),
      starred: true,
      archived: false,
      shapeCount: 1,
      lines: ['Long title truncation check'],
    }
    await route.fulfill({ json: { ...real, firstRun: false, boards: [pinnedBoard, ...(real.boards || [])] } })
  })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('home-desk')).toBeVisible()
  await expect(page.locator('.desk-search__key')).toHaveCSS('color', 'rgb(107, 107, 107)')

  const titleCheck = await page.getByTestId('desk-board-project-long-ellipsis').evaluate((card) => {
    const title = card.querySelector('.desk-card__title')
    const pin = card.querySelector('.desk-card__pin')
    const cs = getComputedStyle(title)
    return {
      display: cs.display,
      whiteSpace: cs.whiteSpace,
      overflow: cs.overflow,
      textOverflow: cs.textOverflow,
      scrollWidth: title.scrollWidth,
      clientWidth: title.clientWidth,
      height: title.getBoundingClientRect().height,
      pinVisible: Boolean(pin && pin.getBoundingClientRect().width > 0),
    }
  })
  expect(titleCheck.display).toBe('block')
  expect(titleCheck.whiteSpace).toBe('nowrap')
  expect(titleCheck.overflow).toBe('hidden')
  expect(titleCheck.textOverflow).toBe('ellipsis')
  expect(titleCheck.scrollWidth).toBeGreaterThan(titleCheck.clientWidth)
  expect(titleCheck.height).toBeLessThanOrEqual(28)
  expect(titleCheck.pinVisible).toBe(true)

  // Focus-visible rings on keyboard focus
  await page.getByTestId('desk-search').fill('long')
  await expect(page.locator('.desk-search__clear')).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(page.locator('.desk-search__clear')).toBeFocused()
  expect(await page.locator('.desk-search__clear').evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none')
  await page.locator('.desk-search__clear').click()
  const tipNext = page.locator('.desk-tip__next')
  if (await tipNext.count()) {
    await tipNext.focus()
    expect(await tipNext.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none')
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' })

  // UX-154: Bug report dialog bounds and wrapping on small viewport
  await page.goto('/home', { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.setViewportSize({ width: 360, height: 340 })
  await page.getByTestId('bug-report-toggle').click()
  const bugDialog = page.getByTestId('bug-report')
  await expect(bugDialog).toBeVisible()
  const bugMetrics = await bugDialog.evaluate((dialog) => {
    const dr = dialog.getBoundingClientRect()
    const chipsWrap = dialog.querySelector('.bug-report__chips')
    const chips = Array.from(dialog.querySelectorAll('.bug-report__chip'))
    return {
      overflowY: getComputedStyle(dialog).overflowY,
      heightFitsViewport: dr.height <= window.innerHeight,
      flexWrap: getComputedStyle(chipsWrap).flexWrap,
      chipsInside: chips.every((chip) => {
        const cr = chip.getBoundingClientRect()
        return cr.left >= dr.left - 1 && cr.right <= dr.right + 1
      }),
    }
  })
  expect(bugMetrics.overflowY).toBe('auto')
  expect(bugMetrics.heightFitsViewport).toBe(true)
  expect(bugMetrics.flexWrap).toBe('wrap')
  expect(bugMetrics.chipsInside).toBe(true)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1280, height: 820 })

  // UX-154: Comment composer max-width
  await page.waitForFunction(() => typeof window.__canvasStore === 'function')
  await page.evaluate(() => window.__canvasStore().setCurrentTool('comment'))
  const canvasBox = await page.locator('.nce-root').boundingBox()
  await page.mouse.click(canvasBox.x + 220, canvasBox.y + 220)
  await expect(page.getByTestId('comment-composer')).toBeVisible()
  await expect(page.getByTestId('comment-composer')).toHaveCSS('max-width', 'calc(100% - 24px)')
  await page.keyboard.press('Escape')

  // UX-154: ColorPicker popover bounds and wrapping with 6 recent colors
  await page.evaluate((colors) => {
    localStorage.setItem('a6:recent-colors:v1', JSON.stringify(colors))
  }, RECENT_HEXES)
  await page.goto('/settings/canvas', { waitUntil: 'domcontentloaded' })
  await page.getByTestId('canvas-default-sticky-color').getByRole('button').click()
  const popover = page.locator('.a6-cp-popover')
  await expect(popover).toBeVisible()
  const popCheck = await popover.evaluate((el) => {
    const cs = getComputedStyle(el)
    const recent = el.querySelector('.a6-cp__recent')
    const pr = el.getBoundingClientRect()
    const rr = recent.getBoundingClientRect()
    return {
      boxSizing: cs.boxSizing,
      overflowY: cs.overflowY,
      width: pr.width,
      recentOverflow: recent.scrollWidth - recent.clientWidth,
      recentInside: rr.right <= pr.right + 1,
    }
  })
  expect(popCheck.boxSizing).toBe('border-box')
  expect(popCheck.overflowY).toBe('auto')
  expect(popCheck.width).toBeLessThanOrEqual(252.5)
  expect(popCheck.recentOverflow).toBeLessThanOrEqual(1)
  expect(popCheck.recentInside).toBe(true)
  await page.keyboard.press('Escape')

  // Compact 228px ColorPicker inside Style popover
  await page.goto(benchUrl('test=1'), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    const frameId = store.addShape({
      type: 'frame',
      x: 120,
      y: 120,
      w: 240,
      h: 160,
      props: { label: 'Frame', background: '#FFFFFF' },
    })
    store.setSelection([frameId])
  })
  await page.getByTestId('native-toolbar-style').click()
  const compactPicker = page.locator('.nce-spa .a6-cp--compact')
  await expect(compactPicker).toBeVisible()
  const compactCheck = await compactPicker.evaluate((el) => {
    const recent = el.querySelector('.a6-cp__recent')
    const pill = el.querySelector('.a6-cp__custom-pill')
    const er = el.getBoundingClientRect()
    const pillRect = pill.getBoundingClientRect()
    return {
      recentOverflow: recent.scrollWidth - recent.clientWidth,
      pillInside: pillRect.right <= er.right + 1,
    }
  })
  expect(compactCheck.recentOverflow).toBeLessThanOrEqual(1)
  expect(compactCheck.pillInside).toBe(true)
})

test('captures 2x composite proof screenshot ux-css-polish-after.png', async ({ page }) => {
  test.setTimeout(90_000)

  // 1. Canvas Docs: ordered list spacing, wide table scroll, dark-card yellow <mark> & research doc
  await page.goto(benchUrl('test=1'), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.waitForFunction(() => typeof window.__canvasStore === 'function')
  await page.evaluate(({ olTable, darkResearch }) => {
    const store = window.__canvasStore()
    store.reset()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'proof-ol-table',
      type: 'document',
      x: 24,
      y: 44,
      w: 420,
      h: 720,
      props: { title: 'Lists & Tables', content: olTable, htmlContent: olTable, background: '#FFFFFF' },
    })
    store.addShape({
      id: 'proof-dark-research',
      type: 'document',
      x: 468,
      y: 44,
      w: 420,
      h: 360,
      meta: { a6Kind: 'research-report' },
      props: { title: 'Dark Research', content: darkResearch, htmlContent: darkResearch, background: '#1F1D1B' },
    })
  }, { olTable: OL_AND_TABLE_HTML, darkResearch: DARK_RESEARCH_HTML })
  await page.waitForSelector('[data-doc-id="proof-ol-table"] ol li:nth-child(12)')
  await page.waitForSelector('[data-doc-id="proof-dark-research"] mark')
  await settleFontsAndFrames(page)
  const docsBuf = await page.screenshot({ clip: { x: 12, y: 12, width: 892, height: 760 } })

  // 2. Settings → Em compact EmConnect
  await page.goto('/settings/em', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('settings-em-connect')).toBeVisible()
  await settleFontsAndFrames(page)
  const emBuf = await page.getByTestId('settings-em-connect').screenshot()

  // 3. HomeDesk pinned card with long title ellipsis
  await page.addInitScript(() => localStorage.setItem('a6:desk-settled', '1'))
  const longTitle = 'Quarterly Architecture Review and Visual Systems Retrospective Across All Local Canvas Surfaces'
  await page.route(/\/api\/home\?/, async (route) => {
    const real = await (await route.fetch()).json()
    const pinnedBoard = {
      surfaceId: 'project-proof-ellipsis',
      id: 'proof-ellipsis',
      kind: 'project',
      title: longTitle,
      href: '/project/proof-ellipsis',
      updatedAt: new Date().toISOString(),
      starred: true,
      archived: false,
      shapeCount: 1,
      lines: ['Pinned card with ellipsis truncation'],
    }
    await route.fulfill({ json: { ...real, firstRun: false, boards: [pinnedBoard, ...(real.boards || [])] } })
  })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('desk-board-project-proof-ellipsis')).toBeVisible()
  await settleFontsAndFrames(page)
  const deskBuf = await page.getByTestId('desk-board-project-proof-ellipsis').screenshot()
  await page.unrouteAll({ behavior: 'ignoreErrors' })

  // 4. Compact 228px ColorPicker with 6 recent colors + Custom pill
  await page.addInitScript((colors) => {
    localStorage.setItem('a6:recent-colors:v1', JSON.stringify(colors))
  }, RECENT_HEXES)
  await page.goto(benchUrl('test=1'), { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 20_000 })
  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    const frameId = store.addShape({
      type: 'frame',
      x: 120,
      y: 120,
      w: 240,
      h: 160,
      props: { label: 'Frame', background: '#FFFFFF' },
    })
    store.setSelection([frameId])
  })
  await page.getByTestId('native-toolbar-style').click()
  await expect(page.locator('.nce-spa .a6-cp--compact .a6-cp__recent')).toBeVisible()
  await settleFontsAndFrames(page)
  const pickerBuf = await page.locator('.nce-spa').screenshot()

  // Compose into a clean labeled 2x proof grid
  await page.setViewportSize({ width: 1280, height: 1080 })
  await page.setContent(`
    <!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        <style>
          * { box-sizing: border-box; }
          body {
            margin: 0;
            padding: 24px;
            background: #f5f3f0;
            color: #1a1a1a;
            font-family: Inter, -apple-system, BlinkMacSystemFont, sans-serif;
          }
          h1 {
            margin: 0 0 16px;
            font-size: 18px;
            font-weight: 600;
            letter-spacing: -0.01em;
          }
          .grid {
            display: grid;
            grid-template-columns: 1.5fr 1fr;
            gap: 16px;
            align-items: start;
          }
          .card {
            background: #ffffff;
            border: 1px solid rgba(0, 0, 0, 0.10);
            border-radius: 12px;
            padding: 14px;
          }
          .span-all { grid-column: 1 / -1; }
          .label {
            font-size: 11px;
            font-weight: 600;
            text-transform: uppercase;
            letter-spacing: 0.06em;
            color: #6b6b6b;
            margin: 0 0 10px;
          }
          img {
            display: block;
            max-width: 100%;
            height: auto;
            border-radius: 8px;
            border: 1px solid rgba(0, 0, 0, 0.08);
          }
          .row {
            display: flex;
            gap: 16px;
            align-items: flex-start;
          }
          .row > div { flex: 1; min-width: 0; }
        </style>
      </head>
      <body>
        <h1>Wave 8 C27 — UX CSS Polish Proof (2×)</h1>
        <div class="grid">
          <div class="card span-all">
            <p class="label">UX-149 / UX-150 · Ordered-list 28px inset &amp; 4px gap, wide scrollable table, dark-card ink &amp; yellow &lt;mark&gt;</p>
            <img src="data:image/png;base64,${docsBuf.toString('base64')}" alt="Canvas Docs ordered list, wide table, and dark research card" />
          </div>
          <div class="card">
            <p class="label">UX-151 · Settings → Em compact key row &amp; contrast</p>
            <img src="data:image/png;base64,${emBuf.toString('base64')}" alt="Settings EmConnect compact key row" />
          </div>
          <div class="card">
            <div class="row">
              <div>
                <p class="label">UX-153 · Pinned card ellipsis</p>
                <img src="data:image/png;base64,${deskBuf.toString('base64')}" alt="HomeDesk pinned card title ellipsis" />
              </div>
              <div>
                <p class="label">UX-154 · Compact ColorPicker wrap</p>
                <img src="data:image/png;base64,${pickerBuf.toString('base64')}" alt="Compact ColorPicker recent row" />
              </div>
            </div>
          </div>
        </div>
      </body>
    </html>
  `)
  await page.waitForFunction(() => Array.from(document.images).every((img) => img.complete && img.naturalWidth > 0))
  await settleFontsAndFrames(page, 2)
  await page.screenshot({ path: proofPath('ux-css-polish-after.png'), fullPage: true })
})
