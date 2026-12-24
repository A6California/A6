import { describe, expect, it } from 'vitest'
import { exportHighlightBar } from './exportHighlightBar.js'

describe('exportHighlightBar', () => {
  const metrics = { emAscent: 21, emDescent: 5, lineHeightPx: 31.9 }

  it('drops the em box by the measured line leading', () => {
    const bar = exportHighlightBar(
      { left: 12, top: 40, width: 180, height: 26 },
      metrics,
    )
    expect(bar.left).toBe(12)
    expect(bar.width).toBe(180)
    expect(bar.height).toBe(26)
    expect(bar.top).toBeCloseTo(40 + (31.9 - 26) - 2.5, 5)
  })

  it('lifts the em box so cap padding matches the descender', () => {
    const bar = exportHighlightBar(
      { left: 0, top: 0, width: 40, height: 26 },
      metrics,
    )
    const unlifted = 31.9 - 26
    expect(bar.top).toBeCloseTo(unlifted - 2.5, 5)
    expect(bar.height).toBe(26)
  })

  it('does not add leading when the rect is already the line box', () => {
    const bar = exportHighlightBar(
      { left: 0, top: 10, width: 80, height: 31.9 },
      metrics,
    )
    expect(bar.top).toBe(10)
    expect(bar.height).toBe(26)
  })

  it('keeps the rect when the font em box was not measured', () => {
    const bar = exportHighlightBar(
      { left: 4, top: 8, width: 20, height: 18 },
      {},
    )
    expect(bar).toEqual({ left: 4, top: 8, width: 20, height: 18 })
  })
})
