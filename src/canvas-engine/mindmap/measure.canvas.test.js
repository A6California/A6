/**
 * The window's measure (measure.js) really measures with the document's canvas.
 *
 * measure.js asks the document for a canvas once and keeps it, so each case
 * loads the module afresh with the document it should find.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NODE_FONT, NODE_MAX_W, NODE_W, estimateTextWidth } from './measureCore.js'

/** A document whose canvas says every character is `perChar` px wide. */
function documentWithCanvas(perChar, seen = {}) {
  const ctx = {
    set font(value) { seen.font = value },
    measureText: (text) => ({ width: String(text).length * perChar }),
  }
  return { createElement: (tag) => ({ getContext: (kind) => (tag === 'canvas' && kind === '2d' ? ctx : null) }) }
}

async function measureWith(document) {
  vi.resetModules()
  if (document) vi.stubGlobal('document', document)
  return import('./measure.js')
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('measure.js in the window', () => {
  it("takes a text's width from the document's canvas, in the node's font", async () => {
    const seen = {}
    const { measureTextWidth } = await measureWith(documentWithCanvas(20, seen))
    expect(measureTextWidth('Plan')).toBe(80)
    expect(measureTextWidth('Plan')).not.toBe(estimateTextWidth('Plan'))
    expect(seen.font).toBe(NODE_FONT)
  })

  it('sizes a node from that width: wide glyphs make a wider node than the estimate would', async () => {
    const label = 'Twelve chars'
    const wide = (await measureWith(documentWithCanvas(20))).measureNodeSize(label)
    const narrow = (await measureWith(documentWithCanvas(1))).measureNodeSize(label)
    expect(narrow.w).toBe(NODE_W)
    expect(wide.w).toBeGreaterThan(narrow.w)
    expect(wide.w).toBeLessThanOrEqual(NODE_MAX_W)
  })

  it('falls back to the estimate when the document has no canvas to give, or there is no document', async () => {
    const none = { createElement: () => ({ getContext: () => null }) }
    expect((await measureWith(none)).measureTextWidth('Plan')).toBe(estimateTextWidth('Plan'))
    const throws = { createElement: () => { throw new Error('no canvas here') } }
    expect((await measureWith(throws)).measureTextWidth('Plan')).toBe(estimateTextWidth('Plan'))
    expect((await measureWith(null)).measureTextWidth('Plan')).toBe(estimateTextWidth('Plan'))
  })
})
