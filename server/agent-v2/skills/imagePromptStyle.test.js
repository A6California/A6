import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  A6_IMAGE_DEFAULTS,
  detectImageRegister,
  enrichImagePrompt,
} from './imagePromptStyle.js'
import { executeSkillTool, findMarkdownSkill } from './index.js'
import { boardCreated, oneStepBridge } from '../../../test/support/oneStepBridge.js'

describe('A6_IMAGE_DEFAULTS', () => {
  it('defines all four editorial house registers without stale Imagen jargon or fake bokeh', () => {
    expect(Object.keys(A6_IMAGE_DEFAULTS)).toEqual([
      'image',
      'photo',
      'photoIllustration',
      'illustration',
    ])

    for (const [register, baseline] of Object.entries(A6_IMAGE_DEFAULTS)) {
      expect(baseline, register).not.toMatch(/award-winning/i)
      expect(baseline, register).not.toMatch(/\bbokeh\b/i)
      expect(baseline, register).not.toMatch(/\bimagen\b/i)
      expect(baseline, register).not.toMatch(/hyperrealistic/i)
    }

    expect(A6_IMAGE_DEFAULTS.photo).toMatch(/monocle/i)
    expect(A6_IMAGE_DEFAULTS.photo).toMatch(/moderate depth of field/i)
    expect(A6_IMAGE_DEFAULTS.photo).toMatch(/zero hdr/i)

    expect(A6_IMAGE_DEFAULTS.photoIllustration).toMatch(/#FDFCFB/)
    expect(A6_IMAGE_DEFAULTS.photoIllustration).toMatch(/#B4361C/)
    expect(A6_IMAGE_DEFAULTS.photoIllustration).toMatch(/one sharp editorial brick/i)

    expect(A6_IMAGE_DEFAULTS.illustration).toMatch(/matte editorial magazine illustration/i)
    expect(A6_IMAGE_DEFAULTS.illustration).toMatch(/#B4361C/)
    expect(A6_IMAGE_DEFAULTS.illustration).toMatch(/one sharp editorial brick/i)
    expect(A6_IMAGE_DEFAULTS.illustration).toMatch(/corporate clip-art/i)
  })
})

describe('detectImageRegister & enrichImagePrompt — house defaults', () => {
  it('routes bare unspecified prompts to Quiet Editorial Visual (image)', () => {
    const prompt = 'a lighthouse on a foggy coast'
    expect(detectImageRegister(prompt)).toBe('image')
    const enriched = enrichImagePrompt(prompt)
    expect(enriched).toBe(`${prompt}. ${A6_IMAGE_DEFAULTS.image}`)
  })

  it('routes bare photo / photograph prompts to Monocle Documentary (photo)', () => {
    for (const prompt of [
      'a photo of a coffee shop in Copenhagen',
      'a photograph of a ceramicist in her studio',
      'street photography of Lisbon trams',
      'lifestyle photo of a cyclist in Oslo',
      'a photo of a glass of pinot noir on oak',
      'a photo of a flat white coffee on marble',
      'a photo of a bottle of ink on a desk',
    ]) {
      expect(detectImageRegister(prompt), prompt).toBe('photo')
      expect(enrichImagePrompt(prompt), prompt).toContain(A6_IMAGE_DEFAULTS.photo)
    }
  })

  it('routes bare photo-illustration & editorial collage prompts to Tactile Magazine Collage (photoIllustration)', () => {
    for (const prompt of [
      'a photo-illustration of remote work',
      'a photo illustration about supply chain bottlenecks',
      'an editorial collage of European night trains',
      'a magazine collage about urban cycling',
    ]) {
      expect(detectImageRegister(prompt), prompt).toBe('photoIllustration')
      expect(enrichImagePrompt(prompt), prompt).toContain(A6_IMAGE_DEFAULTS.photoIllustration)
    }
  })

  it('routes bare illustration prompts to Monocle Matte Gouache / Ink & Flat Wash (illustration)', () => {
    for (const prompt of [
      'an illustration of a lighthouse',
      'an editorial illustration of inflation',
      'illustrations of coastal ferries',
    ]) {
      expect(detectImageRegister(prompt), prompt).toBe('illustration')
      expect(enrichImagePrompt(prompt), prompt).toContain(A6_IMAGE_DEFAULTS.illustration)
    }
  })

  it('avoids double periods when a bare prompt already ends with terminal punctuation', () => {
    const enriched = enrichImagePrompt('A coffee shop in Copenhagen.')
    expect(enriched).toBe(`A coffee shop in Copenhagen. ${A6_IMAGE_DEFAULTS.image}`)
    expect(enriched).not.toContain('..')
  })

  it('returns empty or whitespace prompts safely', () => {
    expect(detectImageRegister('')).toBeNull()
    expect(detectImageRegister('   ')).toBeNull()
    expect(enrichImagePrompt('')).toBe('')
    expect(enrichImagePrompt('   ')).toBe('   ')
  })
})

describe('detectImageRegister & enrichImagePrompt — override precedence', () => {
  const CUSTOM_STYLE_PROMPTS = [
    'a manga illustration of a ramen shop in Tokyo',
    'an anime scene of a train station at dusk',
    'a comic book cover of a city skyline',
    'a watercolor illustration of a lighthouse',
    'a watercolour study of coastal pine trees',
    'an oil painting of fishermen mending nets',
    'impasto landscape of a windy ridge',
    'sumi-e mountain ridge in mist',
    'ink wash drawing of a heron',
    'pixel art tavern interior',
    'a 3D render of a ceramic teapot',
    'a cyberpunk neon alley at night',
    'a film noir detective in the rain',
    'vaporwave highway at sunset',
    'a die-cut sticker of an orange cat',
    'kawaii illustration of a bakery',
    'a Pixar character sitting on a bench',
    'a Studio Ghibli cottage by the sea',
    'a cinematic shot of a rain-slicked bus stop',
    'a 35mm photo of a jazz club',
    'a polaroid photo of friends at a picnic',
    'a macro photo of a butterfly wing',
    'a botanical illustration of rosemary',
    'a woodcut print of a harbour',
    'a linocut illustration of pine trees',
    'a risograph poster of Copenhagen',
    'pastel illustration of summer fruit',
    'a vintage 1970s photo of a roadside diner',
    'baroque still life of figs and brass',
    'surreal collage of floating staircases',
    'gouache study of a coastal cottage',
    'charcoal portrait of a shipwright',
    'pencil sketch of a timber bridge',
    'a coffee shop in Copenhagen in the style of Wes Anderson',
    'a photo-illustration of remote work in cyberpunk aesthetic',
    'Monocle documentary photo of a Kyoto bakery',
  ]

  it('leaves explicit custom styles, mediums, eras, and style phrases untouched', () => {
    for (const prompt of CUSTOM_STYLE_PROMPTS) {
      expect(detectImageRegister(prompt), prompt).toBeNull()
      expect(enrichImagePrompt(prompt), prompt).toBe(prompt)
    }
  })

  it('leaves already art-directed editorial prompts untouched', () => {
    const artDirected = [
      'Editorial photograph of a bakery in Copenhagen. Natural morning daylight through tall windows, muted natural palette.',
      'A lone oak tree on a hilltop at dusk, directional light from the horizon, wide establishing shot, generous negative space.',
      'Editorial photo-illustration of remote work on matte warm paper with hairline ink annotations.',
    ]
    for (const prompt of artDirected) {
      expect(detectImageRegister(prompt), prompt).toBeNull()
      expect(enrichImagePrompt(prompt), prompt).toBe(prompt)
    }
  })
})

describe('create_canvas_image wiring & compose bypass', () => {
  const originalFetch = globalThis.fetch
  let vaultRoot

  afterEach(() => {
    globalThis.fetch = originalFetch
    if (vaultRoot) {
      rmSync(vaultRoot, { recursive: true, force: true })
      vaultRoot = null
    }
  })

  function setupMockImageFetch() {
    vaultRoot = mkdtempSync(join(tmpdir(), 'a6-img-style-'))
    const bytes = Buffer.from('mock-png-bytes')
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        choices: [{
          message: {
            images: [{
              image_url: { url: `data:image/png;base64,${bytes.toString('base64')}` },
            }],
          },
        }],
      }),
    }))
    globalThis.fetch = fetchSpy
    return fetchSpy
  }

  function makeLocalCtx(shapes = {}) {
    return {
      localRuntime: true,
      vaultRoot,
      openRouterApiKey: 'test-key',
      userId: 'local',
      surfaceId: 'home',
      getStoreState: () => ({ shapes, selectedIds: [] }),
      clientBridge: oneStepBridge(boardCreated('image-1')),
    }
  }

  it('enriches bare photo-illustration prompts and reports styleEnriched: true', async () => {
    const fetchSpy = setupMockImageFetch()
    const result = await executeSkillTool({
      name: 'create_canvas_image',
      arguments: { prompt: 'a photo-illustration of remote work' },
    }, makeLocalCtx())

    expect(result.styleEnriched).toBe(true)
    const sentBody = JSON.parse(fetchSpy.mock.calls[0][1].body)
    const sentPrompt = sentBody.messages[0].content
    expect(sentPrompt).toContain('a photo-illustration of remote work')
    expect(sentPrompt).toContain(A6_IMAGE_DEFAULTS.photoIllustration)
  })

  it('sends a picture whose size came to nothing as the 300 by 300 box', async () => {
    setupMockImageFetch()
    const ctx = makeLocalCtx()
    await executeSkillTool({
      name: 'create_canvas_image',
      arguments: { prompt: 'a manga illustration of a ramen shop in Tokyo', placement: { x: 10, y: 20, w: 0, h: 0 } },
    }, ctx)

    const step = ctx.clientBridge.sent()
    expect(step).toMatchObject({ actionType: 'create', params: { type: 'image' } })
    expect(step.params.config).toMatchObject({ x: 10, y: 20, w: 300, h: 300 })
  })

  it('passes custom-styled prompts through untouched without setting styleEnriched', async () => {
    const fetchSpy = setupMockImageFetch()
    const prompt = 'a manga illustration of a ramen shop in Tokyo'
    const result = await executeSkillTool({
      name: 'create_canvas_image',
      arguments: { prompt },
    }, makeLocalCtx())

    expect(result.styleEnriched).toBeUndefined()
    const sentBody = JSON.parse(fetchSpy.mock.calls[0][1].body)
    expect(sentBody.messages[0].content).toBe(prompt)
  })

  it('bypasses enrichment in compose mode even for a bare prompt', async () => {
    const fetchSpy = setupMockImageFetch()
    // Compose uses OpenRouter /images API shape
    const bytes = Buffer.from('composed-png-bytes')
    fetchSpy.mockImplementationOnce(async () => ({
      ok: true,
      json: async () => ({ data: [{ b64_json: bytes.toString('base64') }] }),
    }))

    const ctx = makeLocalCtx({
      'image-face': {
        id: 'image-face',
        type: 'image',
        props: { src: `data:image/png;base64,${Buffer.from('face').toString('base64')}` },
      },
    })

    const result = await executeSkillTool({
      name: 'create_canvas_image',
      arguments: {
        mode: 'compose',
        sourceShapeIds: ['image-face'],
        prompt: 'a photo of them at a coffee shop in Copenhagen',
      },
    }, ctx)

    expect(result.mode).toBe('compose')
    expect(result.styleEnriched).toBeUndefined()
    const sentBody = JSON.parse(fetchSpy.mock.calls[0][1].body)
    expect(sentBody.prompt).not.toContain(A6_IMAGE_DEFAULTS.photo)
    expect(sentBody.prompt).not.toContain(A6_IMAGE_DEFAULTS.image)
  })
})

describe('image-generation SKILL.md editorial defaults', () => {
  it('documents override precedence and Monocle-grade defaults tuned for GPT Image', () => {
    const skill = findMarkdownSkill('image-generation')
    expect(skill).toBeTruthy()
    expect(skill.body).toMatch(/## Override precedence/)
    expect(skill.body).toMatch(/gpt-5\.4-image-2/)
    expect(skill.body).toMatch(/Quiet Editorial Visual/)
    expect(skill.body).toMatch(/Monocle Documentary/)
    expect(skill.body).toMatch(/Tactile Magazine Collage/)
    expect(skill.body).toMatch(/Monocle Matte Gouache/)
    expect(skill.body).not.toMatch(/the Imagen formula/i)
    expect(skill.body).not.toMatch(/award-winning/i)
  })
})
