/**
 * Real-browser regression spec for `em-tells-truth` (A6-626, A6-562, A6-438).
 *
 * Scripted Em turns run end-to-end against a local mock OpenAI-compatible
 * endpoint (127.0.0.1:0) through the real Em panel, `/api/muse/v2`,
 * `runAgentLoop`, `change_board`, `createEditResultTracker`,
 * `createTurnEditCheck`, `clientBridge`, and the live native canvas store.
 * No live model key is used.
 */
import { createServer } from 'node:http'
import { expect, test } from '@playwright/test'
import { initVault } from '../../src/commands/init.js'
import { startServer } from './helpers/ownServer.js'
import { createProjectBoard, saveCanvas } from '../../src/storage/store.js'
import { rmTempRoot, tempCtx } from '../../test/helpers.js'

const stickyNote = (id, text, x, y, { w = 200, h = 200, color = 'yellow' } = {}) => ({
  id,
  type: 'note',
  x,
  y,
  w,
  h,
  props: { content: text, variant: 'sticky', color },
})

const fixedCard = (id, text, x, y, { w = 220, h = 120 } = {}) => ({
  id,
  type: 'note',
  x,
  y,
  w,
  h,
  props: { content: text, variant: 'card', color: 'white', fitPolicy: 'fixed' },
  meta: { fitPolicy: 'fixed' },
})

function rectsOverlap(a, b, tolerance = 2) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return w > tolerance && h > tolerance
}

function startMockModelServer(handler) {
  let call = 0
  const requests = []
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      call += 1
      let body = {}
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { body = {} }
      requests.push(body)
      handler({ call, body, req, res })
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        requests,
        close: () => new Promise((done) => server.close(done)),
      })
    })
  })
}

function replyJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(payload))
}

function assistantMessage(content, toolCalls = undefined) {
  return {
    choices: [{
      message: {
        role: 'assistant',
        content,
        ...(toolCalls ? { tool_calls: toolCalls } : {}),
      },
    }],
  }
}

function changeBoardCall(id, args) {
  return {
    id,
    type: 'function',
    function: {
      name: 'change_board',
      arguments: JSON.stringify(args),
    },
  }
}

function textOfMessage(message) {
  if (Array.isArray(message?.content)) {
    return message.content
      .filter((part) => part?.type === 'text')
      .map((part) => part.text || '')
      .join('\n')
  }
  return String(message?.content || '')
}

function latestRoundFeedback(messages = []) {
  const list = Array.isArray(messages) ? messages : []
  const lastAssistantIdx = list.findLastIndex((m) => {
    const calls = m.tool_calls || m.toolCalls
    return m.role === 'assistant' && Array.isArray(calls) && calls.length > 0
  })
  const after = lastAssistantIdx >= 0 ? list.slice(lastAssistantIdx + 1) : []
  const toolResults = after
    .filter((m) => m.role === 'tool')
    .map((m) => {
      const firstText = Array.isArray(m.content)
        ? m.content.find((part) => part?.type === 'text')?.text || ''
        : String(m.content || '')
      return JSON.parse(firstText)
    })
  const boardChecks = after
    .filter((m) => m.role === 'user')
    .map(textOfMessage)
    .filter((text) => text.includes('[Board check]'))
  return { toolResults, boardChecks }
}

async function openTruthBoard(page, { shapes = [], turns }) {
  const t = await tempCtx()
  let turnIndex = -1
  let roundInTurn = 0
  const observed = []

  const mock = await startMockModelServer(({ body, res }) => {
    const messages = body.messages || []
    const last = messages.at(-1)
    if (last?.role === 'user' && !textOfMessage(last).includes('[Board check]')) {
      turnIndex += 1
      roundInTurn = 1
    } else {
      roundInTurn += 1
    }
    const spec = turns[turnIndex]
    if (!spec) {
      replyJson(res, 200, assistantMessage('Unexpected turn.'))
      return
    }
    if (roundInTurn === 1) {
      replyJson(res, 200, assistantMessage('', [changeBoardCall(`cb-${turnIndex + 1}`, spec.args)]))
      return
    }
    const feedback = latestRoundFeedback(messages)
    observed[turnIndex] = feedback
    const reply = typeof spec.reply === 'function' ? spec.reply(feedback) : spec.reply
    replyJson(res, 200, assistantMessage(reply))
  })

  let started = null
  try {
    await initVault(t.vault, t.ctx)
    const board = await createProjectBoard(t.vault, { title: 'Truth check' }, t.ctx)
    if (shapes.length) {
      await saveCanvas(t.vault, {
        kind: 'project',
        id: board.id,
        title: 'Truth check',
        expectedRev: board.rev ?? 1,
        snapshot: {
          version: 2,
          currentPageId: 'page-1',
          pages: { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } },
          camera: { x: 0, y: 0, z: 1 },
          shapes: Object.fromEntries(shapes.map((s, i) => [s.id, { pageId: 'page-1', zIndex: i + 1, ...s }])),
        },
      }, t.ctx)
    }
    started = await startServer(t.vault, {
      ...t.ctx,
      port: 0,
      env: {
        ...t.env,
        A6_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
        A6_JEV_PREFLIGHT: '0',
        A6_NOD: '0',
        A6_PORT: '',
      },
      jobRunner: false,
      jevFetch: async () => { throw new Error('offline') },
    })

    await page.addInitScript(() => {
      localStorage.setItem('a6:use-native-canvas', 'true')
      localStorage.setItem('a6:muse-greeted', '1')
    })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`http://127.0.0.1:${started.port}/project/${board.id}`)
    await page.waitForSelector('.nce-root[data-canvas-ready="true"]', { timeout: 30_000 })
    await page.waitForFunction(() => typeof window.__canvasStore === 'function', { timeout: 20_000 })
    if (shapes.length) {
      await expect.poll(
        () => page.evaluate(() => Object.keys(window.__canvasStore().shapes || {}).length),
        { timeout: 15_000 },
      ).toBe(shapes.length)
    }
    await page.getByTestId('em-toggle').click()
    await expect(page.getByTestId('em-input')).toBeEnabled({ timeout: 15_000 })

    return {
      observed,
      cleanup: async () => {
        await started?.close()
        await mock.close()
        await rmTempRoot(t.root)
      },
    }
  } catch (err) {
    await started?.close()
    await mock.close()
    await rmTempRoot(t.root)
    throw err
  }
}

async function sendTurn(page, text) {
  const assistantMessages = page.getByTestId('em-message-assistant')
  const beforeCount = await assistantMessages.count()
  const input = page.getByTestId('em-input')
  await expect(input).toBeEnabled({ timeout: 15_000 })
  await input.fill(text)
  await input.press('Enter')
  await expect.poll(() => assistantMessages.count(), { timeout: 25_000 }).toBeGreaterThan(beforeCount)
  await expect(page.getByTestId('em-stop-button')).toHaveCount(0, { timeout: 25_000 })
  await expect(input).toBeEnabled({ timeout: 15_000 })
  return assistantMessages.last()
}

const readShapes = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__canvasStore().shapes)))
const readCamera = (page) => page.evaluate(() => ({ ...window.__canvasStore().camera }))

// ── A6-626: View-only show is not a failure ─────────────────────────────────

test('view-only change_board show and zoom report success with 0 shape mutations (A6-626)', async ({ page }) => {
  test.setTimeout(90_000)
  const seedShapes = [
    stickyNote('near-budget', 'Budget', 100, 100),
    stickyNote('far-risk', 'Risk: supplier', 4200, 2600),
  ]

  const harness = await openTruthBoard(page, {
    shapes: seedShapes,
    turns: [
      {
        args: { changes: [{ op: 'show', ids: ['far-risk'] }] },
        reply: ({ toolResults }) => (
          toolResults[0]?.landed === true && toolResults[0]?.confirmed === true
            ? 'Moved the view to Risk: supplier.'
            : `Show failed: ${JSON.stringify(toolResults[0])}`
        ),
      },
      {
        args: { changes: [{ op: 'zoom', ids: ['near-budget'] }] },
        reply: ({ toolResults }) => (
          toolResults[0]?.landed === true && !toolResults[0]?.result?.includes?.('the board did not change')
            ? 'Zoomed back to Budget.'
            : `Zoom misreported: ${JSON.stringify(toolResults[0])}`
        ),
      },
    ],
  })

  try {
    // Frame the near note first so far-risk is definitely out of view.
    await page.evaluate(() => window.__canvasStore().setCamera({ x: 0, y: 0, z: 1 }))
    await expect(page.locator('.nce-shape[data-id="far-risk"]')).not.toBeInViewport()
    const shapesBefore = await readShapes(page)
    const camBeforeShow = await readCamera(page)

    const showReply = await sendTurn(page, 'Can you show me the supplier risk note?')
    await expect(showReply).toContainText('Moved the view to Risk: supplier.')
    await expect(page.getByTestId('em-trace-missed')).toHaveCount(0)

    // Tool result and edit check agree the view-only show succeeded cleanly.
    const showFeedback = harness.observed[0]
    expect(showFeedback.boardChecks).toEqual([])
    expect(showFeedback.toolResults).toHaveLength(1)
    expect(showFeedback.toolResults[0]).toMatchObject({
      ok: true,
      landed: true,
      confirmed: true,
      requested: 1,
      applied: 1,
    })
    expect(showFeedback.toolResults[0].errors).toBeUndefined()
    expect(showFeedback.toolResults[0].summary).toContain('shown to the person')
    expect(showFeedback.toolResults[0].summary).not.toMatch(/failed|0 of 0|did not change/i)
    expect(showFeedback.toolResults[0].result).toBeUndefined()

    // Camera actually moved to reveal far-risk, while 0 shapes mutated.
    await expect(page.locator('.nce-shape[data-id="far-risk"]')).toBeInViewport({ timeout: 10_000 })
    expect(await readCamera(page)).not.toEqual(camBeforeShow)
    expect(await readShapes(page)).toEqual(shapesBefore)

    // Second turn: alias `op: "zoom"` with 0 shape mutations also reports clean success
    // (never rewritten to "Accepted, but the board did not change").
    const camBeforeZoom = await readCamera(page)
    const zoomReply = await sendTurn(page, 'Zoom back to Budget')
    await expect(zoomReply).toContainText('Zoomed back to Budget.')
    await expect(page.getByTestId('em-trace-missed')).toHaveCount(0)

    const zoomFeedback = harness.observed[1]
    expect(zoomFeedback.boardChecks).toEqual([])
    expect(zoomFeedback.toolResults[0]).toMatchObject({
      ok: true,
      landed: true,
      confirmed: true,
      requested: 1,
      applied: 1,
    })
    expect(zoomFeedback.toolResults[0].errors).toBeUndefined()
    expect(zoomFeedback.toolResults[0].summary).toContain('shown to the person')
    expect(zoomFeedback.toolResults[0].summary).not.toMatch(/failed|0 of 0|did not change/i)
    expect(zoomFeedback.toolResults[0].result).toBeUndefined()

    await expect(page.locator('.nce-shape[data-id="near-budget"]')).toBeInViewport({ timeout: 10_000 })
    expect(await readCamera(page)).not.toEqual(camBeforeZoom)
    expect(await readShapes(page)).toEqual(shapesBefore)
  } finally {
    await harness.cleanup()
  }
})

// ── A6-562: Multi-card move count & positions match the board ───────────────

test('moving 16 cards reports 16 moved with live canvas coordinates, while a no-op move reports unchanged (A6-562)', async ({ page }) => {
  test.setTimeout(90_000)
  const cards = Array.from({ length: 16 }, (_, i) => {
    const col = i % 4
    const row = Math.floor(i / 4)
    const num = String(i + 1).padStart(2, '0')
    return fixedCard(`card-${num}`, `Card ${num}`, 100 + col * 260, 100 + row * 160)
  })
  const cardIds = cards.map((c) => c.id)
  const dx = 520
  const dy = 240
  const expectedDistance = Math.round(Math.hypot(dx, dy))

  const harness = await openTruthBoard(page, {
    shapes: cards,
    turns: [
      {
        args: { goal: 'Shift all 16 cards', changes: [{ op: 'move', ids: cardIds, dx, dy }] },
        reply: ({ toolResults }) => `Moved all ${toolResults[0]?.counts?.move ?? 0} cards.`,
      },
      {
        args: { goal: 'No-op move', changes: [{ op: 'move', ids: cardIds, dx: 0, dy: 0 }] },
        reply: ({ toolResults }) => (
          String(toolResults[0]?.summary || '').includes('board did not change')
            ? 'Nothing moved on the board.'
            : `Unexpected summary: ${toolResults[0]?.summary}`
        ),
      },
    ],
  })

  try {
    const moveReply = await sendTurn(page, 'Move all 16 cards to the right and down')
    await expect(moveReply).toContainText('Moved all 16 cards.')
    await expect(page.getByTestId('em-trace-missed')).toHaveCount(0)

    const liveAfterMove = await readShapes(page)
    for (const orig of cards) {
      expect(liveAfterMove[orig.id]).toMatchObject({ x: orig.x + dx, y: orig.y + dy })
    }

    const moveFeedback = harness.observed[0]
    expect(moveFeedback.boardChecks).toEqual([])
    const moveResult = moveFeedback.toolResults[0]
    expect(moveResult).toMatchObject({
      ok: true,
      landed: true,
      confirmed: true,
      requested: 1,
      applied: 1,
      counts: expect.objectContaining({ move: 16 }),
    })
    expect(moveResult.summary).toContain('16 moved')
    expect(moveResult.summary).not.toMatch(/did not change|stayed put/i)

    const lines = moveResult.result
    expect(Array.isArray(lines)).toBe(true)
    expect(lines[0]).toBe('layout settled')
    expect(lines).toContain(`moved 16 items, the largest move ${expectedDistance}px`)
    expect(lines.join('\n')).not.toMatch(/did not change|barely changed/i)

    // Every card line matches the live canvas coordinates and size.
    for (const id of cardIds) {
      const live = liveAfterMove[id]
      const expectedPlace = `at ${Math.round(live.x)},${Math.round(live.y)} ${Math.round(live.w)}×${Math.round(live.h)}`
      const line = lines.find((entry) => entry.startsWith(`item ${id} `))
      expect(line, `missing result line for ${id}`).toBeTruthy()
      expect(line).toContain(expectedPlace)
    }

    // Truth both ways: a 0-delta move where the 16 cards stay put is reported as unchanged.
    const noopReply = await sendTurn(page, 'Now try a zero-offset move')
    await expect(noopReply).toContainText('Nothing moved on the board.')
    const noopResult = harness.observed[1].toolResults[0]
    expect(noopResult.summary).toBe('Accepted, but the board did not change: everything was already where this edit put it.')
    expect(noopResult.result).toContain('the board did not change: nothing was made, moved, edited or deleted')
    expect(await readShapes(page)).toEqual(liveAfterMove)
  } finally {
    await harness.cleanup()
  }
})

// ── A6-438: Placement geometry honesty ──────────────────────────────────────

test('post-change check reports clean beside placement with no overlap and flags overlapping placement honestly (A6-438)', async ({ page }) => {
  test.setTimeout(90_000)
  const anchor = stickyNote('anchor', 'Anchor note', 200, 200)

  const harness = await openTruthBoard(page, {
    shapes: [anchor],
    turns: [
      {
        args: {
          goal: 'Place note beside Anchor',
          changes: [{ op: 'create', type: 'note', text: 'Clean beside note', beside: 'anchor' }],
        },
        reply: ({ toolResults }) => {
          const hasProblem = (toolResults[0]?.result || []).some((line) => line.startsWith('problem '))
          return hasProblem ? 'Reported an overlap.' : 'Placed cleanly beside Anchor note.'
        },
      },
      {
        args: {
          goal: 'Place overlapping note',
          // Partial overlap (~31% of anchor): lands overlapping without silent relocation,
          // so the post-change check must flag the overlap honestly.
          changes: [{ op: 'create', type: 'note', text: 'Overlapping note', x: 310, y: 260 }],
        },
        reply: ({ toolResults }) => {
          const problem = (toolResults[0]?.result || []).find((line) => line.includes('cover each other'))
          return problem ? `Overlap caught: ${problem}` : 'Landed cleanly beside.'
        },
      },
    ],
  })

  try {
    // 1. Clean beside placement: no geometric overlap and zero overlap problems reported.
    const besideReply = await sendTurn(page, 'Add a note beside Anchor note')
    await expect(besideReply).toContainText('Placed cleanly beside Anchor note.')
    await expect(page.getByTestId('em-trace-missed')).toHaveCount(0)

    const besideResult = harness.observed[0].toolResults[0]
    expect(besideResult).toMatchObject({ ok: true, landed: true, confirmed: true })
    expect(besideResult.createdIds).toHaveLength(1)
    const cleanId = besideResult.createdIds[0]

    const shapesAfterBeside = await readShapes(page)
    const liveAnchor = shapesAfterBeside.anchor
    const liveClean = shapesAfterBeside[cleanId]
    expect(liveClean).toBeTruthy()
    expect(rectsOverlap(liveClean, liveAnchor)).toBe(false)
    expect(liveClean.x).toBeGreaterThanOrEqual(liveAnchor.x + liveAnchor.w)

    const besideLines = besideResult.result
    expect(Array.isArray(besideLines)).toBe(true)
    expect(besideLines.some((line) => line.startsWith('problem '))).toBe(false)
    const cleanLine = besideLines.find((line) => line.startsWith(`item ${cleanId} `))
    expect(cleanLine).toContain(`at ${Math.round(liveClean.x)},${Math.round(liveClean.y)}`)

    // 2. Overlapping placement: live geometry overlaps, tool does NOT claim clean beside,
    // and post-change check flags the overlap naming both items.
    const overlapReply = await sendTurn(page, 'Place another note at 310, 260')
    await expect(overlapReply).toContainText('Overlap caught:')
    await expect(overlapReply).not.toContainText('Landed cleanly beside.')
    await expect(page.getByTestId('em-trace-missed')).toHaveCount(0)

    const overlapResult = harness.observed[1].toolResults[0]
    expect(overlapResult).toMatchObject({ ok: true, landed: true, confirmed: true })
    expect(overlapResult.createdIds).toHaveLength(1)
    const overlapId = overlapResult.createdIds[0]
    expect((overlapResult.notes || []).join(' ')).not.toMatch(/moved it beside/i)

    const shapesAfterOverlap = await readShapes(page)
    const liveOverlap = shapesAfterOverlap[overlapId]
    expect(liveOverlap).toBeTruthy()
    expect(rectsOverlap(liveOverlap, shapesAfterOverlap.anchor)).toBe(true)

    const overlapLines = overlapResult.result
    expect(Array.isArray(overlapLines)).toBe(true)
    const overlapItemLine = overlapLines.find((line) => line.startsWith(`item ${overlapId} `))
    expect(overlapItemLine).toContain(`at ${Math.round(liveOverlap.x)},${Math.round(liveOverlap.y)}`)
    const problemLine = overlapLines.find((line) => line.startsWith('problem ') && line.includes('cover each other'))
    expect(problemLine, `expected overlap problem in ${JSON.stringify(overlapLines)}`).toBeTruthy()
    expect(problemLine).toContain('anchor note "Anchor note"')
    expect(problemLine).toContain(`${overlapId} note "Overlapping note"`)
    expect(overlapLines.at(-1)).toBe('fix these in your next change, or say why they are as meant')
  } finally {
    await harness.cleanup()
  }
})
