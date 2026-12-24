import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Node has Blob but no FileReader; a minimal stand-in is enough for data URLs.
class FakeFileReader {
  readAsDataURL(blob) {
    blob.arrayBuffer().then((buf) => {
      this.result = `data:${blob.type};base64,${Buffer.from(buf).toString('base64')}`
      this.onloadend?.()
    })
  }
}

// Records whether the canvas re-encode path was entered at all.
let imagesDecoded = 0
class FakeImage {
  constructor() { imagesDecoded += 1 }
  set src(_) { queueMicrotask(() => this.onerror?.()) }
}

describe('compressAndConvertImage (local import)', () => {
  beforeEach(() => {
    imagesDecoded = 0
    vi.stubGlobal('FileReader', FakeFileReader)
    vi.stubGlobal('Image', FakeImage)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('keeps a multi-megabyte PNG byte-for-byte instead of downscaling it', async () => {
    const { compressAndConvertImage } = await import('../src/utils/imageCompression.js')
    const bytes = new Uint8Array(6 * 1024 * 1024).fill(7)
    const png = new Blob([bytes], { type: 'image/png' })

    const dataUrl = await compressAndConvertImage(png)

    expect(imagesDecoded).toBe(0)
    expect(dataUrl.startsWith('data:image/png;base64,')).toBe(true)
    expect(Buffer.from(dataUrl.split(',')[1], 'base64').length).toBe(bytes.length)
  })
})
