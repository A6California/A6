import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useBoardBackground } from './boardView.js'

const s = () => useBoardBackground.getState()

describe('useBoardBackground', () => {
  beforeEach(() => {
    useBoardBackground.setState({ canvasId: null, mode: 'cells', chosen: false, persist: null })
  })

  it('adopts the runtime pattern for the open board', () => {
    s().open('home', 'cells', vi.fn())
    expect(s().adopt('home', 'dots')).toBe(true)
    expect(s().mode).toBe('dots')
  })

  it('a late load never overwrites a pattern the person just chose', () => {
    const persist = vi.fn()
    s().open('home', 'cells', persist)
    s().choose('pages')
    expect(s().adopt('home', 'cells')).toBe(false)
    expect(s().mode).toBe('pages')
    expect(persist).toHaveBeenCalledWith('pages')
  })

  it("ignores another board's load", () => {
    s().open('home', 'dots', vi.fn())
    expect(s().adopt('daily-2031-01-01', 'cells')).toBe(false)
    expect(s().mode).toBe('dots')
  })

  it('persists only on a choice, never on open or adopt', () => {
    const persist = vi.fn()
    s().open('home', 'cells', persist)
    s().adopt('home', 'dots')
    expect(persist).not.toHaveBeenCalled()
    expect(s().cycle()).toBe('page')
    expect(persist).toHaveBeenCalledTimes(1)
  })
})

describe('board view requests', () => {
  it('a read waits for a pattern save still in flight', async () => {
    const { fetchBoardView, postBoardView } = await import('./boardView.js')
    const order = []
    let finishPost
    vi.stubGlobal('fetch', vi.fn((url, init) => {
      if (init?.method === 'POST') {
        order.push('post')
        return new Promise((resolve) => { finishPost = () => { order.push('post-done'); resolve({ ok: true }) } })
      }
      order.push('get')
      return Promise.resolve({ ok: true, json: async () => ({ background: 'page', lastBackground: 'page' }) })
    }))
    postBoardView('daily-2031-05-01', { background: 'page' })
    const read = fetchBoardView('daily-2031-05-02')
    await Promise.resolve()
    expect(order).toEqual(['post'])
    finishPost()
    expect((await read).background).toBe('page')
    expect(order).toEqual(['post', 'post-done', 'get'])
    vi.unstubAllGlobals()
  })
})
