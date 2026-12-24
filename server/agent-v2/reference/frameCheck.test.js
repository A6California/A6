import { describe, expect, it } from 'vitest'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { aspectWithin, checkFramePicture, decodePicture, frameKey, keptShortSide, pageWallReason, pictureHash, samePicture } from './frameCheck.js'
import { shrinkOntoWhite } from '../tools/visionImage.js'

/** RGBA with dark bars on light, so it has detail. */
function detailed(width, height) {
  const data = Buffer.alloc(width * height * 4, 230)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if ((x >> 4) % 2 === 0 && (y >> 3) % 3 === 0) data.fill(30, (y * width + x) * 4, (y * width + x) * 4 + 3)
    }
  }
  return { width, height, data }
}

const flat = (width, height) => ({ width, height, data: Buffer.alloc(width * height * 4, 255) })
const check = (over) => checkFramePicture({ frame: 'section', shows: 'section', image: detailed(1440, 900), page: {}, ...over })

describe('frame check', () => {
  it('holds a clear picture in the requested frame', () => {
    expect(check()).toEqual({ held: true, reason: null })
    expect(check({ frame: 'window', shows: 'window' })).toEqual({ held: true, reason: null })
    expect(check({ frame: 'image', shows: 'image', image: detailed(800, 600) })).toEqual({ held: true, reason: null })
    expect(check({ frame: 'full-page', shows: 'full-page', image: detailed(1440, 4000) })).toEqual({ held: true, reason: null })
  })

  it('does not hold another frame, a wall, a blank page or a section that was not found', () => {
    expect(check({ shows: 'window' }).reason).toBe('other-frame')
    expect(check({ page: { facts: { title: 'Cariuma – Password' } } }).reason).toBe('wall')
    expect(check({ page: { facts: { title: 'Shop', visibleText: 'Checking your browser before accessing' } } }).reason).toBe('wall')
    expect(check({ page: { blank: true } }).reason).toBe('blank-page')
    expect(check({ page: { cropFallback: 'section-not-found' } }).reason).toBe('not-found')
    expect(check({ shows: undefined })).toEqual({ held: false, reason: 'no-picture' })
  })

  it('does not hold an unreadable, blank, small or odd-shaped picture', () => {
    expect(check({ image: null }).reason).toBe('unreadable')
    expect(check({ image: flat(1440, 900) }).reason).toBe('blank')
    expect(check({ image: detailed(400, 250) }).reason).toBe('small')
    // A thin band (1440×200) is too short to read once cut to the frame.
    expect(check({ image: detailed(1440, 200) }).reason).toBe('small')
    expect(check({ frame: 'image', shows: 'image', image: detailed(1600, 400) }).reason).toBe('aspect')
    expect(check({ frame: 'window', shows: 'window', image: detailed(1440, 1600) }).reason).toBe('aspect')
  })

  it('reads walls from the title or the top of the page text only', () => {
    expect(pageWallReason(null)).toBeNull()
    expect(pageWallReason({ title: 'Just a moment...' })).toBe('wall')
    expect(pageWallReason({ title: 'Plans', visibleText: 'Pricing for teams. Free, Pro.' })).toBeNull()
    expect(pageWallReason({ title: 'Plans', visibleText: `${'x'.repeat(700)} access denied` })).toBeNull()
  })

  it('does not read a product named for the word as a wall', () => {
    expect(pageWallReason({ title: 'Pricing | 1Password' })).toBeNull()
    expect(pageWallReason({ title: 'hCaptcha pricing', visibleText: 'hCaptcha Enterprise. The privacy-first CAPTCHA for teams.' })).toBeNull()
    expect(pageWallReason({ title: 'Password managers compared' })).toBeNull()
    expect(pageWallReason({ title: 'Cariuma – Password' })).toBe('wall')
    expect(pageWallReason({ title: 'Password protected' })).toBe('wall')
    expect(pageWallReason({ title: 'Shop', visibleText: 'Please complete the captcha to continue' })).toBe('wall')
  })

  it('holds a thin nav or footer band at its own minimum', () => {
    expect(check({ section: 'nav', image: detailed(1440, 80) })).toEqual({ held: true, reason: null })
    expect(check({ section: 'navigation', image: detailed(1440, 64) })).toEqual({ held: true, reason: null })
    expect(check({ section: 'footer', image: detailed(1440, 280) })).toEqual({ held: true, reason: null })
    expect(check({ section: 'footer', image: detailed(1440, 90) }).reason).toBe('small')
    expect(check({ section: 'nav', image: detailed(1440, 30) }).reason).toBe('small')
    // A band is still bounded above: a footer three screens tall is not a band.
    expect(check({ section: 'footer', image: detailed(600, 1500) }).reason).toBe('aspect')
    // Pricing is not a band: a 200px strip is too thin to read.
    expect(check({ section: 'pricing', image: detailed(1440, 200) }).reason).toBe('small')
  })

  it('measures what is kept and how far the shape is from the frame', () => {
    expect(keptShortSide({ width: 1440, height: 3000 }, 0.625)).toBe(900)
    expect(keptShortSide({ width: 1440, height: 350 }, 0.625)).toBe(350)
    expect(aspectWithin({ width: 1440, height: 900 }, 'window')).toBe(true)
    expect(aspectWithin({ width: 1440, height: 400 }, 'section')).toBe(true)
    expect(aspectWithin({ width: 1440, height: 300 }, 'section')).toBe(false)
  })

  it('decodes JPEG and PNG bytes and nothing else', () => {
    const image = detailed(32, 16)
    expect(decodePicture(Buffer.from(jpeg.encode(image, 80).data))).toMatchObject({ width: 32, height: 16 })
    const png = new PNG({ width: 32, height: 16 })
    image.data.copy(png.data)
    expect(decodePicture(PNG.sync.write(png))).toMatchObject({ width: 32, height: 16 })
    expect(decodePicture(Buffer.from('RIFF0000WEBPVP8 '))).toBeNull()
    expect(decodePicture(null)).toBeNull()
  })

  it('checks the default section as the page subject: whole, and readable from 150px', () => {
    expect(frameKey({ frame: 'section', section: 'subject' })).toBe('subject')
    expect(frameKey({ frame: 'section', section: 'pricing' })).toBe('section')
    expect(frameKey({ frame: 'window' })).toBe('window')
    const subject = (image, page = {}) => checkFramePicture({ frame: 'subject', shows: 'section', image, page })
    expect(subject(detailed(240, 240))).toEqual({ held: true, reason: null })
    expect(subject(detailed(150, 150))).toEqual({ held: true, reason: null })
    expect(subject(detailed(140, 400)).reason).toBe('small')
    expect(subject(detailed(240, 240), { cropFallback: 'fold' }).reason).toBe('not-found')
    expect(checkFramePicture({ frame: 'subject', shows: 'window', image: detailed(1440, 900), page: {} }).reason).toBe('other-frame')
  })

  it('holds a small crest in the image frame from 150px, and reads a see-through PNG on white', () => {
    const image = (picture) => checkFramePicture({ frame: 'image', shows: 'image', image: picture, page: {} })
    expect(image(detailed(190, 190))).toEqual({ held: true, reason: null })
    expect(image(detailed(120, 120)).reason).toBe('small')
    // A black crest on a transparent field: the field decodes as white, not black.
    const png = new PNG({ width: 190, height: 190 })
    png.data.fill(0)
    for (let y = 60; y < 130; y += 1) for (let x = 60; x < 130; x += 1) png.data[(y * 190 + x) * 4 + 3] = 255
    const decoded = decodePicture(PNG.sync.write(png))
    expect([...decoded.data.subarray(0, 4)]).toEqual([255, 255, 255, 255])
    expect([...decoded.data.subarray((100 * 190 + 100) * 4, (100 * 190 + 100) * 4 + 4)]).toEqual([0, 0, 0, 255])
    expect(image(decoded)).toEqual({ held: true, reason: null })
  })

  it('knows the same picture at another size or quality, and tells different pictures apart', () => {
    const photo = (seed) => {
      const width = 600
      const height = 600
      const data = Buffer.alloc(width * height * 4, 255)
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const v = Math.round(127 + 120 * Math.sin((x * (seed + 1)) / 70 + y / (40 + seed * 13)))
          data.fill(v, (y * width + x) * 4, (y * width + x) * 4 + 3)
        }
      }
      return { width, height, data }
    }
    const shoe = photo(1)
    const resized = decodePicture(Buffer.from(jpeg.encode(shrinkOntoWhite(shoe, 300), 60).data))
    expect(samePicture(pictureHash(shoe), pictureHash(resized))).toBe(true)
    expect(samePicture(pictureHash(shoe), pictureHash(photo(4)))).toBe(false)
    // The same picture on a wide plain margin is the same picture.
    const padded = { width: 900, height: 900, data: Buffer.alloc(900 * 900 * 4, 255) }
    for (let row = 0; row < 600; row += 1) shoe.data.copy(padded.data, ((row + 150) * 900 + 150) * 4, row * 600 * 4, (row + 1) * 600 * 4)
    expect(samePicture(pictureHash(shoe), pictureHash(padded))).toBe(true)
    // The same mark in negative is the same picture.
    const negative = { ...shoe, data: Buffer.from(shoe.data.map((v, i) => (i % 4 === 3 ? v : 255 - v))) }
    expect(samePicture(pictureHash(shoe), pictureHash(negative))).toBe(true)
    // Plain white pictures say nothing: never called the same.
    expect(samePicture(pictureHash(flat(600, 600)), pictureHash(flat(600, 600)))).toBe(false)
    expect(samePicture(null, pictureHash(shoe))).toBe(false)
  })
})
