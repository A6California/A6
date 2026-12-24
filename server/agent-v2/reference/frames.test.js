import { describe, expect, it } from 'vitest'
import jpeg from 'jpeg-js'
import {
  FRAME_ASPECT,
  FRAME_WORDS,
  captureOptionsForFrame,
  frameLabel,
  frameWordGuide,
  fullPageStrip,
  normalizeHuntFrame,
  wantsGraphics,
} from './frames.js'

function jpegOf(width, height, value = 30) {
  const data = Buffer.alloc(width * height * 4, value)
  return Buffer.from(jpeg.encode({ width, height, data }, 80).data)
}

describe('hunt frames', () => {
  it('defaults to the subject section and keeps a named section', () => {
    expect(normalizeHuntFrame()).toEqual({ frame: 'section', section: 'subject' })
    expect(normalizeHuntFrame('nonsense')).toEqual({ frame: 'section', section: 'subject' })
    expect(normalizeHuntFrame('Full Page')).toEqual({ frame: 'full-page', section: null })
    expect(normalizeHuntFrame('section', ' Pricing ')).toEqual({ frame: 'section', section: 'pricing' })
    expect(normalizeHuntFrame('window', 'pricing')).toEqual({ frame: 'window', section: null })
  })

  it('maps each frame onto a capture target', () => {
    expect(captureOptionsForFrame({ frame: 'window' })).toEqual({ target: 'fold' })
    expect(captureOptionsForFrame({ frame: 'full-page' })).toEqual({ target: 'fold' })
    expect(captureOptionsForFrame({ frame: 'image' })).toEqual({
      target: 'assets', assetLimit: 2, imageHints: { graphics: false, tokens: [] },
    })
    expect(captureOptionsForFrame({ frame: 'image' }, { tokens: ['japanese', 'kamon', 'crests'] }).imageHints)
      .toEqual({ graphics: true, tokens: ['japanese', 'kamon', 'crests'] })
    expect(captureOptionsForFrame({ frame: 'section', section: 'subject' })).toEqual({ target: 'subject' })
    expect(captureOptionsForFrame({ frame: 'section', section: 'footer' })).toEqual({ target: 'section', section: 'footer' })
    expect(frameLabel({ frame: 'section', section: 'footer' })).toBe('Footer')
    expect(frameLabel({ frame: 'section', section: 'subject' })).toBe('Subjects')
  })

  it('cuts a long page and pads a short one into the same strip', () => {
    const long = jpeg.decode(fullPageStrip(jpegOf(288, 1200)))
    const short = jpeg.decode(fullPageStrip(jpegOf(288, 300)))
    for (const strip of [long, short]) {
      expect(strip.width).toBe(288)
      expect(strip.height).toBe(Math.round(288 * FRAME_ASPECT['full-page']))
    }
    // A real 1440-wide shot is scaled down to 720 wide.
    const real = jpeg.decode(fullPageStrip(jpegOf(1440, 900)))
    expect([real.width, real.height]).toEqual([720, 1800])
    // The short page is dark on top and padded light grey below.
    const at = (img, y) => img.data[(y * img.width + 10) * 4]
    expect(at(short, 20)).toBeLessThan(80)
    expect(at(short, short.height - 20)).toBeGreaterThan(200)
    expect(at(long, long.height - 20)).toBeLessThan(80)
    expect(fullPageStrip(Buffer.from('nope'))).toBeNull()
  })

  it('sends crests, logos, icons and other marks to the image frame', () => {
    for (const word of ['crests', 'logos', 'icons', 'emblems', 'symbols', 'marks', 'badges']) {
      expect(FRAME_WORDS.image).toContain(word)
      expect(frameWordGuide()).toMatch(new RegExp(`"${word}"[^;]*is "image"`))
    }
    expect(frameWordGuide()).toMatch(/"homepages".*is frame "window"/)
    expect(wantsGraphics(['family', 'crests'])).toBe(true)
    expect(wantsGraphics(['sneaker', 'photos'])).toBe(false)
  })
})
