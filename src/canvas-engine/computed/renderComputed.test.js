import { describe, expect, it } from 'vitest'
import { buildComputedRenderPatch, classifyComputedRenderError } from './renderComputed.js'
import { applyComputedSourceEdit, createComputedShapeData } from './computedObject.js'

describe('computed render recovery classification', () => {
  it('does not waste retries when the renderer runtime is absent', () => {
    expect(classifyComputedRenderError(new Error('Mermaid runtime failed to initialize'))).toEqual({
      code: 'renderer_runtime_unavailable',
      stage: 'runtime',
      retryable: false,
      recovery: { action: 'stop_and_report', maxAttempts: 1 },
    })
  })

  it('gives Em a bounded source-repair loop for parser failures', () => {
    expect(classifyComputedRenderError(new Error('Parse error on line 2'))).toEqual({
      code: 'renderer_source_invalid',
      stage: 'source',
      retryable: true,
      recovery: { action: 'edit_source_then_render', maxAttempts: 2 },
    })
  })

  it('permits one same-operation retry for a timeout', () => {
    expect(classifyComputedRenderError(new Error('Mermaid render timed out'))).toMatchObject({
      code: 'renderer_timeout',
      retryable: true,
      recovery: { action: 'retry_render', maxAttempts: 2 },
    })
  })
})

describe('computed render patch for hand-written SVG', () => {
  const svgShape = (source) => createComputedShapeData({
    id: 'svg-1', source, props: { renderer: 'svg', rendererVersion: '1' },
  })

  it('reports the visible text of the rendered output', async () => {
    const result = await buildComputedRenderPatch(svgShape(
      '<svg viewBox="0 0 200 40"><text x="4" y="24">Quarterly <tspan>plan</tspan></text></svg>',
    ))
    expect(result.ok).toBe(true)
    expect(result.receipt.visibleText).toBe('Quarterly plan')
    expect(result.patch.props).toMatchObject({ renderer: 'svg', rendererVersion: '1', outputKind: 'svg' })
    expect(result.patch.props.lastGoodOutput).toContain('xmlns="http://www.w3.org/2000/svg"')
    expect(result.patch.meta.computed.lastRenderRuntime).toBe('inline-svg')
  })

  it('fits a square icon to its own size, not the Mermaid floor', async () => {
    const result = await buildComputedRenderPatch(svgShape('<svg width="80" height="80" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/></svg>'))
    expect(result.patch).toMatchObject({ w: 80, h: 80 })
    expect(result.receipt.size).toEqual({ w: 80, h: 80 })
  })

  it('keeps the old size and last good output when the source is broken', async () => {
    const good = await buildComputedRenderPatch(svgShape('<svg viewBox="0 0 64 32"><rect width="64" height="32"/></svg>'))
    const shape = { ...svgShape('not svg'), props: { ...good.patch.props, source: 'not svg', sourceRevision: 2 } }
    const failed = await buildComputedRenderPatch(shape)
    expect(failed.ok).toBe(false)
    expect(failed.patch.w).toBeUndefined()
    expect(failed.patch.props.lastGoodOutput).toBe(good.patch.props.lastGoodOutput)
    expect(failed.receipt.code).toBe('renderer_source_invalid')
  })
})

describe('computed render keeps a resized SVG at its size', () => {
  const ICON = '<svg width="80" height="80" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/></svg>'
  const svgShape = (extra = {}) => ({
    ...createComputedShapeData({ id: 'svg-2', w: 400, h: 400, source: ICON, props: { renderer: 'svg', rendererVersion: '1' } }),
    ...extra,
  })

  it('fits the natural size on the first render', async () => {
    const first = await buildComputedRenderPatch(svgShape())
    expect(first.patch).toMatchObject({ w: 80, h: 80 })
  })

  it('keeps a resized w/h when the graphic is rendered again after a source edit', async () => {
    const first = await buildComputedRenderPatch(svgShape())
    const resized = { ...svgShape(), w: 240, h: 240, props: applyComputedSourceEdit(first.patch.props, { source: ICON.replace('r="9"', 'r="10"') }) }
    const again = await buildComputedRenderPatch(resized)
    expect(again.ok).toBe(true)
    expect(again.patch.w).toBeUndefined()
    expect(again.patch.h).toBeUndefined()
    expect(again.receipt.size).toBeUndefined()
    expect(again.patch.props.lastGoodOutput).toContain('r="10"')
  })

  it('keeps an explicit box on the first render when fit is false', async () => {
    const shape = svgShape({ props: createComputedShapeData({ source: '<svg viewBox="0 0 24 24"><path d="M2 12h20"/></svg>', props: { renderer: 'svg' } }).props })
    const kept = await buildComputedRenderPatch(shape, { fit: false })
    expect(kept.ok).toBe(true)
    expect(kept.patch.w).toBeUndefined()
    expect(kept.patch.h).toBeUndefined()
    expect(shape).toMatchObject({ w: 400, h: 400 })
  })

})
