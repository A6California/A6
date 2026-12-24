/**
 * Callout pointers — real DOM phrase anchor measurement, precision arrow
 * rendering with normalized interior `{ rx, ry }` and edge-gap `{ side, t, gap }`
 * anchors, move/resize/nudge tracking, and local vault persistence across reload.
 */
import { expect, test } from '@playwright/test'
import { compileChanges } from '../../server/agent-v2/tools/changeBoard.js'
import { benchUrl } from './helpers/bench.js'

const READY_SELECTOR = '.nce-root[data-canvas-ready="true"]'

const DOC_HTML = [
  '<p>Early synthesis frames the <strong>hybrid coordination gap</strong> across distributed studio teams.</p>',
  '<p>Field notes reveal repeated friction around <em>silent handoffs</em> and undocumented rationale.</p>',
  '<p>A second review confirmed the <strong>hybrid coordination gap</strong> widens during asynchronous reviews.</p>',
].join('')

const NOTE_TEXT = [
  'First takeaway: anchor pointers directly to specific phrases.',
  'Second takeaway: keep editorial breathing room around letters.',
  'Third takeaway: preserve anchors cleanly across vault reloads.',
].join('\n')

/** Intercept Em's SSE endpoint so tests can drive real browser actions without a live model. */
async function scriptEm(page) {
  await page.addInitScript(() => {
    localStorage.setItem('a6:use-native-canvas', 'true')
    localStorage.setItem('a6:muse-greeted', '1')
    const realFetch = window.fetch.bind(window)
    const encoder = new TextEncoder()
    window.__emTurns = []
    window.fetch = (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url
      if (!url.includes('/api/muse/v2')) return realFetch(input, init)
      let controller
      const stream = new ReadableStream({ start(c) { controller = c } })
      window.__emTurns.push({
        push(event) { controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)) },
        end() { controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close() },
      })
      return Promise.resolve(new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }))
    }
  })
  await page.route('**/api/muse/status', (route) => route.fulfill({ json: { muse: 'ready' } }))
  await page.route((url) => url.pathname === '/api/muse/task', (route) => route.fulfill({ json: { task: null } }))
}

/** Open the Em panel and start a scripted SSE turn so `action_request` events execute via the local Em client. */
async function startScriptedTurn(page, prompt = 'annotate phrases') {
  const results = []
  await page.route('**/api/muse/action-result', async (route) => {
    results.push(route.request().postDataJSON())
    await route.fulfill({ json: { ok: true } })
  })
  await page.getByTestId('em-toggle').click()
  const input = page.getByTestId('em-input')
  await input.fill(prompt)
  await input.press('Enter')
  await expect.poll(() => page.evaluate(() => window.__emTurns.length), { timeout: 15_000 }).toBeGreaterThan(0)
  return {
    async request(actionId, actionType, params) {
      await page.evaluate(
        (event) => window.__emTurns.at(-1).push(event),
        { type: 'action_request', actionId, actionType, params },
      )
      await expect.poll(() => results.some((r) => r.actionId === actionId), { timeout: 15_000 }).toBe(true)
      return results.find((r) => r.actionId === actionId)
    },
    async finish() {
      await page.evaluate(() => {
        const turn = window.__emTurns.at(-1)
        if (!turn) return
        turn.push({ type: 'done', toolsUsed: [] })
        turn.end()
      })
    },
  }
}

/**
 * Read the actual rendered shaft start and arrowhead tip in page coordinates
 * from `.nce-arrow-layer .nce-arrow[data-id="<id>"]` SVG paths.
 */
async function readRenderedArrowSvg(page, arrowId) {
  return page.evaluate((id) => {
    const group = document.querySelector(`.nce-arrow-layer .nce-arrow[data-id="${CSS.escape(id)}"]`)
    if (!group) return null
    const paths = [...group.querySelectorAll(':scope > g > path')].map((p) => p.getAttribute('d') || '')
    if (paths.length < 2) return null
    const shaftMatch = paths[0].match(/^M\s+(-?[\d.]+)\s+(-?[\d.]+)/)
    const headMatch = paths[1].match(/^M\s+(-?[\d.]+)\s+(-?[\d.]+)\s+L\s+(-?[\d.]+)\s+(-?[\d.]+)\s+L\s+(-?[\d.]+)\s+(-?[\d.]+)/)
    if (!shaftMatch || !headMatch) return null
    return {
      start: { x: Number(shaftMatch[1]), y: Number(shaftMatch[2]) },
      tip: { x: Number(headMatch[3]), y: Number(headMatch[4]) },
      shaftD: paths[0],
      headD: paths[1],
    }
  }, arrowId)
}

/** Independently measure a phrase's DOM bounding rect converted to page coordinates. */
async function independentDomPhraseRect(page, shapeId, phrase, occurrence = 1) {
  return page.evaluate(({ shapeId, phrase, occurrence }) => {
    const shape = window.__canvasStore()?.shapes?.[shapeId]
    const shapeEl = document.querySelector(`.nce-shape[data-id="${CSS.escape(shapeId)}"]`)
    if (!shape || !shapeEl) return null
    const hostRect = shapeEl.getBoundingClientRect()
    const contentEl = shapeEl.querySelector('.nce-text__content, .nce-note__body, .text-document-content, .ProseMirror') || shapeEl
    const walker = document.createTreeWalker(contentEl, NodeFilter.SHOW_TEXT)
    const nodes = []
    let offset = 0
    let node
    while ((node = walker.nextNode())) {
      const value = node.nodeValue || ''
      if (!value) continue
      nodes.push({ node, start: offset, end: offset + value.length })
      offset += value.length
    }
    const fullText = nodes.map((n) => n.node.nodeValue).join('')
    let idx = -1
    let pos = 0
    for (let seen = 0; seen < occurrence; seen += 1) {
      idx = fullText.indexOf(phrase, pos)
      if (idx === -1) return null
      pos = idx + 1
    }
    const end = idx + phrase.length
    const startItem = nodes.find((n) => idx < n.end)
    const endItem = nodes.find((n) => end <= n.end)
    if (!startItem || !endItem) return null
    const range = document.createRange()
    range.setStart(startItem.node, idx - startItem.start)
    range.setEnd(endItem.node, end - endItem.start)
    const rects = [...range.getClientRects()].filter((r) => r.width >= 0.5 && r.height >= 0.5)
    if (!rects.length) return null
    const scaleX = shape.w / hostRect.width
    const scaleY = shape.h / hostRect.height
    const pageRects = rects.map((r) => ({
      x: Math.round(shape.x + (r.left - hostRect.left) * scaleX),
      y: Math.round(shape.y + (r.top - hostRect.top) * scaleY),
      w: Math.max(2, Math.round(r.width * scaleX)),
      h: Math.max(8, Math.round(r.height * scaleY)),
    }))
    const x = Math.min(...pageRects.map((r) => r.x))
    const y = Math.min(...pageRects.map((r) => r.y))
    const right = Math.max(...pageRects.map((r) => r.x + r.w))
    const bottom = Math.max(...pageRects.map((r) => r.y + r.h))
    return { x, y, w: right - x, h: bottom - y }
  }, { shapeId, phrase, occurrence })
}

async function expectArrowTipNear(page, arrowId, expected, tolerance = 2) {
  await expect.poll(async () => {
    const svg = await readRenderedArrowSvg(page, arrowId)
    if (!svg) return false
    return Math.abs(svg.tip.x - expected.x) <= tolerance
      && Math.abs(svg.tip.y - expected.y) <= tolerance
  }, { timeout: 10_000 }).toBe(true)
  return readRenderedArrowSvg(page, arrowId)
}

test('measures live DOM phrase bounding boxes and normalized anchors inside document and note shapes', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await scriptEm(page)
  await page.goto(`/project/callout-measure-${Date.now()}`)
  await page.waitForSelector(READY_SELECTOR, { timeout: 20_000 })

  await page.evaluate(({ docHtml, noteText }) => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'measure-doc',
      type: 'document',
      x: 260,
      y: 80,
      w: 480,
      h: 340,
      props: { title: 'Research Synthesis', content: docHtml, htmlContent: '' },
    })
    store.addShape({
      id: 'measure-note',
      type: 'note',
      x: 260,
      y: 470,
      w: 420,
      h: 220,
      props: { content: noteText, variant: 'card', color: 'white', fitPolicy: 'fixed' },
      meta: { fitPolicy: 'fixed' },
    })
  }, { docHtml: DOC_HTML, noteText: NOTE_TEXT })

  await expect(page.locator('.nce-shape[data-id="measure-doc"]')).toContainText('asynchronous reviews')
  await expect(page.locator('.nce-shape[data-id="measure-note"]')).toContainText('vault reloads')

  const turn = await startScriptedTurn(page, 'measure phrases for callouts')

  // 1. Measure phrases inside the rendered document shape (including 2nd occurrence + missing phrase).
  const docReply = await turn.request('m-doc-1x', 'measure_text_anchors', {
    shapeId: 'measure-doc',
    queries: [
      'hybrid coordination gap',
      'silent handoffs',
      { phrase: 'hybrid coordination gap', occurrence: 2 },
      'phrase not present',
    ],
  })
  const docRes = docReply.result
  expect(docRes.source).toBe('measured')
  expect(docRes.shapeId).toBe('measure-doc')
  expect(docRes.missing).toEqual(['phrase not present'])
  expect(docRes.anchors).toHaveLength(3)

  const [firstOcc, middlePhrase, secondOcc] = docRes.anchors
  // Strictly ordered top-to-bottom across lines.
  expect(firstOcc.rect.y).toBeLessThan(middlePhrase.rect.y)
  expect(middlePhrase.rect.y).toBeLessThan(secondOcc.rect.y)
  expect(firstOcc.wordAnchors.left.ry).toBeLessThan(middlePhrase.wordAnchors.left.ry)
  expect(middlePhrase.wordAnchors.left.ry).toBeLessThan(secondOcc.wordAnchors.left.ry)
  expect(firstOcc.leftAnchor.t).toBeLessThan(secondOcc.leftAnchor.t)

  // Normalized typographic wordAnchors stay ordered around the phrase box and carry editorial gaps.
  for (const anchor of docRes.anchors) {
    expect(anchor.source).toBe('measured')
    expect(anchor.rect.w).toBeGreaterThan(20)
    expect(anchor.rect.h).toBeGreaterThanOrEqual(8)
    expect(anchor.rect.x).toBeGreaterThanOrEqual(docRes.shapeBounds.x)
    expect(anchor.rect.x + anchor.rect.w).toBeLessThanOrEqual(docRes.shapeBounds.x + docRes.shapeBounds.w + 2)
    expect(anchor.wordAnchors.left.rx).toBeLessThan(anchor.wordAnchors.right.rx)
    expect(anchor.wordAnchors.top.ry).toBeLessThan(anchor.wordAnchors.bottom.ry)
    expect(anchor.leftAnchor).toMatchObject({ side: 'w', gap: 10 })
    expect(anchor.rightAnchor).toMatchObject({ side: 'e', gap: 10 })
  }

  // Cross-check measured page-space boxes against independent live DOM Range.getClientRects().
  const domFirst = await independentDomPhraseRect(page, 'measure-doc', 'hybrid coordination gap', 1)
  const domMiddle = await independentDomPhraseRect(page, 'measure-doc', 'silent handoffs', 1)
  const domSecond = await independentDomPhraseRect(page, 'measure-doc', 'hybrid coordination gap', 2)
  expect(firstOcc.rect).toEqual(domFirst)
  expect(middlePhrase.rect).toEqual(domMiddle)
  expect(secondOcc.rect).toEqual(domSecond)

  // 2. Measure phrases inside the rendered note shape.
  const noteReply = await turn.request('m-note-1x', 'measure_text_anchors', {
    shapeId: 'measure-note',
    queries: ['specific phrases', 'vault reloads'],
  })
  const noteRes = noteReply.result
  expect(noteRes.source).toBe('measured')
  expect(noteRes.anchors).toHaveLength(2)
  expect(noteRes.anchors[0].rect.y).toBeLessThan(noteRes.anchors[1].rect.y)
  expect(noteRes.anchors[0].wordAnchors.right.ry).toBeLessThan(noteRes.anchors[1].wordAnchors.right.ry)
  const domNoteLast = await independentDomPhraseRect(page, 'measure-note', 'vault reloads', 1)
  expect(noteRes.anchors[1].rect).toEqual(domNoteLast)

  // 3. Zooming the viewport must keep page-space boxes and normalized { rx, ry } invariant.
  await page.evaluate(() => window.__canvasStore().setCamera({ x: 80, y: 40, z: 0.75 }))
  await expect.poll(() => page.evaluate(() => window.__canvasStore().camera.z)).toBe(0.75)

  const zoomedReply = await turn.request('m-doc-zoomed', 'measure_text_anchors', {
    shapeId: 'measure-doc',
    queries: ['silent handoffs'],
  })
  const zoomedAnchor = zoomedReply.result.anchors[0]
  expect(zoomedReply.result.source).toBe('measured')
  expect(Math.abs(zoomedAnchor.rect.x - middlePhrase.rect.x)).toBeLessThanOrEqual(2)
  expect(Math.abs(zoomedAnchor.rect.y - middlePhrase.rect.y)).toBeLessThanOrEqual(2)
  expect(Math.abs(zoomedAnchor.wordAnchors.right.rx - middlePhrase.wordAnchors.right.rx)).toBeLessThanOrEqual(0.01)
  expect(Math.abs(zoomedAnchor.wordAnchors.right.ry - middlePhrase.wordAnchors.right.ry)).toBeLessThanOrEqual(0.01)

  await turn.finish()
})

test('callout arrows render at normalized interior and edge-gap anchors, track move/resize, and keep interior nudges sticky', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 })
  await page.goto(benchUrl('test=1'))
  await page.waitForSelector(READY_SELECTOR, { timeout: 20_000 })
  await page.waitForFunction(() => typeof window.__executeEmAction === 'function', { timeout: 20_000 })

  await page.evaluate(({ docHtml }) => {
    window.__resetCanvas?.()
    const store = window.__canvasStore()
    for (const id of Object.keys(store.shapes)) store.deleteShape(id)
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.setCurrentTool('select')
    store.addShape({
      id: 'target-doc',
      type: 'document',
      x: 340,
      y: 120,
      w: 460,
      h: 340,
      props: { title: 'Target Doc', content: docHtml, htmlContent: '' },
    })
    store.addShape({
      id: 'callout-right',
      type: 'text',
      x: 880,
      y: 170,
      w: 190,
      h: 48,
      props: { content: 'Points inside phrase', fontSize: 12, textAlign: 'left' },
    })
    store.addShape({
      id: 'callout-left',
      type: 'text',
      x: 70,
      y: 350,
      w: 190,
      h: 48,
      props: { content: 'Points to lower line edge', fontSize: 12, textAlign: 'right' },
    })
  }, { docHtml: DOC_HTML })

  await expect(page.locator('.nce-shape[data-id="target-doc"]')).toContainText('asynchronous reviews')

  const shapesSnapshot = await page.evaluate(() => JSON.parse(JSON.stringify(window.__canvasStore().shapes)))
  const plan = compileChanges({
    goal: 'Add precision callout pointers',
    changes: [
      {
        op: 'connect',
        from: 'callout-right',
        to: 'target-doc',
        routing: 'straight',
        dash: 'dashed',
        arrowheadEnd: 'arrow',
        fromAnchor: { side: 'w', t: 0.5, gap: 14 },
        toAnchor: { rx: 0.72, ry: 0.24 },
      },
      {
        op: 'connect',
        from: 'callout-left',
        to: 'target-doc',
        routing: 'straight',
        dash: 'dashed',
        arrowheadEnd: 'arrow',
        fromAnchor: { side: 'e', t: 0.5, gap: 14 },
        toAnchor: { side: 'w', t: 0.78, gap: 10 },
      },
    ],
  }, { shapes: shapesSnapshot, viewport: { x: 0, y: 0, w: 1500, h: 900 } })

  expect(plan.error).toBeUndefined()
  const batchRes = await page.evaluate(
    (batch) => window.__executeEmAction('batch', { batch }),
    { id: `callout-batch-${Date.now()}`, goal: 'Add callouts', operations: plan.operations },
  )
  expect(batchRes.success).toBe(true)

  const arrows = await page.evaluate(() => Object.values(window.__canvasStore().shapes).filter((s) => s.type === 'arrow'))
  expect(arrows).toHaveLength(2)
  const interiorArrow = arrows.find((a) => a.props?.startBinding?.shapeId === 'callout-right')
  const edgeGapArrow = arrows.find((a) => a.props?.startBinding?.shapeId === 'callout-left')
  expect(interiorArrow?.props?.endBinding).toEqual({ shapeId: 'target-doc', anchor: { rx: 0.72, ry: 0.24 } })
  expect(edgeGapArrow?.props?.endBinding).toEqual({ shapeId: 'target-doc', anchor: { side: 'w', t: 0.78, gap: 10 } })

  const readLiveShapes = () => page.evaluate(() => ({
    doc: window.__canvasStore().shapes['target-doc'],
    right: window.__canvasStore().shapes['callout-right'],
    left: window.__canvasStore().shapes['callout-left'],
  }))

  // Verify initial rendered arrowhead tips land on the exact normalized interior & edge-gap targets (NOT shape center/midpoint).
  const initial = await readLiveShapes()
  const expectedInteriorInitial = {
    x: initial.doc.x + initial.doc.w * 0.72,
    y: initial.doc.y + initial.doc.h * 0.24,
  }
  const interiorSvg = await expectArrowTipNear(page, interiorArrow.id, expectedInteriorInitial)
  // Start of shaft leaves right callout's west edge with 14px editorial breathing room.
  expect(Math.abs(interiorSvg.start.x - (initial.right.x - 14))).toBeLessThanOrEqual(2)
  expect(Math.abs(interiorSvg.start.y - (initial.right.y + initial.right.h * 0.5))).toBeLessThanOrEqual(2)
  // Prove tip is genuinely interior (not snapped to the east/north/west/south edges or shape center).
  expect(interiorSvg.tip.x).toBeGreaterThan(initial.doc.x + 80)
  expect(interiorSvg.tip.x).toBeLessThan(initial.doc.x + initial.doc.w - 80)
  expect(Math.abs(interiorSvg.tip.y - (initial.doc.y + initial.doc.h * 0.5))).toBeGreaterThan(40)

  const expectedEdgeInitial = {
    x: initial.doc.x - 10,
    y: initial.doc.y + initial.doc.h * 0.78,
  }
  const edgeSvg = await expectArrowTipNear(page, edgeGapArrow.id, expectedEdgeInitial)
  expect(Math.abs(edgeSvg.start.x - (initial.left.x + initial.left.w + 14))).toBeLessThanOrEqual(2)
  expect(Math.abs(edgeSvg.tip.y - (initial.doc.y + initial.doc.h * 0.5))).toBeGreaterThan(40)

  // Move target document by (+160, +90): both arrowheads must track cleanly.
  await page.evaluate(() => {
    const store = window.__canvasStore()
    const doc = store.shapes['target-doc']
    store.updateShape('target-doc', { x: doc.x + 160, y: doc.y + 90 })
  })
  const moved = await readLiveShapes()
  await expectArrowTipNear(page, interiorArrow.id, {
    x: moved.doc.x + moved.doc.w * 0.72,
    y: moved.doc.y + moved.doc.h * 0.24,
  })
  await expectArrowTipNear(page, edgeGapArrow.id, {
    x: moved.doc.x - 10,
    y: moved.doc.y + moved.doc.h * 0.78,
  })

  // Resize target document: both arrowheads must scale proportionally with the new box.
  await page.evaluate(() => {
    window.__canvasStore().updateShape('target-doc', { w: 580, h: 460 })
  })
  await expect.poll(() => page.evaluate(() => {
    const d = window.__canvasStore().shapes['target-doc']
    return { w: d.w, h: d.h }
  })).toEqual({ w: 580, h: 460 })

  const resized = await readLiveShapes()
  const resizedInteriorTip = {
    x: resized.doc.x + resized.doc.w * 0.72,
    y: resized.doc.y + resized.doc.h * 0.24,
  }
  await expectArrowTipNear(page, interiorArrow.id, resizedInteriorTip)
  await expectArrowTipNear(page, edgeGapArrow.id, {
    x: resized.doc.x - 10,
    y: resized.doc.y + resized.doc.h * 0.78,
  })

  // Dragging the interior-pinned arrowhead inside the shape keeps it sticky at the new { rx, ry } instead of snapping to the edge.
  await page.evaluate((id) => window.__canvasStore().setSelection([id]), interiorArrow.id)
  const handles = page.locator(`.nce-arrow-handles[data-id="${interiorArrow.id}"]`)
  await expect(handles).toBeVisible()

  const dragCoords = await page.evaluate(({ tip }) => {
    const root = document.querySelector('.nce-root').getBoundingClientRect()
    const { x: cx, y: cy, z } = window.__canvasStore().camera
    return {
      fromX: root.left + (tip.x + cx) * z,
      fromY: root.top + (tip.y + cy) * z,
      toX: root.left + (tip.x - 50 + cx) * z,
      toY: root.top + (tip.y + 60 + cy) * z,
    }
  }, { tip: resizedInteriorTip })

  await page.mouse.move(dragCoords.fromX, dragCoords.fromY)
  await page.mouse.down()
  await page.mouse.move(dragCoords.toX, dragCoords.toY, { steps: 6 })
  await page.mouse.up()

  await expect.poll(() => page.evaluate((id) => window.__canvasStore().shapes[id]?.props?.endBinding?.anchor, interiorArrow.id))
    .toMatchObject({ rx: expect.any(Number), ry: expect.any(Number) })

  const nudgedBinding = await page.evaluate((id) => window.__canvasStore().shapes[id]?.props?.endBinding, interiorArrow.id)
  expect(nudgedBinding.shapeId).toBe('target-doc')
  expect(nudgedBinding.anchor.side).toBeUndefined()
  expect(nudgedBinding.anchor.rx).toBeLessThan(0.72)
  expect(nudgedBinding.anchor.ry).toBeGreaterThan(0.24)
  await expectArrowTipNear(page, interiorArrow.id, {
    x: resized.doc.x + resized.doc.w * nudgedBinding.anchor.rx,
    y: resized.doc.y + resized.doc.h * nudgedBinding.anchor.ry,
  }, 4)
})

test('callout arrows bound to measured phrase anchors persist across reload on a real local vault board', async ({ page, browser }) => {
  const boardPath = `/project/callout-persist-${Date.now()}`
  const savedBodies = []

  await page.setViewportSize({ width: 1500, height: 900 })
  await scriptEm(page)
  page.on('response', async (res) => {
    if (res.request().method() !== 'POST' || !res.url().includes('/api/canvas/save') || !res.ok()) return
    savedBodies.push(res.request().postData() || '')
  })

  await page.goto(boardPath)
  await page.waitForSelector(READY_SELECTOR, { timeout: 20_000 })

  await page.evaluate(({ docHtml }) => {
    const store = window.__canvasStore()
    store.setCamera({ x: 0, y: 0, z: 1 })
    store.addShape({
      id: 'vault-doc',
      type: 'document',
      x: 340,
      y: 100,
      w: 460,
      h: 340,
      props: { title: 'Vault Synthesis', content: docHtml, htmlContent: '' },
    })
  }, { docHtml: DOC_HTML })

  await expect(page.locator('.nce-shape[data-id="vault-doc"]')).toContainText('asynchronous reviews')

  // Measure real DOM phrase anchors over the live Em bridge, then apply change_board callouts in one batch.
  const turn = await startScriptedTurn(page, 'annotate the key phrases')
  const measured = (await turn.request('vault-measure', 'measure_text_anchors', {
    shapeId: 'vault-doc',
    queries: ['hybrid coordination gap', 'silent handoffs'],
  })).result
  expect(measured.source).toBe('measured')
  const [gapAnchor, handoffAnchor] = measured.anchors

  const liveShapes = await page.evaluate(() => JSON.parse(JSON.stringify(window.__canvasStore().shapes)))
  const plan = compileChanges({
    goal: 'Annotate measured phrases',
    changes: [
      {
        op: 'create',
        type: 'text',
        ref: 'note-gap',
        text: 'Core tension to unpack',
        x: measured.shapeBounds.x + measured.shapeBounds.w + 72,
        y: gapAnchor.rect.y - 2,
        w: 190,
        fontSize: 12,
        textAlign: 'left',
      },
      {
        op: 'create',
        type: 'text',
        ref: 'note-handoff',
        text: 'Evidence from field notes',
        x: measured.shapeBounds.x - 190 - 72,
        y: handoffAnchor.rect.y - 2,
        w: 190,
        fontSize: 12,
        textAlign: 'right',
      },
      {
        op: 'connect',
        from: 'note-gap',
        to: 'vault-doc',
        routing: 'straight',
        dash: 'dashed',
        arrowheadEnd: 'arrow',
        fromAnchor: { side: 'w', t: 0.5, gap: 14 },
        toAnchor: gapAnchor.wordAnchors.right,
      },
      {
        op: 'connect',
        from: 'note-handoff',
        to: 'vault-doc',
        routing: 'straight',
        dash: 'dashed',
        arrowheadEnd: 'arrow',
        fromAnchor: { side: 'e', t: 0.5, gap: 14 },
        toAnchor: handoffAnchor.leftAnchor,
      },
    ],
  }, { shapes: liveShapes, viewport: { x: 0, y: 0, w: 1500, h: 900 } })

  expect(plan.error).toBeUndefined()
  const batchReply = await turn.request('vault-batch', 'batch', {
    batch: { id: `vault-callouts-${Date.now()}`, goal: 'Annotate measured phrases', operations: plan.operations },
  })
  expect(batchReply.result?.success).toBe(true)
  await turn.finish()

  const createdArrows = await page.evaluate(() => Object.values(window.__canvasStore().shapes).filter((s) => s.type === 'arrow'))
  expect(createdArrows).toHaveLength(2)
  const wordArrow = createdArrows.find((a) => a.props?.endBinding?.anchor?.rx != null)
  const edgeArrow = createdArrows.find((a) => a.props?.endBinding?.anchor?.side === 'w')
  expect(wordArrow).toBeTruthy()
  expect(edgeArrow).toBeTruthy()

  // Wait until the local vault actually persists both callout arrows to disk.
  await expect.poll(
    () => savedBodies.some((body) => body.includes(wordArrow.id) && body.includes(edgeArrow.id)),
    { timeout: 15_000 },
  ).toBe(true)

  // Open the same board in a fresh browser context (no localStorage) so it must reload from vault files.
  const freshContext = await browser.newContext({ viewport: { width: 1500, height: 900 } })
  try {
    const reloaded = await freshContext.newPage()
    await reloaded.goto(boardPath)
    await reloaded.waitForSelector(READY_SELECTOR, { timeout: 20_000 })

    await expect.poll(async () => reloaded.evaluate(
      ([idA, idB]) => {
        const s = window.__canvasStore()?.shapes || {}
        return Boolean(s['vault-doc'] && s[idA] && s[idB])
      },
      [wordArrow.id, edgeArrow.id],
    ), { timeout: 15_000 }).toBe(true)

    const persisted = await reloaded.evaluate(([idA, idB]) => {
      const s = window.__canvasStore().shapes
      return { doc: s['vault-doc'], wordArrow: s[idA], edgeArrow: s[idB] }
    }, [wordArrow.id, edgeArrow.id])

    expect(persisted.wordArrow.props.startBinding).toEqual(wordArrow.props.startBinding)
    expect(persisted.wordArrow.props.endBinding).toEqual({
      shapeId: 'vault-doc',
      anchor: gapAnchor.wordAnchors.right,
    })
    expect(persisted.wordArrow.props.routing).toBe('direct')
    expect(persisted.wordArrow.props.dash).toBe('dashed')
    expect(persisted.wordArrow.props.arrowheadEnd).toBe('arrow')

    expect(persisted.edgeArrow.props.startBinding).toEqual(edgeArrow.props.startBinding)
    expect(persisted.edgeArrow.props.endBinding).toEqual({
      shapeId: 'vault-doc',
      anchor: handoffAnchor.leftAnchor,
    })

    // Ensure camera shows the reloaded scene and verify rendered SVG arrowheads match the saved anchors.
    await reloaded.evaluate(() => window.__canvasStore().setCamera({ x: 0, y: 0, z: 1 }))
    await expectArrowTipNear(reloaded, wordArrow.id, {
      x: persisted.doc.x + persisted.doc.w * gapAnchor.wordAnchors.right.rx,
      y: persisted.doc.y + persisted.doc.h * gapAnchor.wordAnchors.right.ry,
    })
    await expectArrowTipNear(reloaded, edgeArrow.id, {
      x: persisted.doc.x - 10,
      y: persisted.doc.y + persisted.doc.h * handoffAnchor.leftAnchor.t,
    })
  } finally {
    await freshContext.close()
  }
})
