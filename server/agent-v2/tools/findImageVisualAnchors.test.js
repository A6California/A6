import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { putAsset } from '../../../src/vault/assets.js'
import { handler, resolveGroundingModel } from './findImageVisualAnchors.js'

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions'

function makeCtx() {
  return {
    getStoreState: () => ({
      shapes: { 'image-1': { id: 'image-1', type: 'image', x: 100, y: 200, w: 1000, h: 500, props: {} } },
      imageSources: { 'image-1': 'data:image/png;base64,abc' },
    }),
  }
}

function chatResponse(content) {
  return { ok: true, json: async () => ({ choices: [{ message: { content } }], usage: { total_tokens: 42 } }) }
}

describe('find_image_visual_anchors', () => {
  const originalFetch = globalThis.fetch
  const originalEnv = { ...process.env }

  beforeEach(() => {
    // A6_OPENROUTER_API_KEY wins over OPENROUTER_API_KEY (src/runtime/keys.js),
    // so a key set in the shell must not reach these tests.
    vi.stubEnv('A6_OPENROUTER_API_KEY', undefined)
    vi.stubEnv('OPENROUTER_API_KEY', 'test-or-key')
    delete process.env.A6_GROUNDING_MODEL
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.unstubAllEnvs()
    process.env = { ...originalEnv }
    vi.restoreAllMocks()
  })

  it('maps a bare A6_GROUNDING_MODEL Gemini id to its OpenRouter slug', () => {
    expect(resolveGroundingModel()).toBe('google/gemini-3-flash-preview')
    process.env.A6_GROUNDING_MODEL = 'gemini-4-hydrogen'
    expect(resolveGroundingModel()).toBe('google/gemini-4-hydrogen')
    process.env.A6_GROUNDING_MODEL = 'google/gemini-4-hydrogen'
    expect(resolveGroundingModel()).toBe('google/gemini-4-hydrogen')
  })

  it('asks Gemini for 0-1000 boxes through OpenRouter and converts them to canvas rects', async () => {
    globalThis.fetch = vi.fn(async (url, init) => {
      expect(url).toBe(OPENROUTER_URL)
      expect(init.headers.Authorization).toBe('Bearer test-or-key')
      const body = JSON.parse(init.body)
      expect(body.model).toBe('google/gemini-3-flash-preview')
      expect(body.max_tokens).toBe(2400)
      expect(body.response_format).toEqual({ type: 'json_object' })
      expect(body.messages[0].content[1]).toEqual({ type: 'image_url', image_url: { url: 'data:image/png;base64,abc' } })
      return chatResponse(JSON.stringify({ results: [{ target: 'NYC', box: [100, 500, 200, 600], confidence: 0.9 }] }))
    })

    const ctx = makeCtx()
    const result = await handler({ shapeId: 'image-1', targets: ['NYC'] }, ctx)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    expect(result.model).toBe('google/gemini-3-flash-preview')
    expect(result.imageBounds).toEqual({ x: 100, y: 200, w: 1000, h: 500 })
    expect(result.anchors[0].rect).toEqual({ x: 600, y: 250, w: 100, h: 50 })
    expect(result.anchors[0].boxAnchors).toEqual({
      center: { rx: 0.55, ry: 0.15 },
      left: { rx: 0.494, ry: 0.15 },
      right: { rx: 0.606, ry: 0.15 },
      top: { rx: 0.55, ry: 0.088 },
      bottom: { rx: 0.55, ry: 0.212 },
    })
    expect(ctx.visualAnchors).toHaveLength(1)
  })

  it('enriches anchors with exact sampledColor when clientBridge.sampleColors is available and accounts for cropped images', async () => {
    globalThis.fetch = vi.fn(async () => chatResponse(JSON.stringify({
      results: [{ target: 'Pixel 10a card', box: [400, 400, 600, 600], confidence: 0.98 }],
    })))
    const sampleColors = vi.fn(async () => ({
      shapes: [],
      images: [{
        id: 'image-crop',
        type: 'image',
        regions: [{ label: 'Pixel 10a card', hex: '#c6c9ed', contrastText: '#1a1a1a' }],
      }],
    }))
    const ctx = {
      clientBridge: { sampleColors },
      getStoreState: () => ({
        shapes: {
          'image-crop': {
            id: 'image-crop',
            type: 'image',
            x: 100,
            y: 200,
            w: 500,
            h: 500,
            props: { naturalW: 1000, naturalH: 1000, imageFillScale: 2, imagePanX: 0, imagePanY: 0 },
          },
        },
        imageSources: { 'image-crop': 'data:image/png;base64,abc' },
      }),
    }
    const result = await handler({ shapeId: 'image-crop', targets: ['Pixel 10a card'] }, ctx)
    expect(result.anchors[0].rect).toEqual({ x: 250, y: 350, w: 200, h: 200 })
    expect(result.anchors[0].sampledColor).toBe('#c6c9ed')
    expect(result.anchors[0].contrastText).toBe('#1a1a1a')
  })

  it('accounts for matteFrame bottom padding when computing image rect and boxAnchors', async () => {
    globalThis.fetch = vi.fn(async () => chatResponse(JSON.stringify({ results: [{ target: 'Button', box: [800, 500, 1000, 600], confidence: 0.95 }] })))
    const ctx = {
      getStoreState: () => ({
        shapes: { 'image-m': { id: 'image-m', type: 'image', x: 100, y: 200, w: 1000, h: 550, props: { matteFrame: true } } },
        imageSources: { 'image-m': 'data:image/png;base64,abc' },
      }),
    }
    const result = await handler({ shapeId: 'image-m', targets: ['Button'] }, ctx)
    // Content height is 550 - 50 = 500, so 800..1000 maps to y=200+400=600, h=100 (midY=650 -> ry = 450/550 = 0.818)
    expect(result.anchors[0].rect).toEqual({ x: 600, y: 600, w: 100, h: 100 })
    expect(result.anchors[0].boxAnchors.center).toEqual({ rx: 0.55, ry: 0.818 })
  })

  it('falls back to the imageDescribe prompt when the grounding call fails', async () => {
    const models = []
    globalThis.fetch = vi.fn(async (url, init) => {
      expect(url).toBe(OPENROUTER_URL)
      const body = JSON.parse(init.body)
      models.push(body.model)
      if (models.length === 1) return { ok: false, status: 500, text: async () => 'down' }
      return chatResponse(JSON.stringify({ anchors: [{ target: 'NYC', x: 0.5, y: 0.1, w: 0.1, h: 0.1 }] }))
    })

    const result = await handler({ shapeId: 'image-1', targets: ['NYC'] }, makeCtx())
    expect(models[0]).toBe('google/gemini-3-flash-preview')
    expect(models).toHaveLength(2)
    expect(result.model).toBe('openrouter-fallback')
    expect(result.anchors[0].rect.x).toBe(600)
  })

  it('reports a config error without an OpenRouter key', async () => {
    delete process.env.OPENROUTER_API_KEY
    globalThis.fetch = vi.fn()
    const result = await handler({ shapeId: 'image-1', targets: ['NYC'] }, makeCtx())
    expect(result.error).toMatch(/OPENROUTER_API_KEY/)
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('reads a pasted vault image (a6-asset://) from the vault and sends its pixels', async () => {
    const vaultRoot = await mkdtemp(join(tmpdir(), 'a6-anchors-'))
    try {
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
      const asset = await putAsset(vaultRoot, png, 'image/png')
      let sent = null
      globalThis.fetch = vi.fn(async (_url, init) => {
        sent = JSON.parse(init.body).messages[0].content[1].image_url.url
        return chatResponse(JSON.stringify({ results: [{ target: 'NYC', box: [100, 500, 200, 600], confidence: 0.9 }] }))
      })
      const ctx = {
        vaultRoot,
        getStoreState: () => ({
          shapes: { 'image-1': { id: 'image-1', type: 'image', x: 100, y: 200, w: 1000, h: 500, props: { src: asset.href } } },
          imageSources: {},
        }),
      }
      const result = await handler({ shapeId: 'image-1', targets: ['NYC'] }, ctx)
      expect(result.error).toBeUndefined()
      expect(sent).toBe(`data:image/png;base64,${png.toString('base64')}`)
      expect(result.anchors[0].rect).toEqual({ x: 600, y: 250, w: 100, h: 50 })
    } finally {
      await rm(vaultRoot, { recursive: true, force: true })
    }
  })

  it('still refuses a vault image when the vault is not reachable', async () => {
    globalThis.fetch = vi.fn()
    const ctx = {
      getStoreState: () => ({ shapes: { 'image-1': { id: 'image-1', type: 'image', x: 0, y: 0, w: 10, h: 10, props: { src: 'a6-asset://abc' } } } }),
    }
    const result = await handler({ shapeId: 'image-1', targets: ['NYC'] }, ctx)
    expect(result.error).toBe('Image source is not accessible to server-side vision')
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })
})
