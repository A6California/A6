/**
 * Native canvas — computed Mermaid object (create, render, failed revise).
 *
 * Hosted Em executor + persist/reload are omitted. Local bench has no
 * window.__executeEmAction; shapes go through __canvasStore and the same
 * buildComputedRenderPatch path ComputedShape uses.
 */
import { test, expect } from '@playwright/test'
import { BENCH_PATH } from './helpers/bench.js'
import { serveMermaidRuntimeLocally } from './helpers/mermaidRuntime.js'

const VALID_SOURCE = `flowchart TB
  A["01 · ARRIVE — Sea Ranch"] --> B["02 · DEPART — Henningsvær"]
  B --> C["03 · NOTICE — Point Reyes"]
  C --> D["04 · GATHER — Skien"]
  D --> E["05 · BEGIN AGAIN — Tromsø"]
  classDef quiet fill:#fbf8f4,stroke:#4a4038,color:#1a1917,stroke-width:1px
  class A,B,C,D,E quiet
  linkStyle default stroke:#4a4038,stroke-width:1px`
const INVALID_SOURCE = 'flowchart LR\n  broken (((('

test('creates, renders, and safely revises one computed object', async ({ page }) => {
  const id = 'computed-durable-wave-one'
  await serveMermaidRuntimeLocally(page)
  await page.goto(BENCH_PATH)
  await page.waitForSelector('.nce-root')
  await page.waitForFunction(() => Boolean(window.__canvasStore))
  await page.waitForTimeout(400)

  await page.evaluate(() => {
    const store = window.__canvasStore()
    store.reset()
    store.setCurrentTool('select')
    store.setCamera({ x: 0, y: 0, z: 1 })
  })

  const created = await page.evaluate(async ({ id, source }) => {
    const { createComputedShapeData } = await import('/src/canvas-engine/computed/computedObject.js')
    const store = window.__canvasStore()
    const data = createComputedShapeData({
      id,
      x: 520,
      y: 80,
      w: 420,
      h: 280,
      source,
      props: { renderer: 'mermaid' },
    })
    const assignedId = store.addShape(data)
    const shape = window.__canvasStore().shapes[assignedId]
    return { id: shape?.id, type: shape?.type, renderer: shape?.props?.renderer }
  }, { id, source: VALID_SOURCE })
  expect(created).toMatchObject({ id, type: 'computed', renderer: 'mermaid' })

  const rendered = await page.evaluate(async (shapeId) => {
    const { buildComputedRenderPatch } = await import('/src/canvas-engine/computed/renderComputed.js')
    const { history, updateShapesCommand } = await import('/src/canvas-engine/core/history.js')
    const store = window.__canvasStore()
    const result = await buildComputedRenderPatch(store.shapes[shapeId], { actor: 'user' })
    history.execute(updateShapesCommand(store, [{ id: shapeId, ...result.patch }]))
    return {
      ok: result.ok,
      hash: window.__canvasStore().shapes[shapeId].props.lastGoodOutputHash,
    }
  }, id)
  expect(rendered.ok).toBe(true)
  expect(rendered.hash).toMatch(/^fnv1a:/)

  const lastGood = await page.evaluate((shapeId) => window.__canvasStore().shapes[shapeId].props.lastGoodOutput, id)
  expect(lastGood).toContain('<svg')
  expect(lastGood).toContain('ARRIVE')
  expect(lastGood).toMatch(/BEGIN[\s\S]*AGAIN/)

  await expect(page.locator('[data-testid="computed-output"]')).toBeVisible()

  const failed = await page.evaluate(async ({ shapeId, source }) => {
    const { applyComputedSourceEdit } = await import('/src/canvas-engine/computed/computedObject.js')
    const { buildComputedRenderPatch } = await import('/src/canvas-engine/computed/renderComputed.js')
    const { history, updateShapesCommand } = await import('/src/canvas-engine/core/history.js')
    const store = window.__canvasStore()
    const live = store.shapes[shapeId]
    history.execute(updateShapesCommand(store, [{
      id: shapeId,
      props: applyComputedSourceEdit(live.props, { source }),
    }]))
    const next = window.__canvasStore().shapes[shapeId]
    const result = await buildComputedRenderPatch(next, { actor: 'user' })
    history.execute(updateShapesCommand(window.__canvasStore(), [{ id: shapeId, ...result.patch }]))
    return { ok: result.ok }
  }, { shapeId: id, source: INVALID_SOURCE })
  expect(failed.ok).toBe(false)
  expect(await page.evaluate((shapeId) => window.__canvasStore().shapes[shapeId].props.lastGoodOutput, id)).toBe(lastGood)
  await expect(page.locator('[data-testid="computed-output"]')).toBeVisible()
  await expect(page.locator('[data-testid="computed-error"]')).toBeVisible()

  const recovered = await page.evaluate(async ({ shapeId, source }) => {
    const { applyComputedSourceEdit } = await import('/src/canvas-engine/computed/computedObject.js')
    const { buildComputedRenderPatch } = await import('/src/canvas-engine/computed/renderComputed.js')
    const { history, updateShapesCommand } = await import('/src/canvas-engine/core/history.js')
    const store = window.__canvasStore()
    const live = store.shapes[shapeId]
    history.execute(updateShapesCommand(store, [{
      id: shapeId,
      props: applyComputedSourceEdit(live.props, { source }),
    }]))
    const next = window.__canvasStore().shapes[shapeId]
    const result = await buildComputedRenderPatch(next, { actor: 'user' })
    history.execute(updateShapesCommand(window.__canvasStore(), [{ id: shapeId, ...result.patch }]))
    const shape = window.__canvasStore().shapes[shapeId]
    return {
      ok: result.ok,
      renderedRevision: shape.props.renderedRevision,
      sourceRevision: shape.props.sourceRevision,
      hash: shape.props.lastGoodOutputHash,
      hasSvg: String(shape.props.lastGoodOutput || '').includes('<svg'),
    }
  }, { shapeId: id, source: VALID_SOURCE })
  expect(recovered.ok).toBe(true)
  expect(recovered.renderedRevision).toBe(recovered.sourceRevision)
  expect(recovered.hash).toMatch(/^fnv1a:/)
  expect(recovered.hasSvg).toBe(true)
})
