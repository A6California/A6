// @vitest-environment jsdom
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withProgram } from '../../../shared/svgKitProgram.js'
import { useKitValues } from './KitValues.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeKitShape(barTop = 215, accent = '#C85A32') {
  const program = `const barTop = ${barTop}, accent = '${accent}'\n`
  const markup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect y="${barTop}" width="10" height="10" fill="${accent}"/></svg>`
  return {
    id: 'kit-1',
    type: 'computed',
    props: {
      renderer: 'svg',
      source: withProgram(markup, program),
    },
  }
}

function mountHook(initialShape, onRedrawn) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  let latest = null

  function Harness({ shape }) {
    latest = useKitValues(shape, onRedrawn)
    return null
  }

  act(() => {
    root.render(createElement(Harness, { shape: initialShape }))
  })

  return {
    get: () => latest,
    rerender(nextShape) {
      act(() => {
        root.render(createElement(Harness, { shape: nextShape }))
      })
    },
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

describe('useKitValues debounce flush on unmount', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    vi.useFakeTimers()
    globalThis.fetch = vi.fn()
  })

  afterEach(() => {
    vi.useRealTimers()
    globalThis.fetch = originalFetch
  })

  it('flushes a pending edit synchronously on unmount instead of discarding it', async () => {
    const redrawnSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect y="225" width="10" height="10"/></svg>'
    const onRedrawn = vi.fn()
    globalThis.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({ svg: redrawnSvg }),
    })

    const mounted = mountHook(makeKitShape(215), onRedrawn)
    act(() => {
      mounted.get().change('barTop', '225')
    })

    await act(async () => {
      vi.advanceTimersByTime(50)
    })
    expect(globalThis.fetch).not.toHaveBeenCalled()

    mounted.unmount()
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    const sent = JSON.parse(globalThis.fetch.mock.calls[0][1].body)
    expect(sent.program).toContain('const barTop = 225')

    await flushMicrotasks()
    expect(onRedrawn).toHaveBeenCalledTimes(1)
    expect(onRedrawn).toHaveBeenCalledWith(redrawnSvg)
  })

  it('keeps the stale-response ticket guard intact when an earlier request resolves late', async () => {
    const first = deferred()
    const second = deferred()
    const onRedrawn = vi.fn()
    globalThis.fetch
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)

    const mounted = mountHook(makeKitShape(215), onRedrawn)
    act(() => {
      mounted.get().change('barTop', '220')
    })
    await act(async () => {
      vi.advanceTimersByTime(180)
    })
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)

    act(() => {
      mounted.get().change('barTop', '230')
    })
    mounted.unmount()
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
    expect(JSON.parse(globalThis.fetch.mock.calls[1][1].body).program).toContain('const barTop = 230')

    first.resolve({ ok: true, json: async () => ({ svg: '<svg id="stale"/>' }) })
    await flushMicrotasks()
    expect(onRedrawn).not.toHaveBeenCalled()

    second.resolve({ ok: true, json: async () => ({ svg: '<svg id="fresh"/>' }) })
    await flushMicrotasks()
    expect(onRedrawn).toHaveBeenCalledTimes(1)
    expect(onRedrawn).toHaveBeenCalledWith('<svg id="fresh"/>')
  })

  it('cancels a pending debounce without flushing when source changes externally', async () => {
    const onRedrawn = vi.fn()
    const mounted = mountHook(makeKitShape(215), onRedrawn)
    act(() => {
      mounted.get().change('barTop', '225')
    })
    mounted.rerender(makeKitShape(250))
    mounted.unmount()
    await flushMicrotasks()
    expect(globalThis.fetch).not.toHaveBeenCalled()
    expect(onRedrawn).not.toHaveBeenCalled()
  })

  it('does not fetch when unmounting with no pending edits', async () => {
    const onRedrawn = vi.fn()
    const mounted = mountHook(makeKitShape(215), onRedrawn)
    mounted.unmount()
    await flushMicrotasks()
    expect(globalThis.fetch).not.toHaveBeenCalled()
    expect(onRedrawn).not.toHaveBeenCalled()
  })
})
