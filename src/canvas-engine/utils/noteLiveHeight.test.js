// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_LIVE_NOTE_HEIGHT, measureNoteLiveHeight } from './noteLiveHeight.js'

function buildNoteDom({
  offsetWidth = 340,
  clientHeight = 160,
  zoom = 1,
  padTop = 32,
  padBottom = 32,
  lastBottomFromPmTop = 180,
  lastMarginBottom = 0,
  wrapScrollHeight = 160,
  pmScrollHeight = 160,
  lastOffsetTop = 120,
  lastOffsetHeight = 60,
} = {}) {
  const container = document.createElement('div')
  container.className = 'nce-note'
  const wrap = document.createElement('div')
  wrap.className = 'nce-note__tiptap-wrap'
  const pm = document.createElement('div')
  pm.className = 'ProseMirror'
  const last = document.createElement('p')
  pm.appendChild(last)
  wrap.appendChild(pm)
  container.appendChild(wrap)

  Object.defineProperty(container, 'offsetWidth', { value: offsetWidth })
  Object.defineProperty(container, 'clientHeight', { value: clientHeight })
  Object.defineProperty(pm, 'offsetWidth', { value: offsetWidth })
  Object.defineProperty(pm, 'scrollHeight', { value: pmScrollHeight })
  Object.defineProperty(wrap, 'scrollHeight', { value: wrapScrollHeight })
  Object.defineProperty(last, 'offsetTop', { value: lastOffsetTop })
  Object.defineProperty(last, 'offsetHeight', { value: lastOffsetHeight })

  pm.getBoundingClientRect = () => ({
    top: 100,
    left: 50,
    width: offsetWidth * zoom,
    height: clientHeight * zoom,
    bottom: 100 + clientHeight * zoom,
    right: 50 + offsetWidth * zoom,
  })
  last.getBoundingClientRect = () => ({
    top: 100 + (lastBottomFromPmTop - 26) * zoom,
    left: 50 + 32 * zoom,
    width: 200 * zoom,
    height: 26 * zoom,
    bottom: 100 + lastBottomFromPmTop * zoom,
    right: 50 + 232 * zoom,
  })

  vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => {
    if (el === pm) return { paddingTop: `${padTop}px`, paddingBottom: `${padBottom}px` }
    if (el === last) return { marginBottom: `${lastMarginBottom}px` }
    return { paddingTop: '0px', paddingBottom: '0px', marginBottom: '0px' }
  })

  return { container, wrap, pm, last }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('measureNoteLiveHeight', () => {
  it('returns null when nodes are missing or layout is unavailable (jsdom default 0 width)', () => {
    expect(measureNoteLiveHeight(null)).toBeNull()
    const { container } = buildNoteDom({ offsetWidth: 0 })
    expect(measureNoteLiveHeight(container)).toBeNull()
  })

  it('measures exact board-space height across zooms and rounds fractional pixels up', () => {
    const z1 = buildNoteDom({ zoom: 1, lastBottomFromPmTop: 180.2, padBottom: 32 })
    expect(measureNoteLiveHeight(z1.container)).toBe(213)

    const zOut = buildNoteDom({ zoom: 0.57, lastBottomFromPmTop: 180.2, padBottom: 32 })
    expect(measureNoteLiveHeight(zOut.container)).toBe(213)

    const zIn = buildNoteDom({ zoom: 1.5, lastBottomFromPmTop: 180.2, padBottom: 32 })
    expect(measureNoteLiveHeight(zIn.container)).toBe(213)
  })

  it('uses local offsetTop/offsetHeight when the shape is rotated', () => {
    const { container } = buildNoteDom({
      lastOffsetTop: 210,
      lastOffsetHeight: 30,
      lastMarginBottom: 4,
      padBottom: 26,
    })
    expect(measureNoteLiveHeight(container, { rotation: 15 })).toBe(270)
  })

  it('does not inflate height from flex-stretched scrollHeight when content fits inside clientHeight', () => {
    const { container } = buildNoteDom({
      clientHeight: 480,
      wrapScrollHeight: 480,
      pmScrollHeight: 480,
      lastBottomFromPmTop: 90,
      padBottom: 32,
    })
    expect(measureNoteLiveHeight(container)).toBe(122)
  })

  it('honors overflow scrollHeight when it exceeds clientHeight and caps at MAX_LIVE_NOTE_HEIGHT', () => {
    const overflow = buildNoteDom({
      clientHeight: 240,
      wrapScrollHeight: 280,
      pmScrollHeight: 260,
      lastBottomFromPmTop: 220,
      padBottom: 26,
    })
    expect(measureNoteLiveHeight(overflow.container)).toBe(280)

    const capped = buildNoteDom({
      clientHeight: 3000,
      lastBottomFromPmTop: 5000,
      padBottom: 32,
    })
    expect(measureNoteLiveHeight(capped.container)).toBe(MAX_LIVE_NOTE_HEIGHT)
  })
})
