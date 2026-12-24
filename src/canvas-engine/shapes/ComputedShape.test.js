// @vitest-environment jsdom
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withProgram } from '../../../shared/svgKitProgram.js'
import { useCanvasStore } from '../core/store.js'
import { history } from '../core/history.js'
import {
  COMPUTED_SOURCE_MAX_CHARS,
  applyComputedSourceEdit,
  createComputedShapeData,
} from '../computed/computedObject.js'
import { A6_MERMAID_THEME_ID } from '../computed/mermaidTheme.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
if (typeof globalThis.requestAnimationFrame !== 'function') {
  globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 0)
}

const buildComputedRenderPatchMock = vi.fn()
vi.mock('../computed/renderComputed.js', () => ({
  buildComputedRenderPatch: (...args) => buildComputedRenderPatchMock(...args),
}))

const { ComputedShape } = await import('./ComputedShape.jsx')

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function setTextareaValue(textarea, value) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(textarea, value)
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
}

function setInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function makeMermaidShape(id = 'comp-1', source = 'flowchart LR\n  A[One] --> B[Two]') {
  return createComputedShapeData({
    id,
    x: 100,
    y: 100,
    w: 320,
    h: 220,
    source,
    lastGoodOutput: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text>One</text></svg>',
    props: { renderer: 'mermaid', rendererTheme: A6_MERMAID_THEME_ID },
  })
}

function makeKitSvgShape(id = 'kit-1', barTop = 215) {
  const program = `const barTop = ${barTop}\n`
  const markup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect y="${barTop}" width="10" height="10"/></svg>`
  return createComputedShapeData({
    id,
    x: 100,
    y: 100,
    w: 240,
    h: 200,
    source: withProgram(markup, program),
    lastGoodOutput: markup,
    props: { renderer: 'svg' },
  })
}

function mountComputed(shapeId) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)

  function Harness() {
    const shape = useCanvasStore((s) => s.shapes[shapeId])
    const selected = useCanvasStore((s) => s.selectedIds.has(shapeId))
    if (!shape) return null
    return createElement(ComputedShape, { shape, selected })
  }

  act(() => {
    root.render(createElement(Harness))
  })

  return {
    host,
    unmount() {
      act(() => {
        root.unmount()
      })
      host.remove()
    },
  }
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('ComputedShape UX-77 and UX-84 regressions', () => {
  let mounted = null
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    buildComputedRenderPatchMock.mockReset()
    history.clear()
    useCanvasStore.getState().reset()
    useCanvasStore.setState({ readonly: false })
    globalThis.fetch = vi.fn()
  })

  afterEach(() => {
    mounted?.unmount()
    mounted = null
    vi.useRealTimers()
    globalThis.fetch = originalFetch
  })

  it('drops stale handleRender output when sourceRevision changes while rendering', async () => {
    const renderDeferred = deferred()
    buildComputedRenderPatchMock.mockReturnValueOnce(renderDeferred.promise)

    const store = useCanvasStore.getState()
    store.addShape(makeMermaidShape('comp-1'))
    store.setSelection(['comp-1'])
    store.setEditingId('comp-1')
    mounted = mountComputed('comp-1')

    const renderBtn = mounted.host.querySelector('[data-testid="computed-source-render"]')
    act(() => {
      renderBtn.click()
    })
    expect(buildComputedRenderPatchMock).toHaveBeenCalledTimes(1)

    act(() => {
      const s = useCanvasStore.getState()
      const live = s.shapes['comp-1']
      s.updateShape('comp-1', {
        props: applyComputedSourceEdit(live.props, { source: 'flowchart LR\n  N[Newer] --> M[Winner]' }),
      })
    })
    const newerProps = useCanvasStore.getState().shapes['comp-1'].props

    renderDeferred.resolve({
      ok: true,
      patch: {
        props: {
          ...newerProps,
          source: 'flowchart LR\n  A[One] --> B[Two]',
          sourceRevision: 1,
          renderedRevision: 1,
          lastGoodOutput: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text>Stale</text></svg>',
        },
      },
    })
    await flushMicrotasks()

    const after = useCanvasStore.getState().shapes['comp-1'].props
    expect(after.source).toContain('Newer')
    expect(after.sourceRevision).toBe(newerProps.sourceRevision)
    expect(after.lastGoodOutput).not.toContain('Stale')
  })

  it('bails cleanly when shape is deleted while handleRender is pending', async () => {
    const renderDeferred = deferred()
    buildComputedRenderPatchMock.mockReturnValueOnce(renderDeferred.promise)

    const store = useCanvasStore.getState()
    store.addShape(makeMermaidShape('comp-del'))
    store.setSelection(['comp-del'])
    store.setEditingId('comp-del')
    mounted = mountComputed('comp-del')

    act(() => {
      mounted.host.querySelector('[data-testid="computed-source-render"]').click()
    })
    act(() => {
      useCanvasStore.getState().deleteShape('comp-del')
    })

    renderDeferred.resolve({
      ok: true,
      patch: {
        props: {
          source: 'flowchart LR\n  A[One] --> B[Two]',
          lastGoodOutput: '<svg viewBox="0 0 10 10"/>',
        },
      },
    })
    await flushMicrotasks()

    expect(useCanvasStore.getState().shapes['comp-del']).toBeUndefined()
  })

  it('drops stale applyRedrawn output when sourceRevision changes while redrawing a kit graphic', async () => {
    vi.useFakeTimers()
    const renderDeferred = deferred()
    buildComputedRenderPatchMock.mockReturnValueOnce(renderDeferred.promise)
    const redrawnSvg = withProgram(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect y="225" width="10" height="10"/></svg>',
      'const barTop = 225\n',
    )
    globalThis.fetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ svg: redrawnSvg }),
    })

    const store = useCanvasStore.getState()
    store.addShape(makeKitSvgShape('kit-1', 215))
    store.setSelection(['kit-1'])
    store.setEditingId('kit-1')
    mounted = mountComputed('kit-1')

    const field = mounted.host.querySelector('[data-testid="kit-value-barTop"]')
    act(() => {
      setInputValue(field, '225')
    })
    await act(async () => {
      vi.advanceTimersByTime(180)
    })
    await flushMicrotasks()
    expect(buildComputedRenderPatchMock).toHaveBeenCalledTimes(1)

    act(() => {
      const s = useCanvasStore.getState()
      const live = s.shapes['kit-1']
      s.updateShape('kit-1', {
        props: applyComputedSourceEdit(live.props, {
          source: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="20"/></svg>',
        }),
      })
    })
    const newerProps = useCanvasStore.getState().shapes['kit-1'].props

    renderDeferred.resolve({
      ok: true,
      patch: {
        props: {
          ...newerProps,
          source: redrawnSvg,
          sourceRevision: 2,
          renderedRevision: 2,
          lastGoodOutput: '<svg id="stale-kit"/>',
        },
      },
    })
    await flushMicrotasks()

    const after = useCanvasStore.getState().shapes['kit-1'].props
    expect(after.sourceRevision).toBe(newerProps.sourceRevision)
    expect(after.source).toContain('<circle')
    expect(after.lastGoodOutput).not.toContain('stale-kit')
  })

  it('catches oversized drafts safely on blur, render click, and panel close', () => {
    const store = useCanvasStore.getState()
    const initialSource = 'flowchart LR\n  A[One] --> B[Two]'
    store.addShape(makeMermaidShape('comp-big', initialSource))
    store.setSelection(['comp-big'])
    store.setEditingId('comp-big')
    mounted = mountComputed('comp-big')

    const textarea = mounted.host.querySelector('[data-testid="computed-source"]')
    const oversized = 'a'.repeat(COMPUTED_SOURCE_MAX_CHARS + 5)

    expect(() => {
      act(() => {
        setTextareaValue(textarea, oversized)
      })
      act(() => {
        textarea.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
      })
    }).not.toThrow()

    const errEl = mounted.host.querySelector('[data-testid="computed-source-error"]')
    expect(errEl?.textContent).toContain('100,000')
    expect(useCanvasStore.getState().shapes['comp-big'].props.source).toBe(initialSource)

    expect(() => {
      act(() => {
        mounted.host.querySelector('[data-testid="computed-source-render"]').click()
      })
    }).not.toThrow()
    expect(buildComputedRenderPatchMock).not.toHaveBeenCalled()
    expect(mounted.host.querySelector('[data-testid="computed-source-error"]')?.textContent).toContain('100,000')
    expect(useCanvasStore.getState().shapes['comp-big'].props.source).toBe(initialSource)

    expect(() => {
      act(() => {
        useCanvasStore.getState().setEditingId(null)
      })
    }).not.toThrow()
    expect(useCanvasStore.getState().shapes['comp-big'].props.source).toBe(initialSource)
  })

  it('hides chrome, closes source panel without persisting unsaved drafts, and ignores Enter in readonly mode', () => {
    const store = useCanvasStore.getState()
    const initialSource = 'flowchart LR\n  A[One] --> B[Two]'
    store.addShape(makeMermaidShape('comp-ro', initialSource))
    store.setSelection(['comp-ro'])
    mounted = mountComputed('comp-ro')

    expect(mounted.host.querySelector('[data-testid="computed-chrome"]')).not.toBeNull()

    act(() => {
      mounted.host.querySelector('[data-testid="computed-edit-source"]').click()
    })
    expect(mounted.host.querySelector('[data-testid="computed-source-panel"]')).not.toBeNull()

    const textarea = mounted.host.querySelector('[data-testid="computed-source"]')
    act(() => {
      setTextareaValue(textarea, 'flowchart LR\n  X[Unsaved] --> Y[Edit]')
    })

    act(() => {
      useCanvasStore.setState({ readonly: true })
    })

    expect(mounted.host.querySelector('[data-testid="computed-chrome"]')).toBeNull()
    expect(mounted.host.querySelector('[data-testid="computed-source-panel"]')).toBeNull()
    expect(useCanvasStore.getState().editingId).toBeNull()
    expect(useCanvasStore.getState().shapes['comp-ro'].props.source).toBe(initialSource)

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(useCanvasStore.getState().editingId).toBeNull()
    expect(mounted.host.querySelector('[data-testid="computed-source-panel"]')).toBeNull()
  })
})
