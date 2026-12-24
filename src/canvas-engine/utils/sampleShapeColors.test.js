import { describe, expect, it } from 'vitest'
import {
  extractDominantHexFromPixels,
  extractInlineMarkHexes,
  extractPaletteFromPixels,
  normalizeHexColor,
  readShapeColors,
  regionToImagePixelBox,
} from './sampleShapeColors.js'

function makeBuffer(w, h, fillFn) {
  const out = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const [r, g, b, a = 255] = fillFn(x, y)
      const i = (y * w + x) * 4
      out[i] = r
      out[i + 1] = g
      out[i + 2] = b
      out[i + 3] = a
    }
  }
  return out
}

describe('sampleShapeColors', () => {
  it('extracts exact dominant hex while ignoring dark text outliers', () => {
    // 85% periwinkle #c6c9ed (198,201,237) + 15% black text (20,20,20)
    const buf = makeBuffer(20, 20, (x, y) => (y < 3 ? [20, 20, 20] : [198, 201, 237]))
    const res = extractDominantHexFromPixels(buf, 20, 20)
    expect(res.hex).toBe('#c6c9ed')
    expect(res.contrastText).toBe('#18181b')
    expect(res.coverage).toBeGreaterThan(0.8)
  })

  it('extracts distinct palette swatches in dominance order', () => {
    const buf = makeBuffer(30, 10, (x) => {
      if (x < 12) return [198, 201, 237] // #c6c9ed (40%)
      if (x < 22) return [224, 230, 210] // #e0e6d2 (33%)
      return [241, 214, 212] // #f1d6d4 (27%)
    })
    const palette = extractPaletteFromPixels(buf, 30, 10, 4)
    expect(palette.map((p) => p.hex)).toEqual(['#c6c9ed', '#e0e6d2', '#f1d6d4'])
  })

  it('resolves exact hex colors for notes, primitives, frames, text, arrows, and inline marks', () => {
    expect(normalizeHexColor('yellow', { isNote: true })).toBe('#f5ca49')
    expect(normalizeHexColor('#C6C9ED')).toBe('#c6c9ed')
    expect(normalizeHexColor('rgb(224, 230, 210)')).toBe('#e0e6d2')

    const note = readShapeColors({ id: 'n1', type: 'note', props: { color: '#C6C9ED' } })
    expect(note).toMatchObject({ id: 'n1', fill: '#c6c9ed', contrastText: '#18181b' })

    const rect = readShapeColors({ id: 'r1', type: 'primitive', props: { fill: '#e0e6d2', stroke: '#2A2929' } })
    expect(rect).toMatchObject({ id: 'r1', fill: '#e0e6d2', stroke: '#2a2929' })

    const text = readShapeColors({
      id: 't1',
      type: 'text',
      props: {
        color: '#3f3f46',
        htmlContent: '<p><mark data-color="#f6d45a">a</mark> <mark data-color="#cfe8ff">b</mark></p>',
      },
    })
    expect(text).toMatchObject({ id: 't1', textColor: '#3f3f46', marks: ['#f6d45a', '#cfe8ff'] })
    expect(extractInlineMarkHexes('<mark data-color="#E5D4FF">x</mark>')).toEqual(['#e5d4ff'])
  })

  it('maps cropped and matte-framed image regions accurately into bitmap pixels', () => {
    // 1000x1000 natural image displayed cropped at 2x scale (500x500 visible window centered on image)
    const cropped = {
      id: 'img-1',
      type: 'image',
      x: 100,
      y: 200,
      w: 500,
      h: 500,
      props: { imageFillScale: 2, imagePanX: 0, imagePanY: 0 },
    }
    const centerBox = regionToImagePixelBox({ rx: 0.5, ry: 0.5 }, cropped, 1000, 1000)
    expect(centerBox.sx).toBeGreaterThanOrEqual(490)
    expect(centerBox.sx).toBeLessThanOrEqual(505)
    expect(centerBox.sy).toBeGreaterThanOrEqual(490)
    expect(centerBox.sy).toBeLessThanOrEqual(505)

    // Matte-framed image: 50px bottom padding means photo viewport is 500x500 out of 500x550 shape
    const matte = {
      id: 'img-2',
      type: 'image',
      x: 0,
      y: 0,
      w: 500,
      h: 550,
      props: { matteFrame: true },
    }
    const bottomOfPhoto = regionToImagePixelBox({ rx: 0.5, ry: 250 / 550 }, matte, 1000, 1000)
    expect(bottomOfPhoto.sy).toBeGreaterThanOrEqual(480)
    expect(bottomOfPhoto.sy).toBeLessThanOrEqual(510)
  })
})
