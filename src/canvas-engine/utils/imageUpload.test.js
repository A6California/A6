import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { prefetchImageUrl, uploadAndSwapImageSrc } from './imageUpload.js'

describe('prefetchImageUrl', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('resolves true when Image loads', async () => {
    vi.stubGlobal('Image', class {
      constructor() {
        this.naturalWidth = 0
        queueMicrotask(() => {
          this.naturalWidth = 10
          this.onload?.()
        })
      }
      set src(_v) { /* trigger via microtask */ }
    })
    await expect(prefetchImageUrl('https://example.com/a.png')).resolves.toBe(true)
  })

  it('resolves false when Image errors', async () => {
    vi.stubGlobal('Image', class {
      constructor() {
        queueMicrotask(() => this.onerror?.())
      }
      set src(_v) { /* trigger via microtask */ }
    })
    await expect(prefetchImageUrl('https://example.com/missing.png')).resolves.toBe(false)
  })

  it('resolves false for empty url', async () => {
    await expect(prefetchImageUrl('')).resolves.toBe(false)
  })
})

describe('uploadAndSwapImageSrc', () => {
  beforeEach(() => {
    vi.stubGlobal('Image', class {
      constructor() {
        this.naturalWidth = 8
        this.complete = true
      }
      set src(_v) {
        queueMicrotask(() => this.onload?.())
      }
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('prefers prefetch before swapping data URL → https', async () => {
    const updateShape = vi.fn()
    const shape = {
      type: 'image',
      props: { src: 'data:image/png;base64,abc', alt: 'x' },
    }
    const getState = () => ({
      shapes: { 'img-1': shape },
      updateShape: (id, patch) => {
        Object.assign(shape, patch)
        updateShape(id, patch)
      },
    })

    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ url: 'https://blob.example/img.png' }),
    })))

    await uploadAndSwapImageSrc(getState, 'img-1', 'data:image/png;base64,abc', 'x.png')

    expect(fetch).toHaveBeenCalled()
    expect(updateShape).toHaveBeenCalledWith(
      'img-1',
      expect.objectContaining({
        props: expect.objectContaining({ src: 'https://blob.example/img.png' }),
      })
    )
  })

  it('swaps when shape still shows blob: preview', async () => {
    const updateShape = vi.fn()
    const shape = {
      type: 'image',
      props: { src: 'blob:http://localhost/preview', alt: 'x' },
    }
    const getState = () => ({
      shapes: { 'img-1': shape },
      updateShape: (id, patch) => {
        Object.assign(shape.props, patch.props)
        updateShape(id, patch)
      },
    })

    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ url: 'https://blob.example/img.png' }),
    })))

    await uploadAndSwapImageSrc(
      getState,
      'img-1',
      'data:image/png;base64,abc',
      'x.png'
    )

    expect(updateShape).toHaveBeenCalled()
    expect(shape.props.src).toBe('https://blob.example/img.png')
  })
})
