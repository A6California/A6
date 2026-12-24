import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import { looksLikeLineArt, modelRasterMime } from './rasterImage.js'

function png(width, height, paint) {
  const image = new PNG({ width, height })
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = paint(x, y)
      const i = (y * width + x) * 4
      image.data[i] = r
      image.data[i + 1] = g
      image.data[i + 2] = b
      image.data[i + 3] = a
    }
  }
  return PNG.sync.write(image)
}

describe('raster images for the model', () => {
  it('keeps a photo and drops a flat icon', () => {
    const photo = png(120, 120, (x, y) => [(x * 3) % 256, (y * 5) % 256, (x + y) % 256, 255])
    const icon = png(120, 120, (x, y) => (x > 50 && x < 70 && y > 20 && y < 100 ? [0, 0, 0, 255] : [255, 255, 255, 255]))
    expect(looksLikeLineArt(photo, 'image/png')).toBe(false)
    expect(looksLikeLineArt(icon, 'image/png')).toBe(true)
    const tile = png(72, 96, () => [196, 90, 42, 255])
    const tiny = png(32, 32, () => [20, 20, 20, 255])
    expect(looksLikeLineArt(tile, 'image/png')).toBe(false)
    expect(looksLikeLineArt(tiny, 'image/png')).toBe(true)
    expect(modelRasterMime(photo)).toBe('image/png')
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(32, 1)])
    expect(modelRasterMime(webp)).toBe('')
  })
})
