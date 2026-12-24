import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  setImagePaintedSrc,
  getImagePaintedSrc,
  revokeObjectUrlWhenUnused,
} from './imagePaintRegistry.js'

describe('imagePaintRegistry', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    setImagePaintedSrc('img-1', null)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('tracks painted src per shape', () => {
    expect(getImagePaintedSrc('img-1')).toBe(null)
    setImagePaintedSrc('img-1', 'blob:http://localhost/a')
    expect(getImagePaintedSrc('img-1')).toBe('blob:http://localhost/a')
    setImagePaintedSrc('img-1', null)
    expect(getImagePaintedSrc('img-1')).toBe(null)
  })

  it('does not revoke while ImageShape still paints the blob preview', async () => {
    const revoke = vi.fn()
    vi.stubGlobal('URL', { revokeObjectURL: revoke })

    const blobUrl = 'blob:http://localhost/preview'
    setImagePaintedSrc('img-1', blobUrl)
    const shape = { type: 'image', props: { src: 'data:image/png;base64,abc' } }

    revokeObjectUrlWhenUnused(blobUrl, {
      getState: () => ({ shapes: { 'img-1': shape } }),
      shapeId: 'img-1',
      holdMs: 8_000,
    })

    // Props already moved on, but paint still holds blob — must not revoke.
    await vi.advanceTimersByTimeAsync(20_000)
    expect(revoke).not.toHaveBeenCalled()

    // Paint finally moves to data URL.
    setImagePaintedSrc('img-1', 'data:image/png;base64,abc')
    await vi.advanceTimersByTimeAsync(8_500)
    expect(revoke).toHaveBeenCalledWith(blobUrl)
  })

  it('waits holdMs after props leave the blob before revoking', async () => {
    const revoke = vi.fn()
    vi.stubGlobal('URL', { revokeObjectURL: revoke })

    const blobUrl = 'blob:http://localhost/preview'
    setImagePaintedSrc('img-1', 'data:image/png;base64,abc')
    const shape = { type: 'image', props: { src: 'data:image/png;base64,abc' } }

    revokeObjectUrlWhenUnused(blobUrl, {
      getState: () => ({ shapes: { 'img-1': shape } }),
      shapeId: 'img-1',
      holdMs: 8_000,
    })

    await vi.advanceTimersByTimeAsync(7_500)
    expect(revoke).not.toHaveBeenCalled()
    // First poll is at 1s; holdMs is measured from that observation.
    await vi.advanceTimersByTimeAsync(2_500)
    expect(revoke).toHaveBeenCalledWith(blobUrl)
  })
})
