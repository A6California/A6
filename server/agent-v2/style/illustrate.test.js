import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { putAsset, readAsset, parseAssetHref } from '../../../src/vault/assets.js'
import { buildIllustrationPrompt, generateIllustration, illustrateProgram, knockOutBackground } from './illustrate.js'
import mintInvitation from './fixtures/mint-invitation.json' with { type: 'json' }
import quietEditorial from './fixtures/quiet-editorial.json' with { type: 'json' }
import pocketPoster from './fixtures/pocket-poster.json' with { type: 'json' }

/** A paper-coloured square with a dark block in the middle, like a spot. */
function spotPixels(size = 100, paper = [0xCF, 0xE8, 0xDA], ink = [17, 17, 17]) {
  const data = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = (y * size + x) * 4
      const on = x >= 40 && x < 60 && y >= 30 && y < 70
      const [r, g, b] = on ? ink : paper
      data[i] = r
      data[i + 1] = g
      data[i + 2] = b
      data[i + 3] = 255
    }
  }
  return { width: size, height: size, data }
}

function spotPng(...args) {
  const img = spotPixels(...args)
  const png = new PNG({ width: img.width, height: img.height })
  img.data.copy(png.data)
  return PNG.sync.write(png)
}

function imageReply(bytes, mime = 'image/png') {
  return {
    ok: true,
    json: async () => ({ choices: [{ message: { images: [{ image_url: { url: `data:${mime};base64,${bytes.toString('base64')}` } }] } }] }),
  }
}

describe('buildIllustrationPrompt', () => {
  it('takes only the subject from the model and the drawing hand from the card', () => {
    const prompt = buildIllustrationPrompt(mintInvitation, { subject: 'a fox reading a newspaper' })
    expect(prompt).toContain('Subject: a fox reading a newspaper')
    expect(prompt).toContain('Whimsical black ink line drawings')
    expect(prompt).toContain('hand-drawn ink lines')
    expect(prompt).toContain('solid #CFE8DA')
    // Captions are canvas text, so the brief's caption sentence is dropped.
    expect(prompt).not.toMatch(/hand-lettered caption/)
    expect(prompt).toMatch(/No words, letters/)
    expect(prompt).not.toMatch(/Image 1 is a style reference/)
  })

  it('labels a reference image and paints on a toned page\'s paper', () => {
    const prompt = buildIllustrationPrompt(quietEditorial, { subject: 'a kiln', hasReference: true, paper: '#2B4FB5' })
    expect(prompt).toMatch(/^Image 1 is a style reference/)
    expect(prompt).toContain('solid #2B4FB5')
    expect(prompt).toContain('Thin monoline icons')
  })

  it('still describes a hand for a style without an illustration brief', () => {
    const prompt = buildIllustrationPrompt(pocketPoster, { subject: 'a lightbulb' })
    expect(prompt).toContain('simple editorial spot illustration')
    expect(prompt).toContain('#111111')
  })
})

describe('knockOutBackground', () => {
  it('makes the paper transparent and trims to the subject', () => {
    const out = knockOutBackground(spotPng(), 'image/png')
    expect(out.paper).toBe('#CFE8DA')
    const img = PNG.sync.read(out.png)
    // 20×40 subject plus 4% padding each side.
    expect(img.width).toBe(28)
    expect(img.height).toBe(48)
    const alphaAt = (x, y) => img.data[(y * img.width + x) * 4 + 3]
    expect(alphaAt(0, 0)).toBe(0)
    expect(alphaAt(14, 24)).toBe(255)
  })

  it('scales a large picture down to the longest side it needs', () => {
    const out = knockOutBackground(spotPng(), 'image/png', { maxSide: 24, pad: 0 })
    expect(Math.max(out.w, out.h)).toBe(24)
    const img = PNG.sync.read(out.png)
    expect(img.data[(Math.floor(img.height / 2) * img.width + Math.floor(img.width / 2)) * 4 + 3]).toBe(255)
  })

  it('reads JPEG replies too', () => {
    const img = spotPixels()
    const bytes = jpeg.encode(img, 95).data
    const out = knockOutBackground(bytes, 'image/jpeg')
    expect(out).not.toBeNull()
    expect(out.w).toBeLessThan(40)
  })

  it('returns null for bytes it cannot decode or a blank picture', () => {
    expect(knockOutBackground(Buffer.from('nope'), 'image/png')).toBeNull()
    const blank = spotPng(50, [200, 200, 200], [200, 200, 200])
    expect(knockOutBackground(blank, 'image/png')).toBeNull()
  })
})

describe('generateIllustration', () => {
  let vaultRoot
  beforeEach(async () => {
    vaultRoot = await mkdtemp(join(tmpdir(), 'a6-illustrate-'))
  })
  afterEach(async () => {
    await rm(vaultRoot, { recursive: true, force: true })
  })

  it('stores a transparent PNG in the vault and reuses it for the same subject', async () => {
    const fetchImpl = vi.fn(async () => imageReply(spotPng()))
    const first = await generateIllustration({ card: mintInvitation, subject: 'a cat with books', apiKey: 'k', vaultRoot, fetchImpl })
    expect(first.src).toMatch(/^a6-asset:\/\//)
    expect(first).toMatchObject({ w: 28, h: 48, model: 'google/gemini-nano-banana-2.1' })
    const asset = await readAsset(vaultRoot, parseAssetHref(first.src))
    expect(asset.abs.endsWith('.png')).toBe(true)
    expect(PNG.sync.read(asset.bytes).data[3]).toBe(0)

    const sent = JSON.parse(fetchImpl.mock.calls[0][1].body)
    expect(sent).toMatchObject({ model: 'google/gemini-nano-banana-2.1', modalities: ['image', 'text'], image_config: { aspect_ratio: '1:1' } })

    const again = await generateIllustration({ card: mintInvitation, subject: 'a cat with books', apiKey: 'k', vaultRoot, fetchImpl })
    expect(again).toMatchObject({ src: first.src, cached: true })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('falls back to the next model when the first fails', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 503, text: async () => 'busy' })
      .mockResolvedValueOnce(imageReply(spotPng()))
    const out = await generateIllustration({ card: quietEditorial, subject: 'a magnifier', apiKey: 'k', vaultRoot, fetchImpl })
    expect(out.model).toBe('google/gemini-3.1-flash-image')
  })

  it('says plainly when there is no key', async () => {
    await expect(generateIllustration({ card: quietEditorial, subject: 'x', vaultRoot })).rejects.toThrow(/No OpenRouter key/)
  })
})

describe('illustrateProgram', () => {
  let vaultRoot
  beforeEach(async () => {
    vaultRoot = await mkdtemp(join(tmpdir(), 'a6-illustrate-'))
  })
  afterEach(async () => {
    await rm(vaultRoot, { recursive: true, force: true })
  })

  it('fills subjects with pictures and sends the style\'s own reference along', async () => {
    const ref = await putAsset(vaultRoot, spotPng(), 'image/png')
    const card = { ...mintInvitation, sources: [{ shapeId: 'img-1', asset: ref.href }] }
    let n = 0
    const fetchImpl = vi.fn(async () => imageReply(spotPng(80, undefined, [10 + (n += 1) * 20, 10, 10])))
    const program = {
      steps: [{
        op: 'composeStyledPages',
        styleId: 'mint-invitation',
        pages: [
          { blocks: [{ type: 'title', text: 'Hi' }, { type: 'image', subject: 'a dog with a shopping cart', caption: 'Just a little treat' }] },
          { blocks: [{ type: 'image', src: 'a6-asset://already' }, { type: 'image', subject: 'a bird' }] },
        ],
      }],
    }
    const out = await illustrateProgram(program, { 'mint-invitation': card }, { vaultRoot, apiKey: 'k', fetchImpl })
    expect(out.drawn).toBe(2)
    expect(out.failed).toEqual([])
    const [p1, p2] = out.program.steps[0].pages
    expect(p1.blocks[1]).toMatchObject({ subject: 'a dog with a shopping cart', src: expect.stringMatching(/^a6-asset:\/\//), aspect: expect.any(Number) })
    expect(p2.blocks[0].src).toBe('a6-asset://already')
    expect(p2.blocks[1].src).toMatch(/^a6-asset:\/\//)
    // The caller's program is not mutated.
    expect(program.steps[0].pages[0].blocks[1].src).toBeUndefined()
    const sent = JSON.parse(fetchImpl.mock.calls[0][1].body)
    expect(sent.messages[0].content[1].image_url.url).toMatch(/^data:image\/png;base64,/)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('draws pictures for grid cells that name a subject', async () => {
    const fetchImpl = vi.fn(async () => imageReply(spotPng(80)))
    const program = { steps: [{ op: 'composeStyledPages', styleId: 'mint-invitation', blocks: [
      { type: 'grid', items: [{ heading: 'One' }, { heading: 'Two' }, { subject: 'a striped circle' }] },
    ] }] }
    const out = await illustrateProgram(program, { 'mint-invitation': mintInvitation }, { vaultRoot, apiKey: 'k', fetchImpl })
    expect(out.drawn).toBe(1)
    const items = out.program.steps[0].blocks[0].items
    expect(items[2]).toMatchObject({ subject: 'a striped circle', src: expect.stringMatching(/^a6-asset:\/\//) })
    expect(items[0]).toEqual({ heading: 'One' })
    expect(program.steps[0].blocks[0].items[2].src).toBeUndefined()
  })

  it('leaves the slot empty and explains when drawing fails', async () => {
    const program = { steps: [{ op: 'composeStyledPages', styleId: 'quiet-editorial', blocks: [{ type: 'image', subject: 'a kiln' }] }] }
    const out = await illustrateProgram(program, { 'quiet-editorial': quietEditorial }, { vaultRoot })
    expect(out.drawn).toBe(0)
    expect(out.program.steps[0].blocks[0].src).toBeUndefined()
    expect(out.failed[0]).toMatch(/Illustration "a kiln": No OpenRouter key/)
  })

  it('does nothing for programs without subjects', async () => {
    const program = { steps: [{ op: 'applyTemplate', templateId: 'magazine-3col', content: {} }] }
    const out = await illustrateProgram(program, {}, { vaultRoot })
    expect(out.program).toBe(program)
  })
})
