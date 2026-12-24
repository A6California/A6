import { describe, expect, it } from 'vitest'
import { fitSvgToContent } from './mermaidRenderer.js'

const SVG = '<svg width="100%" viewBox="0 0 500 300" style="max-width: 500px;"><g/></svg>'

describe('fitSvgToContent', () => {
  it('widens the box for a label drawn past the right edge', () => {
    const out = fitSvgToContent(SVG, { x: 0, y: 0, width: 520, height: 300 })
    expect(out).toContain('viewBox="0 0 526 300"')
    expect(out).toContain('max-width: 526px')
  })

  it('leaves a diagram whose content fits', () => {
    expect(fitSvgToContent(SVG, { x: 10, y: 10, width: 400, height: 200 })).toBe(SVG)
  })

  it('leaves a box alone for content far beyond it, or no measure at all', () => {
    expect(fitSvgToContent(SVG, { x: 0, y: 0, width: 5000, height: 300 })).toBe(SVG)
    expect(fitSvgToContent(SVG, null)).toBe(SVG)
    expect(fitSvgToContent('<svg></svg>', { x: 0, y: 0, width: 5, height: 5 })).toBe('<svg></svg>')
  })
})
