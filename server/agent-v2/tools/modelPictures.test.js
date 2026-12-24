import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import { modelPictures, MODEL_PICTURE_CAP, MODEL_PICTURE_CHARS } from './modelPictures.js'
import { retinaScreenshotPng } from '../../../test/fixtures/screenshot-fixture.js'

describe('modelPictures', () => {
  it('sends at most two resized JPEG or PNG files and skips webp', () => {
    const big = retinaScreenshotPng()
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(80, 2)])
    const tiny = PNG.sync.write(new PNG({ width: 2, height: 2 }))
    const pictures = modelPictures([
      { url: 'https://cdn.example/a.png', bytes: big },
      { url: 'https://cdn.example/b.webp', bytes: webp },
      { url: 'https://cdn.example/c.png', bytes: tiny },
      { url: 'https://cdn.example/d.png', bytes: tiny },
    ], { limit: 4 })
    expect(pictures.length).toBeLessThanOrEqual(MODEL_PICTURE_CAP)
    expect(pictures.length).toBe(2)
    expect(pictures[0].dataUrl.startsWith('data:image/jpeg;base64,')).toBe(true)
    expect(pictures[0].dataUrl.length).toBeLessThanOrEqual(MODEL_PICTURE_CHARS)
    expect(pictures.every((shot) => /^data:image\/(png|jpeg);base64,/.test(shot.dataUrl))).toBe(true)
    expect(pictures.map((shot) => shot.key)).not.toContain('https://cdn.example/b.webp')
  })
})
