import { describe, expect, it } from 'vitest'
import { fitImageForVision, orientRgba, readJpegExifOrientation, VISION_MAX_DATA_URL_CHARS } from './visionImage.js'
import { imageStats, retinaScreenshotPng } from '../../../test/fixtures/screenshot-fixture.js'

describe('fitImageForVision', () => {
  it('passes a small image through unchanged', () => {
    const small = `data:image/png;base64,${Buffer.from('tiny').toString('base64')}`
    expect(fitImageForVision(small)).toBe(small)
  })

  it('resizes a large screenshot into a whole JPEG under the budget instead of cutting it', () => {
    const big = `data:image/png;base64,${retinaScreenshotPng().toString('base64')}`
    expect(big.length).toBeGreaterThan(VISION_MAX_DATA_URL_CHARS)
    const fitted = fitImageForVision(big)
    expect(fitted.startsWith('data:image/jpeg;base64,')).toBe(true)
    expect(fitted.length).toBeLessThanOrEqual(VISION_MAX_DATA_URL_CHARS)
    const stats = imageStats(fitted)
    expect(stats.width).toBe(1536)
    expect(stats.stddev).toBeGreaterThan(15)
  })

  it('refuses a large image it cannot decode rather than sending a broken one', () => {
    const webp = `data:image/webp;base64,${Buffer.alloc(400_000, 7).toString('base64')}`
    expect(() => fitImageForVision(webp)).toThrow(/cannot be resized/)
  })

  it('reads EXIF orientation from JPEG bytes and rotates RGBA upright (e.g. Orientation 8 = 90° CCW)', () => {
    // Minimal JPEG SOI + APP1 Exif header with little-endian Orientation = 8
    const exif = Buffer.from([
      0xff, 0xd8,
      0xff, 0xe1, 0x00, 0x22,
      0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // Exif\0\0
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, // II* + IFD0 offset 8
      0x01, 0x00, // 1 entry
      0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, // tag 0x0112 = 8
      0x00, 0x00, 0x00, 0x00,
    ])
    expect(readJpegExifOrientation(exif)).toBe(8)

    // 2x1 RGBA buffer: pixel (0,0) = red, pixel (1,0) = blue -> rotated 90° CCW becomes 1x2: (0,0)=blue, (0,1)=red
    const src = { width: 2, height: 1, data: Buffer.from([255, 0, 0, 255, 0, 0, 255, 255]) }
    const upright = orientRgba(src, 8)
    expect(upright.width).toBe(1)
    expect(upright.height).toBe(2)
    expect([...upright.data.subarray(0, 4)]).toEqual([0, 0, 255, 255])
    expect([...upright.data.subarray(4, 8)]).toEqual([255, 0, 0, 255])
  })
})
