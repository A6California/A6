// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const heic2anyMock = vi.fn()
vi.mock('heic2any', () => ({ default: heic2anyMock }))

import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import {
  canUseImageWorldAnchor,
  computeImageBitmapCenterPage,
  framingPropsForEnter,
  imagePointAtViewportCenter,
  isEffectivelyUnrotated,
  scaleImageFillForResize,
} from '../src/canvas-engine/utils/imageFill.js'
import { ImageShape, srcFingerprint as imageSrcFingerprint } from '../src/canvas-engine/shapes/ImageShape.jsx'
import {
  getImagePaintedSrc,
  revokeObjectUrlWhenUnused,
  setImagePaintedSrc,
} from '../src/canvas-engine/utils/imagePaintRegistry.js'
import {
  compressAndConvertImage,
  compressImageBlob,
} from '../src/utils/imageCompression.js'
import * as summaryQueue from '../src/canvas-engine/services/imageVisualSummaryQueue.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function makeDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks(turns = 12) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
}

function makeFakeImageFactory(opts = {}) {
  const instances = []
  class FakeImage {
    constructor() {
      this.complete = false
      this.naturalWidth = 0
      this.naturalHeight = 0
      this.width = 0
      this.height = 0
      this.onload = null
      this.onerror = null
      this._src = ''
      instances.push(this)
    }
    set src(val) {
      this._src = val
      if (opts.onSrc) opts.onSrc(this, val)
    }
    get src() {
      return this._src
    }
    triggerLoad(w = 400, h = 300) {
      this.complete = true
      this.naturalWidth = w
      this.naturalHeight = h
      this.width = w
      this.height = h
      this.onload?.()
    }
    triggerError() {
      this.complete = true
      this.naturalWidth = 0
      this.naturalHeight = 0
      this.onerror?.()
    }
  }
  return { FakeImage, instances }
}

function mountImageShape(id, shapeProps = {}, extra = {}) {
  const store = useCanvasStore.getState()
  store.addShape({
    id,
    type: 'image',
    x: 10,
    y: 20,
    w: 240,
    h: 180,
    rotation: 0,
    props: { src: '', alt: 'test-image', ...shapeProps },
    ...extra,
  })
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)

  function Harness() {
    const shape = useCanvasStore((s) => s.shapes[id])
    return shape ? React.createElement(ImageShape, { shape }) : null
  }

  act(() => {
    root.render(React.createElement(Harness))
  })

  return { host, root, id }
}

function unmountHost(mounted) {
  if (!mounted) return
  act(() => {
    mounted.root.unmount()
  })
  mounted.host.remove()
}

describe('UX-107: scaleImageFillForResize respects fit=contain', () => {
  it('scales contain pan by contain ratio so the viewport center subject stays put', () => {
    const shape = {
      x: 0,
      y: 0,
      w: 400,
      h: 400,
      rotation: 0,
      props: {
        naturalW: 1000,
        naturalH: 1400,
        fit: 'contain',
        imageFillScale: 2,
        imagePanX: 40,
        imagePanY: 20,
      },
    }
    const before = imagePointAtViewportCenter(shape)

    // 400x400 -> 300x400: contain scale stays 2/7 (ratio 1.0), whereas cover drops 0.4 -> 0.3 (ratio 0.75).
    const resizeA = scaleImageFillForResize(shape, 300, 400)
    const afterA = imagePointAtViewportCenter({
      ...shape,
      w: 300,
      h: 400,
      props: { ...shape.props, ...resizeA },
    })
    expect(afterA.nx).toBeCloseTo(before.nx, 5)
    expect(afterA.ny).toBeCloseTo(before.ny, 5)

    // 400x400 -> 600x800: contain scale doubles 2/7 -> 4/7 (ratio 2.0), whereas cover scales 0.4 -> 0.6 (ratio 1.5).
    const resizeB = scaleImageFillForResize(shape, 600, 800)
    const afterB = imagePointAtViewportCenter({
      ...shape,
      w: 600,
      h: 800,
      props: { ...shape.props, ...resizeB },
    })
    expect(afterB.nx).toBeCloseTo(before.nx, 5)
    expect(afterB.ny).toBeCloseTo(before.ny, 5)
  })

  it('clamps contain pan using contain bounds rather than cover bounds', () => {
    const shape = {
      x: 0,
      y: 0,
      w: 600,
      h: 400,
      rotation: 0,
      props: {
        naturalW: 1000,
        naturalH: 1400,
        fit: 'contain',
        imageFillScale: 1,
        imagePanX: 0,
        imagePanY: 50,
      },
    }
    const next = scaleImageFillForResize(shape, 600, 400)
    expect(next.imagePanX).toBe(0)
    expect(next.imagePanY).toBe(0)
  })

  it('keeps cover scaling with Math.max when fit is cover or omitted', () => {
    for (const fit of ['cover', undefined]) {
      const shape = {
        x: 0,
        y: 0,
        w: 600,
        h: 400,
        rotation: 0,
        props: {
          naturalW: 1000,
          naturalH: 1400,
          ...(fit ? { fit } : {}),
          imageFillScale: 2,
          imagePanX: 40,
          imagePanY: 20,
        },
      }
      const before = imagePointAtViewportCenter(shape)
      const next = scaleImageFillForResize(shape, 300, 400)
      const after = imagePointAtViewportCenter({
        ...shape,
        w: 300,
        h: 400,
        props: { ...shape.props, ...next },
      })
      expect(after.nx).toBeCloseTo(before.nx, 5)
      expect(after.ny).toBeCloseTo(before.ny, 5)
    }
  })
})

describe('UX-108: shared isEffectivelyUnrotated helper', () => {
  const unrotated = [0, 0.005, -0.005, 359.995, 360, -360, -360.005, 719.995]
  const rotated = [0.05, -0.05, 15, -15, 90, 180, 359.95]

  it('treats angles within 0.01° of 0° mod 360° consistently across all helpers', () => {
    for (const rot of unrotated) {
      expect(isEffectivelyUnrotated(rot)).toBe(true)
      const anchored = {
        x: 10,
        y: 20,
        w: 200,
        h: 200,
        rotation: rot,
        props: {
          naturalW: 400,
          naturalH: 400,
          imageFillScale: 1,
          imagePanX: 0,
          imagePanY: 0,
          imageWorldCX: 999,
          imageWorldCY: 888,
          imageWorldW: 400,
          imageWorldH: 400,
        },
      }
      expect(canUseImageWorldAnchor(anchored)).toBe(true)
      expect(computeImageBitmapCenterPage(anchored)).toEqual({ cx: 999, cy: 888 })

      const unanchored = {
        x: 10,
        y: 20,
        w: 200,
        h: 200,
        rotation: rot,
        props: { naturalW: 400, naturalH: 400, imageFillScale: 1.5, imagePanX: 10, imagePanY: 5 },
      }
      const entered = framingPropsForEnter(unanchored)
      expect(entered.imageWorldW).toBeGreaterThan(1)
      expect(entered.imageWorldH).toBeGreaterThan(1)
      expect(Number.isFinite(entered.imageWorldCX)).toBe(true)
      expect(Number.isFinite(entered.imageWorldCY)).toBe(true)
    }
  })

  it('rejects visibly rotated angles consistently across all helpers', () => {
    for (const rot of rotated) {
      expect(isEffectivelyUnrotated(rot)).toBe(false)
      const anchored = {
        x: 10,
        y: 20,
        w: 200,
        h: 200,
        rotation: rot,
        props: {
          naturalW: 400,
          naturalH: 400,
          imageFillScale: 1,
          imagePanX: 0,
          imagePanY: 0,
          imageWorldCX: 999,
          imageWorldCY: 888,
          imageWorldW: 400,
          imageWorldH: 400,
        },
      }
      expect(canUseImageWorldAnchor(anchored)).toBe(false)
      expect(computeImageBitmapCenterPage(anchored)).not.toEqual({ cx: 999, cy: 888 })

      const unanchored = {
        x: 10,
        y: 20,
        w: 200,
        h: 200,
        rotation: rot,
        props: { naturalW: 400, naturalH: 400, imageFillScale: 1.5, imagePanX: 10, imagePanY: 5 },
      }
      expect(framingPropsForEnter(unanchored).imageWorldW).toBeUndefined()
    }
  })
})

describe('UX-109: ImageShape paint, layer guards, error state, and keys', () => {
  let mounted = null
  let fakeImgs = null

  beforeEach(() => {
    useCanvasStore.getState().reset()
    fakeImgs = makeFakeImageFactory()
    vi.stubGlobal('Image', fakeImgs.FakeImage)
  })

  afterEach(() => {
    unmountHost(mounted)
    mounted = null
    useCanvasStore.getState().reset()
    vi.unstubAllGlobals()
  })

  it('clears paintSrc, pendingSrc, errorSrc, and registry when src becomes empty', () => {
    const srcA = 'https://example.test/ux109-clear-a.png'
    mounted = mountImageShape('img-clear', { src: srcA })
    const loader = fakeImgs.instances.find((i) => i.src === srcA)
    expect(loader).toBeTruthy()
    act(() => loader.triggerLoad(320, 240))

    let rootEl = mounted.host.querySelector('.nce-image')
    expect(rootEl.getAttribute('data-nce-image-ready')).toBe('1')
    expect(getImagePaintedSrc('img-clear')).toBe(srcA)
    expect(mounted.host.querySelectorAll('img').length).toBeGreaterThan(0)

    act(() => {
      const cur = useCanvasStore.getState().shapes['img-clear']
      useCanvasStore.getState().updateShape('img-clear', { props: { ...cur.props, src: '' } })
    })

    rootEl = mounted.host.querySelector('.nce-image')
    expect(rootEl.getAttribute('data-nce-image-src')).toBe('0')
    expect(rootEl.getAttribute('data-nce-image-ready')).toBe('0')
    expect(rootEl.getAttribute('data-nce-image-paint')).toBe('none')
    expect(rootEl.getAttribute('data-nce-image-error')).toBe('0')
    expect(mounted.host.querySelectorAll('img').length).toBe(0)
    expect(getImagePaintedSrc('img-clear')).toBe(null)
  })

  it('ignores stale onLayerLoad and ghost layer loads, while persisting a6-asset natural dims', () => {
    const srcA = 'https://example.test/ux109-stale-a.png'
    const srcB = 'https://example.test/ux109-stale-b.png'
    mounted = mountImageShape('img-stale', { src: srcA, naturalW: 100, naturalH: 100 })
    const imgElA = mounted.host.querySelector('img')
    expect(imgElA).toBeTruthy()

    const loaderA = fakeImgs.instances.find((i) => i.src === srcA)
    act(() => loaderA.triggerLoad(100, 100))

    act(() => {
      const cur = useCanvasStore.getState().shapes['img-stale']
      useCanvasStore.getState().updateShape('img-stale', { props: { ...cur.props, src: srcB } })
    })

    // Fire a stale load event on the old painted layer for srcA with bogus dimensions.
    const oldPaintImg = [...mounted.host.querySelectorAll('img')].find((el) => el.getAttribute('src') === srcA)
    expect(oldPaintImg).toBeTruthy()
    Object.defineProperty(oldPaintImg, 'naturalWidth', { value: 999, configurable: true })
    Object.defineProperty(oldPaintImg, 'naturalHeight', { value: 888, configurable: true })
    act(() => {
      oldPaintImg.dispatchEvent(new Event('load'))
    })
    expect(useCanvasStore.getState().shapes['img-stale'].props.naturalW).toBe(100)
    expect(useCanvasStore.getState().shapes['img-stale'].props.naturalH).toBe(100)

    // Complete srcB, enter crop mode, and verify ghost layer never writes natural dims.
    const loaderB = fakeImgs.instances.find((i) => i.src === srcB)
    act(() => loaderB.triggerLoad(100, 100))
    act(() => {
      useCanvasStore.getState().setImageFramingShapeId('img-stale')
    })
    const ghostImg = mounted.host.querySelector('[data-testid="image-crop-ghost"] img')
    expect(ghostImg).toBeTruthy()
    Object.defineProperty(ghostImg, 'naturalWidth', { value: 777, configurable: true })
    Object.defineProperty(ghostImg, 'naturalHeight', { value: 666, configurable: true })
    act(() => {
      ghostImg.dispatchEvent(new Event('load'))
    })
    expect(useCanvasStore.getState().shapes['img-stale'].props.naturalW).toBe(100)
    expect(useCanvasStore.getState().shapes['img-stale'].props.naturalH).toBe(100)

    // Verify a6-asset:// resolves to /a6-asset/ and still persists natural dims from primary layer.
    unmountHost(mounted)
    const assetHref = 'a6-asset://ux109hash1'
    mounted = mountImageShape('img-asset', { src: assetHref })
    const primaryAssetImg = mounted.host.querySelector('img')
    expect(primaryAssetImg.getAttribute('src')).toBe('/a6-asset/ux109hash1')
    Object.defineProperty(primaryAssetImg, 'naturalWidth', { value: 640, configurable: true })
    Object.defineProperty(primaryAssetImg, 'naturalHeight', { value: 480, configurable: true })
    act(() => {
      primaryAssetImg.dispatchEvent(new Event('load'))
    })
    expect(useCanvasStore.getState().shapes['img-asset'].props.naturalW).toBe(640)
    expect(useCanvasStore.getState().shapes['img-asset'].props.naturalH).toBe(480)
  })

  it('shows a distinct error state on both initial load failure and upgrade failure, then recovers', () => {
    const brokenInit = 'https://broken.invalid/ux109-init.png'
    mounted = mountImageShape('img-err', { src: brokenInit })
    const loaderInit = fakeImgs.instances.find((i) => i.src === brokenInit)
    act(() => loaderInit.triggerError())

    let rootEl = mounted.host.querySelector('.nce-image')
    expect(rootEl.getAttribute('data-nce-image-error')).toBe('1')
    expect(rootEl.getAttribute('data-nce-image-ready')).toBe('0')
    expect(rootEl.getAttribute('data-nce-image-paint')).toBe('none')
    expect(rootEl.classList.contains('nce-image--error')).toBe(true)
    expect(rootEl.classList.contains('nce-image--loading')).toBe(false)
    expect(mounted.host.querySelector('.nce-image__error')?.textContent).toContain('Image failed to load')
    expect(mounted.host.querySelector('.nce-image__placeholder')).toBe(null)
    expect(mounted.host.querySelectorAll('img').length).toBe(0)

    // Load valid srcA.
    const srcA = 'https://example.test/ux109-good-a.png'
    act(() => {
      const cur = useCanvasStore.getState().shapes['img-err']
      useCanvasStore.getState().updateShape('img-err', { props: { ...cur.props, src: srcA } })
    })
    const loaderA = fakeImgs.instances.find((i) => i.src === srcA)
    act(() => loaderA.triggerLoad(200, 150))
    expect(mounted.host.querySelector('.nce-image').getAttribute('data-nce-image-ready')).toBe('1')
    expect(mounted.host.querySelector('.nce-image').getAttribute('data-nce-image-error')).toBe('0')

    // Upgrade fails — must drop stale paint and expose distinct error state.
    const brokenUpgrade = 'https://broken.invalid/ux109-upgrade.png'
    act(() => {
      const cur = useCanvasStore.getState().shapes['img-err']
      useCanvasStore.getState().updateShape('img-err', { props: { ...cur.props, src: brokenUpgrade } })
    })
    const loaderUpgrade = fakeImgs.instances.find((i) => i.src === brokenUpgrade)
    act(() => loaderUpgrade.triggerError())

    rootEl = mounted.host.querySelector('.nce-image')
    expect(rootEl.getAttribute('data-nce-image-error')).toBe('1')
    expect(rootEl.getAttribute('data-nce-image-ready')).toBe('0')
    expect(rootEl.getAttribute('data-nce-image-paint')).toBe('none')
    expect(mounted.host.querySelector('.nce-image__error')?.textContent).toContain('Image failed to load')
    expect(mounted.host.querySelectorAll('img').length).toBe(0)
    expect(getImagePaintedSrc('img-err')).toBe(null)

    // Recovery to valid srcB.
    const srcB = 'https://example.test/ux109-good-b.png'
    act(() => {
      const cur = useCanvasStore.getState().shapes['img-err']
      useCanvasStore.getState().updateShape('img-err', { props: { ...cur.props, src: srcB } })
    })
    const loaderB = fakeImgs.instances.find((i) => i.src === srcB)
    act(() => loaderB.triggerLoad(200, 150))

    rootEl = mounted.host.querySelector('.nce-image')
    expect(rootEl.getAttribute('data-nce-image-error')).toBe('0')
    expect(rootEl.getAttribute('data-nce-image-ready')).toBe('1')
  })

  it('uses a collision-resistant srcFingerprint for stacked image layers', () => {
    const prefix = 'https://cdn.example.test/assets/' + 'a'.repeat(100) + '/'
    const urlA = prefix + 'variant-alpha-' + 'x'.repeat(56)
    const urlB = prefix + 'variant-bravo-' + 'y'.repeat(56)
    expect(urlA.slice(0, 96)).toBe(urlB.slice(0, 96))
    expect(imageSrcFingerprint(urlA)).not.toBe(imageSrcFingerprint(urlB))

    mounted = mountImageShape('img-keys', { src: urlA })
    const loaderA = fakeImgs.instances.find((i) => i.src === urlA)
    act(() => loaderA.triggerLoad(200, 150))

    act(() => {
      const cur = useCanvasStore.getState().shapes['img-keys']
      useCanvasStore.getState().updateShape('img-keys', { props: { ...cur.props, src: urlB } })
    })

    const imgs = [...mounted.host.querySelectorAll('img')]
    expect(imgs.map((el) => el.getAttribute('src'))).toEqual([urlA, urlB])
  })
})

describe('UX-110: revokeObjectUrlWhenUnused scans all shapes and painted entries', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    setImagePaintedSrc('img-1', null)
    setImagePaintedSrc('img-2', null)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('never revokes while another shape props.src still points to the blob, even past maxMs', async () => {
    const revoke = vi.fn()
    vi.stubGlobal('URL', { revokeObjectURL: revoke })
    const blobUrl = 'blob:http://localhost/shared-prop'
    const shapes = {
      'img-1': { type: 'image', props: { src: 'data:image/png;base64,moved' } },
      'img-2': { type: 'image', props: { src: blobUrl } },
    }

    revokeObjectUrlWhenUnused(blobUrl, {
      getState: () => ({ shapes }),
      shapeId: 'img-1',
      holdMs: 8_000,
      maxMs: 120_000,
    })

    await vi.advanceTimersByTimeAsync(20_000)
    expect(revoke).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(110_000)
    expect(revoke).not.toHaveBeenCalled()
  })

  it('waits until another shape stops painting the blob before revoking', async () => {
    const revoke = vi.fn()
    vi.stubGlobal('URL', { revokeObjectURL: revoke })
    const blobUrl = 'blob:http://localhost/shared-paint'
    setImagePaintedSrc('img-2', blobUrl)
    const shapes = {
      'img-1': { type: 'image', props: { src: 'data:image/png;base64,moved' } },
      'img-2': { type: 'image', props: { src: 'data:image/png;base64,moved' } },
    }

    revokeObjectUrlWhenUnused(blobUrl, {
      getState: () => ({ shapes }),
      shapeId: 'img-1',
      holdMs: 8_000,
      maxMs: 120_000,
    })

    await vi.advanceTimersByTimeAsync(20_000)
    expect(revoke).not.toHaveBeenCalled()

    setImagePaintedSrc('img-2', null)
    await vi.advanceTimersByTimeAsync(8_500)
    expect(revoke).toHaveBeenCalledWith(blobUrl)
  })

  it('never revokes past maxMs while the original shape still points to the blob', async () => {
    const revoke = vi.fn()
    vi.stubGlobal('URL', { revokeObjectURL: revoke })
    const blobUrl = 'blob:http://localhost/still-live'
    const shapes = {
      'img-1': { type: 'image', props: { src: blobUrl } },
    }

    revokeObjectUrlWhenUnused(blobUrl, {
      getState: () => ({ shapes }),
      shapeId: 'img-1',
      holdMs: 8_000,
      maxMs: 120_000,
    })

    await vi.advanceTimersByTimeAsync(150_000)
    expect(revoke).not.toHaveBeenCalled()
  })

  it('revokes an orphaned painted entry at maxMs when no live shape points to the blob', async () => {
    const revoke = vi.fn()
    vi.stubGlobal('URL', { revokeObjectURL: revoke })
    const blobUrl = 'blob:http://localhost/orphan-paint'
    setImagePaintedSrc('img-2', blobUrl)
    const shapes = {
      'img-1': { type: 'image', props: { src: 'data:image/png;base64,moved' } },
    }

    revokeObjectUrlWhenUnused(blobUrl, {
      getState: () => ({ shapes }),
      shapeId: 'img-1',
      holdMs: 8_000,
      maxMs: 120_000,
    })

    await vi.advanceTimersByTimeAsync(119_000)
    expect(revoke).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(revoke).toHaveBeenCalledWith(blobUrl)
  })
})

describe('UX-111: imageCompression format, decode guards, and HEIF reuse', () => {
  const originalCreateElement = document.createElement.bind(document)

  beforeEach(() => {
    heic2anyMock.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function stubCanvasAndImage({ width = 200, height = 200, drawImpl = null } = {}) {
    const toBlobCalls = []
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:mock-compress'),
      revokeObjectURL,
    })
    const { FakeImage } = makeFakeImageFactory({
      onSrc(img) {
        queueMicrotask(() => img.triggerLoad(width, height))
      },
    })
    vi.stubGlobal('Image', FakeImage)

    vi.spyOn(document, 'createElement').mockImplementation((tag) => {
      if (tag !== 'canvas') return originalCreateElement(tag)
      return {
        width: 0,
        height: 0,
        getContext: () => ({
          drawImage: drawImpl || vi.fn(),
        }),
        toBlob: (cb, type, quality) => {
          toBlobCalls.push({ type, quality })
          cb(new Blob(['compressed'], { type }))
        },
      }
    })
    return { toBlobCalls, revokeObjectURL }
  }

  it('derives preserveTransparency from outputType so lossy overrides pass quality', async () => {
    const { toBlobCalls } = stubCanvasAndImage()
    const png = new Blob(['png-bytes'], { type: 'image/png' })

    await compressImageBlob(png, { mimeType: 'image/jpeg', quality: 0.72 })
    expect(toBlobCalls[0]).toEqual({ type: 'image/jpeg', quality: 0.72 })

    await compressImageBlob(png, { mimeType: 'image/webp', quality: 0.8 })
    expect(toBlobCalls[1]).toEqual({ type: 'image/webp', quality: 0.8 })

    await compressImageBlob(png)
    expect(toBlobCalls[2]).toEqual({ type: 'image/png', quality: undefined })
  })

  it('rejects immediately and cleans up on zero-dimension decode or drawImage throw', async () => {
    vi.useFakeTimers()
    const zero = stubCanvasAndImage({ width: 0, height: 0 })
    const pZero = compressImageBlob(new Blob(['bad'], { type: 'image/svg+xml' }))
    await flushMicrotasks()
    expect(await pZero).toBe(null)
    expect(zero.revokeObjectURL).toHaveBeenCalledWith('blob:mock-compress')

    vi.restoreAllMocks()
    const boom = stubCanvasAndImage({
      width: 100,
      height: 100,
      drawImpl: () => { throw new Error('draw boom') },
    })
    const pBoom = compressImageBlob(new Blob(['bad'], { type: 'image/png' }))
    await flushMicrotasks()
    expect(await pBoom).toBe(null)
    expect(boom.revokeObjectURL).toHaveBeenCalledWith('blob:mock-compress')
  })

  it('reuses the already-normalized file in catch without running heic2any twice', async () => {
    const converted = new Blob(['jpeg-bytes'], { type: 'image/jpeg' })
    heic2anyMock.mockResolvedValueOnce(converted)

    let reads = 0
    class FlakyFileReader {
      readAsDataURL() {
        reads += 1
        queueMicrotask(() => {
          if (reads === 1) {
            this.onerror?.(new Error('first read failed'))
            return
          }
          this.result = 'data:image/jpeg;base64,abc'
          this.onloadend?.()
        })
      }
    }
    vi.stubGlobal('FileReader', FlakyFileReader)

    const heicFile = new File(['heic-bytes'], 'photo.heic', { type: 'image/heic' })
    const result = await compressAndConvertImage(heicFile)
    expect(result).toBe('data:image/jpeg;base64,abc')
    expect(heic2anyMock).toHaveBeenCalledTimes(1)

    heic2anyMock.mockReset()
    heic2anyMock.mockRejectedValueOnce(new Error('heic decode failed'))
    const failed = await compressAndConvertImage(heicFile)
    expect(failed).toBe(null)
    expect(heic2anyMock).toHaveBeenCalledTimes(1)
  })
})

describe('UX-112: imageVisualSummaryQueue 413 guard, pendingTimers, and single-flight pass 2', () => {
  const originalCreateElement = document.createElement.bind(document)

  beforeEach(() => {
    vi.useFakeTimers()
    useCanvasStore.getState().reset()
    summaryQueue.clearPendingImageVisualSummaries?.()
  })

  afterEach(() => {
    summaryQueue.clearPendingImageVisualSummaries?.()
    useCanvasStore.getState().reset()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function installQueueEnv(onDescribe) {
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:mock-summary'),
      revokeObjectURL: vi.fn(),
    })
    const { FakeImage } = makeFakeImageFactory({
      onSrc(img) {
        queueMicrotask(() => img.triggerLoad(300, 200))
      },
    })
    vi.stubGlobal('Image', FakeImage)
    vi.spyOn(document, 'createElement').mockImplementation((tag) => {
      if (tag !== 'canvas') return originalCreateElement(tag)
      return {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: vi.fn() }),
        toBlob: (cb, type) => cb(new Blob(['tiny'], { type: type || 'image/webp' })),
      }
    })
    class SyncFileReader {
      readAsDataURL(blob) {
        queueMicrotask(() => {
          this.result = `data:${blob.type || 'image/webp'};base64,AA==`
          this.onloadend?.()
        })
      }
    }
    vi.stubGlobal('FileReader', SyncFileReader)
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      if (url === '/api/canvas/describe-image') {
        const body = JSON.parse(init.body)
        return onDescribe(body)
      }
      return {
        ok: true,
        status: 200,
        blob: async () => new Blob(['img'], { type: 'image/png' }),
      }
    }))
  }

  it('guards HTTP 413 markSummaryFailure with stillValid for both pass 1 and pass 2', async () => {
    const srcA = 'data:image/png;base64,srcA'
    const srcB = 'data:image/png;base64,srcB_changed'
    const p1Deferred = makeDeferred()
    let describeCount = 0

    installQueueEnv(async (body) => {
      describeCount += 1
      if (body.mode === 'caption' && describeCount === 1) return p1Deferred.promise
      return { ok: false, status: 413, json: async () => ({ error: 'too large' }) }
    })

    useCanvasStore.getState().addShape({
      id: 'sum-1',
      type: 'image',
      x: 0,
      y: 0,
      w: 200,
      h: 200,
      props: { src: srcA },
      meta: {},
    })

    summaryQueue.scheduleImageVisualSummary('sum-1')
    await vi.advanceTimersByTimeAsync(800)
    await flushMicrotasks(20)
    expect(describeCount).toBe(1)

    // Swap src while pass 1 is in flight; stale 413 must not write meta error.
    useCanvasStore.getState().updateShape('sum-1', { props: { src: srcB } })
    p1Deferred.resolve({ ok: false, status: 413, json: async () => ({ error: 'too large' }) })
    await flushMicrotasks(20)
    expect(useCanvasStore.getState().shapes['sum-1'].meta.visualSummary).toBeUndefined()

    // Valid 413 on live shape DOES write the summary failure message.
    summaryQueue.scheduleImageVisualSummary('sum-1')
    await vi.advanceTimersByTimeAsync(800)
    await flushMicrotasks(20)
    expect(useCanvasStore.getState().shapes['sum-1'].meta.visualSummary).toBe(
      'Image is too large for summary at current zoom.',
    )

    // Pass-2 stale 413 must not write visualSummaryDetailed.
    useCanvasStore.getState().addShape({
      id: 'sum-2',
      type: 'image',
      x: 0,
      y: 0,
      w: 200,
      h: 200,
      props: { src: srcA },
      meta: {},
    })
    const p2Deferred = makeDeferred()
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === '/api/canvas/describe-image') {
        const body = JSON.parse(init.body)
        if (body.mode === 'caption') {
          return { ok: true, status: 200, json: async () => ({ summary: 'Clean diagram' }) }
        }
        return p2Deferred.promise
      }
      return { ok: true, status: 200, blob: async () => new Blob(['img'], { type: 'image/png' }) }
    })

    summaryQueue.scheduleImageVisualSummary('sum-2')
    await vi.advanceTimersByTimeAsync(800)
    await flushMicrotasks(20)
    await vi.advanceTimersByTimeAsync(3100)
    await flushMicrotasks(20)

    useCanvasStore.getState().updateShape('sum-2', { props: { src: srcB } })
    p2Deferred.resolve({ ok: false, status: 413, json: async () => ({ error: 'too large' }) })
    await flushMicrotasks(20)
    expect(useCanvasStore.getState().shapes['sum-2'].meta.visualSummaryDetailed).toBeUndefined()
  })

  it('routes pass 2 through the single-flight chain and tracks its timer in pendingTimers', async () => {
    let active = 0
    let maxConcurrent = 0
    const detailedDeferreds = []

    installQueueEnv(async (body) => {
      active += 1
      maxConcurrent = Math.max(maxConcurrent, active)
      if (body.mode === 'caption') {
        active -= 1
        return { ok: true, status: 200, json: async () => ({ summary: 'A sharp poster' }) }
      }
      const d = makeDeferred()
      detailedDeferreds.push(() => {
        active -= 1
        d.resolve({ ok: true, status: 200, json: async () => ({ summary: 'Detailed poster notes' }) })
      })
      return d.promise
    })

    for (const id of ['flight-1', 'flight-2']) {
      useCanvasStore.getState().addShape({
        id,
        type: 'image',
        x: 0,
        y: 0,
        w: 200,
        h: 200,
        props: { src: `data:image/png;base64,${id}` },
        meta: {},
      })
      summaryQueue.scheduleImageVisualSummary(id)
    }

    await vi.advanceTimersByTimeAsync(800)
    await flushMicrotasks(30)
    await vi.advanceTimersByTimeAsync(3100)
    await flushMicrotasks(30)

    // Both pass-2 timers fired at once, yet only one describe-image request may run.
    expect(detailedDeferreds.length).toBe(1)
    expect(maxConcurrent).toBe(1)

    detailedDeferreds[0]()
    await flushMicrotasks(30)
    expect(detailedDeferreds.length).toBe(2)
    expect(maxConcurrent).toBe(1)

    detailedDeferreds[1]()
    await flushMicrotasks(30)
  })

  it('cancels pending pass-2 timers on clearPendingImageVisualSummaries and on reschedule', async () => {
    const modes = []
    installQueueEnv(async (body) => {
      modes.push(body.mode)
      return { ok: true, status: 200, json: async () => ({ summary: 'Clear card' }) }
    })

    useCanvasStore.getState().addShape({
      id: 'cancel-1',
      type: 'image',
      x: 0,
      y: 0,
      w: 200,
      h: 200,
      props: { src: 'data:image/png;base64,cancel1' },
      meta: {},
    })

    summaryQueue.scheduleImageVisualSummary('cancel-1')
    await vi.advanceTimersByTimeAsync(800)
    await flushMicrotasks(20)
    expect(modes).toEqual(['caption'])

    expect(typeof summaryQueue.clearPendingImageVisualSummaries).toBe('function')
    await vi.advanceTimersByTimeAsync(1500)
    summaryQueue.clearPendingImageVisualSummaries()
    await vi.advanceTimersByTimeAsync(5000)
    await flushMicrotasks(20)
    expect(modes).toEqual(['caption'])

    // Reschedule after pass 1 cancels old pass-2 timer before it fires.
    modes.length = 0
    useCanvasStore.getState().addShape({
      id: 'resched-1',
      type: 'image',
      x: 0,
      y: 0,
      w: 200,
      h: 200,
      props: { src: 'data:image/png;base64,old' },
      meta: {},
    })
    summaryQueue.scheduleImageVisualSummary('resched-1')
    await vi.advanceTimersByTimeAsync(800)
    await flushMicrotasks(20)
    expect(modes).toEqual(['caption'])

    useCanvasStore.getState().updateShape('resched-1', {
      props: { src: 'data:image/png;base64,new_longer_src' },
    })
    await vi.advanceTimersByTimeAsync(1500)
    summaryQueue.scheduleImageVisualSummary('resched-1')
    await vi.advanceTimersByTimeAsync(2000)
    await flushMicrotasks(20)
    // Pass 1 for new src ran, old pass-2 timer did NOT fire.
    expect(modes).toEqual(['caption', 'caption'])
  })
})
