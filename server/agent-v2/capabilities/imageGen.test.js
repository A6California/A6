import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readAsset } from '../../../src/vault/assets.js'
import { putAsset } from '../../../src/vault/assets.js'
import { resolveLocalImageSource } from '../../../src/runtime/muse.js'
import { executeSkillTool } from '../skills/index.js'
import { boardCreated, boardSilent, oneStepBridge } from '../../../test/support/oneStepBridge.js'
import {
  normalizeSourceUrls,
  normalizeSourceShapeIds,
  isComposeImageRequest,
  resolveCanvasImageUrl,
  isUsableImageUrl,
  buildComposePrompt,
  composeAndUploadImage,
  generateAndUploadImage,
  studyFrame,
  buildStudyPrompt,
} from './imageGen.js'

let vaultRoot
beforeAll(async () => { vaultRoot = await mkdtemp(join(tmpdir(), 'a6-image-gen-test-')) })
afterAll(async () => { await rm(vaultRoot, { recursive: true, force: true }) })

vi.mock('../../agent/shared/a6ModelRegistry.js', async (importOriginal) => ({
  ...(await importOriginal()),
  resolveA6Model: (role) => {
    if (role === 'imagePrimary') return 'openai/gpt-5.4-image-2'
    if (role === 'imageSecondary') return 'openai/gpt-5-image'
    return 'google/gemini-3.1-flash-image-preview'
  },
}))

describe('imageGen helpers', () => {
  it('normalizeSourceUrls trims, filters, and caps at 16', () => {
    const urls = Array.from({ length: 20 }, (_, i) => ` https://img/${i}.png `)
    urls.splice(2, 0, '', null, '   ')
    expect(normalizeSourceUrls(urls)).toHaveLength(16)
    expect(normalizeSourceUrls(urls)[0]).toBe('https://img/0.png')
  })

  it('normalizeSourceShapeIds coerces JSON string arrays from the model', () => {
    expect(normalizeSourceShapeIds('["image-abc","image-def"]')).toEqual(['image-abc', 'image-def'])
    expect(normalizeSourceShapeIds('image-abc')).toEqual(['image-abc'])
    expect(normalizeSourceShapeIds([' image-abc ', '', 'image-def'])).toEqual(['image-abc', 'image-def'])
    expect(normalizeSourceShapeIds(null)).toEqual([])
  })

  it('isComposeImageRequest detects mode and sourceShapeIds', () => {
    expect(isComposeImageRequest({ mode: 'compose' })).toBe(true)
    expect(isComposeImageRequest({ sourceShapeIds: ['s1'] })).toBe(true)
    expect(isComposeImageRequest({ sourceShapeIds: '["s1"]' })).toBe(true)
    expect(isComposeImageRequest({ mode: 'generate' })).toBe(false)
    expect(isComposeImageRequest({})).toBe(false)
  })

  it('resolveCanvasImageUrl prefers imageSources over stripped [image] props', () => {
    const dataUrl = 'data:image/png;base64,abc'
    const store = {
      shapes: {
        'img-1': { id: 'img-1', type: 'image', props: { src: '[image]' } },
        'img-2': { id: 'img-2', type: 'image', props: { src: 'https://cdn.example/x.png' } },
        'image-Zzmd2veo0q': { id: 'image-Zzmd2veo0q', type: 'image', props: { src: 'https://cdn.example/face.png' } },
      },
      imageSources: { 'img-1': dataUrl },
    }
    expect(resolveCanvasImageUrl(store, 'img-1')).toBe(dataUrl)
    expect(resolveCanvasImageUrl(store, 'img-2')).toBe('https://cdn.example/x.png')
    expect(resolveCanvasImageUrl(store, 'shape:img-2')).toBe('https://cdn.example/x.png')
    expect(resolveCanvasImageUrl(store, 'shape:Zzmd2veo0q')).toBe('https://cdn.example/face.png')
    expect(resolveCanvasImageUrl(store, 'missing')).toBeNull()
    expect(isUsableImageUrl('[image]')).toBe(false)
    expect(isUsableImageUrl('a6-asset://abc123')).toBe(true)
  })

  it('buildComposePrompt labels identity vs style and states preserve/change', () => {
    const p = buildComposePrompt({
      userPrompt: 'OTSUKARESAMA card, red black cream',
      identityCount: 2,
      hasStyleReference: true,
      preserveSubjects: true,
    })
    expect(p).toMatch(/Image 1: IDENTITY/)
    expect(p).toMatch(/Image 2: IDENTITY/)
    expect(p).toMatch(/Image 3: STYLE \/ LAYOUT/)
    expect(p).toMatch(/PRESERVE from identity/)
    expect(p).toMatch(/CHANGE \/ CREATE/)
    expect(p).toMatch(/Do NOT copy people/)
    expect(p).toMatch(/OTSUKARESAMA card/)
  })
})

describe('composeAndUploadImage', () => {
  const originalFetch = globalThis.fetch
  const originalEnv = { ...process.env }

  beforeEach(() => {
    process.env.OPENROUTER_API_KEY = 'test-or-key'
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    process.env = { ...originalEnv }
    vi.restoreAllMocks()
  })

  it('calls OpenRouter Image API with input_references and role-labeled prompt', async () => {
    const tinyPngB64 = Buffer.from('fakepng').toString('base64')
    globalThis.fetch = vi.fn(async (url, init) => {
      expect(String(url)).toContain('/api/v1/images')
      const body = JSON.parse(init.body)
      expect(body.model).toBe('openai/gpt-5.4-image-2')
      expect(body.input_references).toHaveLength(3)
      expect(body.input_references[0].image_url.url).toBe('https://cdn.example/ava.png')
      expect(body.input_references[2].image_url.url).toBe('https://cdn.example/card.png')
      expect(body.quality).toBe('high')
      expect(body.prompt).toMatch(/Image 1: IDENTITY/)
      expect(body.prompt).toMatch(/Image 3: STYLE \/ LAYOUT/)
      expect(body.prompt).toMatch(/PRESERVE from identity/)
      return {
        ok: true,
        json: async () => ({ data: [{ b64_json: tinyPngB64, media_type: 'image/png' }] }),
      }
    })

    const result = await composeAndUploadImage({
      prompt: 'Editorial appreciation card, red black cream',
      aspectRatio: 'portrait',
      sourceImageUrls: ['https://cdn.example/ava.png', 'https://cdn.example/elias.png'],
      styleImageUrl: 'https://cdn.example/card.png',
      preserveSubjects: true,
      userId: 'u1',
      surfaceId: 's1',
      vaultRoot,
    })

    expect(result.mode).toBe('compose')
    expect(result.maskApplied).toBe(false)
    expect(result.identityCount).toBe(2)
    expect(result.hasStyleReference).toBe(true)
    expect(result.modelUsed).toBe('openai/gpt-5.4-image-2')
    expect(result.url).toMatch(/^a6-asset:\/\/[a-f0-9]{64}$/)
    expect((await readAsset(vaultRoot, result.url.slice('a6-asset://'.length))).bytes.toString()).toBe('fakepng')
    expect(result.h).toBe(960)
  })

  it('makes a study cheaply: low quality, the picture\'s own frame, and a brief that moves nothing', async () => {
    let body = null
    globalThis.fetch = vi.fn(async (url, init) => {
      body = JSON.parse(init.body)
      return { ok: true, json: async () => ({ data: [{ b64_json: Buffer.from('fakepng').toString('base64'), media_type: 'image/png' }] }) }
    })
    const study = studyFrame(540, 720)
    expect(study).toEqual({ ratio: '3:4', w: 540, h: 720 })
    expect(studyFrame(438, 720).ratio).toBe('9:16')
    const result = await composeAndUploadImage({
      prompt: 'Flat line drawing, bold black outlines.',
      sourceImageUrls: ['https://cdn.example/photo.png'],
      study,
      vaultRoot,
    })
    expect(body.quality).toBe('low')
    expect(body.aspect_ratio).toBe('3:4')
    expect(body.prompt).toBe(buildStudyPrompt('Flat line drawing, bold black outlines.'))
    expect(body.prompt).toMatch(/Redraw this same picture/)
    expect(body.prompt).not.toMatch(/IDENTITY|Composite/)
    expect(result.w).toBe(540)
  })

  it('rejects compose with no sources', async () => {
    await expect(composeAndUploadImage({ prompt: 'x', sourceImageUrls: [] }))
      .rejects.toThrow(/at least one source/)
  })

  it('skips a mask (OpenRouter has no mask param) and still composes via OpenRouter only', async () => {
    const tinyPngB64 = Buffer.from('fakepng').toString('base64')
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ data: [{ b64_json: tinyPngB64, media_type: 'image/png' }] }),
    }))

    const result = await composeAndUploadImage({
      prompt: 'scene',
      sourceImageUrls: ['https://cdn.example/photo.png'],
      maskImageUrl: 'https://cdn.example/mask.png',
      vaultRoot,
    })

    expect(result.maskApplied).toBe(false)
    expect(result.transport).toBe('images-api')
    expect(result.warnings).toContain('mask_unsupported')
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    expect(String(globalThis.fetch.mock.calls[0][0])).toContain('openrouter.ai')
  })
})

describe('generateAndUploadImage', () => {
  const originalFetch = globalThis.fetch
  const originalEnv = { ...process.env }

  beforeEach(() => {
    process.env.OPENROUTER_API_KEY = 'test-or-key'
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    process.env = { ...originalEnv }
    vi.restoreAllMocks()
  })

  it('uses chat completions for text-only generate', async () => {
    const dataUrl = `data:image/png;base64,${Buffer.from('gen').toString('base64')}`
    globalThis.fetch = vi.fn(async (url) => {
      expect(String(url)).toContain('/chat/completions')
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { images: [{ image_url: { url: dataUrl } }] } }],
        }),
      }
    })

    const result = await generateAndUploadImage({
      prompt: 'a misty forest',
      aspectRatio: 'landscape',
      vaultRoot,
    })
    expect(result.mode).toBe('generate')
    expect(result.transport).toBe('chat')
    expect(result.inputReferenceCount).toBe(0)
    expect(result.w).toBe(960)
    expect((await readAsset(vaultRoot, result.url.slice('a6-asset://'.length))).bytes.toString()).toBe('gen')
  })

  it('sends reference images as Image API input_references (not chat style)', async () => {
    const tinyPngB64 = Buffer.from('refout').toString('base64')
    globalThis.fetch = vi.fn(async (url, init) => {
      expect(String(url)).toContain('/api/v1/images')
      const body = JSON.parse(init.body)
      expect(body.input_references).toHaveLength(1)
      expect(body.input_references[0].image_url.url).toBe('https://cdn.example/ref.png')
      return {
        ok: true,
        json: async () => ({ data: [{ b64_json: tinyPngB64, media_type: 'image/png' }] }),
      }
    })

    const result = await generateAndUploadImage({
      prompt: 'same kids, new card layout',
      referenceImageDataUrl: 'https://cdn.example/ref.png',
      vaultRoot,
    })
    expect(result.transport).toBe('images-api')
    expect(result.inputReferenceCount).toBe(1)
  })
})

describe('local create_canvas_image', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = originalFetch })

  it('uses the Settings key and places a durable vault image without a worker', async () => {
    const bytes = Buffer.from('local-generated-image')
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { images: [{ image_url: {
        url: `data:image/png;base64,${bytes.toString('base64')}`,
      } }] } }] }),
    }))
    const bridge = oneStepBridge(boardCreated('image-local'))
    const result = await executeSkillTool({
      name: 'create_canvas_image',
      arguments: { prompt: 'A small blue circle' },
    }, {
      localRuntime: true,
      kv: {},
      vaultRoot,
      openRouterApiKey: 'settings-key',
      userId: 'local',
      surfaceId: 'home',
      getStoreState: () => ({ shapes: {}, selectedIds: [] }),
      clientBridge: bridge,
    })

    expect(result.shapeId).toBe('image-local')
    expect(result.confirmed).toBe(true)
    expect(result.url).toMatch(/^a6-asset:\/\/[a-f0-9]{64}$/)
    expect(bridge.sent()).toMatchObject({ actionType: 'create', params: { type: 'image', config: { src: result.url } } })
    expect((await readAsset(vaultRoot, result.url.slice('a6-asset://'.length))).bytes).toEqual(bytes)
    expect(JSON.parse(globalThis.fetch.mock.calls[0][1].body)).toBeTruthy()
  })

  it('converts selected vault images to model-readable data only on demand', async () => {
    const stored = await putAsset(vaultRoot, Buffer.from('source-image'), 'image/png')
    expect(await resolveLocalImageSource(stored.href, vaultRoot))
      .toBe(`data:image/png;base64,${Buffer.from('source-image').toString('base64')}`)
    await expect(resolveLocalImageSource('a6-asset://missing', vaultRoot))
      .rejects.toThrow(/missing from the local vault/)
  })

  it('does not claim a canvas image was placed when the client times out', async () => {
    const bytes = Buffer.from('local-image')
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { images: [{ image_url: {
        url: `data:image/png;base64,${bytes.toString('base64')}`,
      } }] } }] }),
    }))
    const result = await executeSkillTool({
      name: 'create_canvas_image',
      arguments: { prompt: 'A blue circle' },
    }, {
      localRuntime: true,
      vaultRoot,
      openRouterApiKey: 'settings-key',
      getStoreState: () => ({ shapes: {}, selectedIds: [] }),
      clientBridge: oneStepBridge(boardSilent()),
    })
    expect(result.error).toBe('timed out waiting for the board')
    expect(result.shapeId).toBeUndefined()
    expect(result.url).toMatch(/^a6-asset:\/\//)
  })
})

describe('resolveCanvasImageUrl, every way a picture is found', () => {
  const image = (id, props) => ({ id, type: 'image', props })
  const board = (shapes, imageSources = {}) => ({ shapes: Object.fromEntries(shapes.map((s) => [s.id, s])), imageSources })

  it('gives nothing for no board, no id or a blank id', () => {
    expect(resolveCanvasImageUrl(null, 'image-a')).toBeNull()
    expect(resolveCanvasImageUrl(board([]), '')).toBeNull()
    expect(resolveCanvasImageUrl(board([]), '   ')).toBeNull()
    expect(resolveCanvasImageUrl(board([]), 42)).toBeNull()
    expect(resolveCanvasImageUrl({}, 'image-a')).toBeNull()
  })

  it('reads the picture from src, then from dataUrl', () => {
    expect(resolveCanvasImageUrl(board([image('image-a', { src: 'https://cdn.example/a.png' })]), ' image-a ')).toBe('https://cdn.example/a.png')
    expect(resolveCanvasImageUrl(board([image('image-b', { dataUrl: 'data:image/png;base64,QUJD' })]), 'image-b')).toBe('data:image/png;base64,QUJD')
    expect(resolveCanvasImageUrl(board([image('image-c', { src: '[image]', dataUrl: 'https://cdn.example/c.png' })]), 'image-c')).toBeNull()
  })

  it('finds the picture whether or not the id carries the shape: prefix', () => {
    const plain = board([image('image-a', { src: 'https://cdn.example/a.png' })])
    expect(resolveCanvasImageUrl(plain, 'shape:image-a')).toBe('https://cdn.example/a.png')
    const prefixed = board([image('shape:image-a', { src: 'https://cdn.example/p.png' })])
    expect(resolveCanvasImageUrl(prefixed, 'image-a')).toBe('https://cdn.example/p.png')
    expect(resolveCanvasImageUrl(board([], { 'shape:image-a': 'https://cdn.example/s.png' }), 'image-a')).toBe('https://cdn.example/s.png')
    expect(resolveCanvasImageUrl(board([], { 'image-a': 'https://cdn.example/bare.png' }), 'shape:image-a')).toBe('https://cdn.example/bare.png')
  })

  it('finds a picture by the end of its id, or by six or more letters inside it', () => {
    const shapes = [image('image-abcdefgh12', { src: 'https://cdn.example/long.png' })]
    expect(resolveCanvasImageUrl(board(shapes), 'gh12')).toBe('https://cdn.example/long.png')
    expect(resolveCanvasImageUrl(board(shapes), 'abcdef')).toBe('https://cdn.example/long.png')
    expect(resolveCanvasImageUrl(board(shapes), 'bcde')).toBeNull()
    expect(resolveCanvasImageUrl(board(shapes, { 'image-abcdefgh12': 'https://cdn.example/kept.png' }), 'shape:gh12')).toBe('https://cdn.example/kept.png')
    expect(resolveCanvasImageUrl(board([image('image-abcdefgh12', { dataUrl: 'https://cdn.example/d.png' })]), 'gh12')).toBe('https://cdn.example/d.png')
  })

  it('never takes a shape that is not a picture, or a picture with nothing usable', () => {
    expect(resolveCanvasImageUrl(board([{ id: 'note-abcdefgh12', type: 'note', props: { src: 'https://cdn.example/n.png' } }]), 'gh12')).toBeNull()
    expect(resolveCanvasImageUrl(board([image('image-abcdefgh12', { src: '[image]' })]), 'gh12')).toBeNull()
    expect(resolveCanvasImageUrl(board([image('image-abcdefgh12', {})]), 'gh12')).toBeNull()
    expect(resolveCanvasImageUrl({ shapes: { x: null, y: { type: 'image' } } }, 'gh12')).toBeNull()
  })
})

describe('the chat image call, as generate sees it', () => {
  const originalFetch = globalThis.fetch
  const originalEnv = { ...process.env }
  const dataUrl = `data:image/png;base64,${Buffer.from('gen').toString('base64')}`
  const answer = (message) => ({ ok: true, json: async () => ({ choices: [{ message }] }) })

  beforeEach(() => { process.env.OPENROUTER_API_KEY = 'test-or-key' })
  afterEach(() => {
    globalThis.fetch = originalFetch
    process.env = { ...originalEnv }
    vi.restoreAllMocks()
  })

  it('sends the brief as plain text, with the frame and no size for an OpenAI model', async () => {
    const bodies = []
    globalThis.fetch = vi.fn(async (url, init) => { bodies.push(JSON.parse(init.body)); return answer({ images: [{ image_url: { url: dataUrl } }] }) })
    const result = await generateAndUploadImage({ prompt: 'a misty forest', aspectRatio: 'landscape', vaultRoot })
    expect(result.modelUsed).toBe('openai/gpt-5.4-image-2')
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toEqual({
      model: 'openai/gpt-5.4-image-2',
      messages: [{ role: 'user', content: 'a misty forest' }],
      modalities: ['image', 'text'],
      image_config: { aspect_ratio: expect.any(String) },
    })
  })

  it('moves to the next model on an error, on no picture and on a picture with no address; the Gemini one gets a size', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const bodies = []
    const replies = [
      { ok: false, status: 503, text: async () => 'busy '.repeat(100) },
      answer({ images: [{}] }),
      answer({ images: [{ imageUrl: { url: dataUrl } }] }),
    ]
    globalThis.fetch = vi.fn(async (url, init) => { bodies.push(JSON.parse(init.body)); return replies[bodies.length - 1] })
    const result = await generateAndUploadImage({ prompt: 'a misty forest', vaultRoot })
    expect(result.modelUsed).toBe('google/gemini-3.1-flash-image-preview')
    expect(bodies.map((b) => b.image_config.image_size)).toEqual([undefined, undefined, '1K'])
    expect(warn.mock.calls[0][1]).toBe(`OpenRouter 503: ${'busy '.repeat(100).slice(0, 200)}`)
    expect(warn.mock.calls[1][1]).toBe('No image in response from openai/gpt-5-image')
  })

  it('fails with the last reason when no model gives a picture', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    globalThis.fetch = vi.fn(async () => answer({}))
    await expect(generateAndUploadImage({ prompt: 'x', vaultRoot })).rejects.toThrow('No image in response from google/gemini-3.1-flash-image-preview')
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 500, text: async () => { throw new Error('gone') } }))
    await expect(generateAndUploadImage({ prompt: 'x', vaultRoot })).rejects.toThrow('OpenRouter 500: ')
  })

  it('falls back to chat with every source picture when the Image API fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const chat = []
    globalThis.fetch = vi.fn(async (url, init) => {
      if (String(url).includes('/api/v1/images')) return { ok: false, status: 500, text: async () => 'no' }
      chat.push(JSON.parse(init.body))
      return answer({ images: [{ image_url: { url: dataUrl } }] })
    })
    const result = await composeAndUploadImage({ prompt: 'together', sourceImageUrls: ['https://cdn.example/1.png', 'https://cdn.example/2.png'], vaultRoot })
    expect(result.modelUsed).toBe('openai/gpt-5.4-image-2+chat-fallback')
    expect(chat[0].messages[0].content.map((part) => part.type)).toEqual(['text', 'image_url', 'image_url'])
    expect(chat[0].messages[0].content.slice(1).map((part) => part.image_url.url)).toEqual(['https://cdn.example/1.png', 'https://cdn.example/2.png'])
  })
})

describe('composeAndUploadImage, what it answers', () => {
  const originalFetch = globalThis.fetch
  const originalEnv = { ...process.env }
  const b64 = Buffer.from('out').toString('base64')
  let bodies

  beforeEach(() => {
    process.env.OPENROUTER_API_KEY = 'test-or-key'
    bodies = []
    vi.spyOn(console, 'log').mockImplementation(() => {})
    globalThis.fetch = vi.fn(async (url, init) => { bodies.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ data: [{ b64_json: b64, media_type: 'image/png' }] }) } })
  })
  afterEach(() => {
    globalThis.fetch = originalFetch
    process.env = { ...originalEnv }
    vi.restoreAllMocks()
  })

  it('answers with every field, for identity pictures plus a style picture and a mask', async () => {
    const result = await composeAndUploadImage({
      prompt: 'on a beach',
      aspectRatio: 'portrait',
      sourceImageUrls: ['https://cdn.example/1.png', ' https://cdn.example/2.png '],
      styleImageUrl: ' https://cdn.example/style.png ',
      maskImageUrl: 'https://cdn.example/mask.png',
      vaultRoot,
    })
    const { url, composePrompt, ...rest } = result
    expect(url.startsWith('a6-asset://')).toBe(true)
    expect(composePrompt).toBe(buildComposePrompt({ userPrompt: 'on a beach', identityCount: 2, hasStyleReference: true, preserveSubjects: true }))
    expect(rest).toEqual({
      modelUsed: 'openai/gpt-5.4-image-2',
      w: rest.w,
      h: rest.h,
      aspectRatio: 'portrait',
      mode: 'compose',
      transport: 'images-api',
      inputReferenceCount: 3,
      identityCount: 2,
      hasStyleReference: true,
      maskApplied: false,
      warnings: ['mask_unsupported'],
    })
    expect(rest.h).toBeGreaterThan(rest.w)
    expect(bodies[0].input_references.map((ref) => ref.image_url.url)).toEqual(['https://cdn.example/1.png', 'https://cdn.example/2.png', 'https://cdn.example/style.png'])
    expect(bodies[0].quality).toBe('high')
    expect(console.log.mock.calls.at(-1)[0]).toBe('[imageGen] compose done model=openai/gpt-5.4-image-2 identity=2 style=1 maskApplied=false warnings=mask_unsupported')
  })

  it('uses the square frame for a frame it does not know, automatic quality when subjects may change, and no warnings field', async () => {
    const result = await composeAndUploadImage({ prompt: 'loose', aspectRatio: 'banana', sourceImageUrls: ['https://cdn.example/1.png'], styleImageUrl: '[image]', preserveSubjects: false, vaultRoot })
    expect(result.w).toBe(result.h)
    expect(result.hasStyleReference).toBe(false)
    expect('warnings' in result).toBe(false)
    expect(bodies[0].quality).toBe('auto')
    expect(result.composePrompt).toBe(buildComposePrompt({ userPrompt: 'loose', identityCount: 1, hasStyleReference: false, preserveSubjects: false }))
    expect(console.log.mock.calls.at(-1)[0]).toBe('[imageGen] compose done model=openai/gpt-5.4-image-2 identity=1 style=0 maskApplied=false')
  })

  it('says the key is missing only after it has checked the sources', async () => {
    delete process.env.OPENROUTER_API_KEY
    await expect(composeAndUploadImage({ prompt: 'x', sourceImageUrls: [], vaultRoot })).rejects.toThrow('compose mode requires at least one source image')
    await expect(composeAndUploadImage({ prompt: 'x', sourceImageUrls: ['https://cdn.example/1.png'], vaultRoot })).rejects.toThrow('OPENROUTER_API_KEY not configured')
  })
})
