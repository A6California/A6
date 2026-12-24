import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  render: vi.fn(),
  upload: vi.fn(),
}))
vi.mock('./pdfToImages.js', () => ({
  MAX_PAGES: 30,
  MAX_FILE_SIZE_BYTES: 50 * 1024 * 1024,
  pdfFileToImageBlobs: mocks.render,
}))
vi.mock('./imageCompression.js', () => ({ blobToDataUrl: async () => 'data:image/jpeg;base64,ZmFrZQ==' }))
vi.mock('../canvas-engine/utils/imageUpload.js', () => ({ uploadAndSwapImageSrc: mocks.upload }))

import { runPdfImportToNativeCanvas } from './pdfImportNative.js'

describe('native PDF import', () => {
  beforeEach(() => {
    mocks.render.mockReset()
    mocks.upload.mockReset()
    mocks.upload.mockResolvedValue(undefined)
  })

  it('places rendered pages in a vertical stack and uploads each to the vault', async () => {
    mocks.render.mockResolvedValue({
      numPages: 2,
      pages: [
        { blob: {}, w: 300, h: 400 },
        { blob: {}, w: 200, h: 280 },
      ],
    })
    const addShape = vi.fn((shape) => `image-${shape.props.alt.slice(-1)}`)
    const state = { addShape, getViewport: () => ({ x: 0, y: 0, w: 1000, h: 800 }) }
    const toast = vi.fn()
    const result = await runPdfImportToNativeCanvas({ name: 'notes.pdf', size: 500 }, {
      canvasId: 'home', startPoint: { x: 500, y: 100 }, getState: () => state, showToast: toast,
    })
    expect(result).toEqual({ added: 2, totalPages: 2 })
    expect(addShape.mock.calls.map(([shape]) => [shape.x, shape.y, shape.w, shape.h]))
      .toEqual([[350, 100, 300, 400], [400, 520, 200, 280]])
    expect(mocks.upload).toHaveBeenCalledTimes(2)
    expect(mocks.upload.mock.calls[0][4]).toBe('home')
    expect(toast.mock.calls.at(-1)[0].title).toBe('PDF added')
  })

  it('rejects oversized files before rendering', async () => {
    const toast = vi.fn()
    const result = await runPdfImportToNativeCanvas({ size: 51 * 1024 * 1024 }, { showToast: toast })
    expect(result.error).toMatch(/too large/)
    expect(mocks.render).not.toHaveBeenCalled()
    expect(toast.mock.calls[0][0].variant).toBe('error')
  })

  it('explains password protection without changing the board', async () => {
    mocks.render.mockRejectedValue(new Error('password required'))
    const addShape = vi.fn()
    const toast = vi.fn()
    const result = await runPdfImportToNativeCanvas({ size: 100 }, {
      getState: () => ({ addShape }), showToast: toast,
    })
    expect(result.added).toBe(0)
    expect(addShape).not.toHaveBeenCalled()
    expect(toast.mock.calls.at(-1)[0].message).toMatch(/password-protected/)
  })
})
