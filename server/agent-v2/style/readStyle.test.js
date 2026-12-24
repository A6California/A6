import { describe, expect, it, vi } from 'vitest'
import { MAX_STYLE_REFERENCES, buildStyleReadPrompt, parseStyleRead, readStyleFromImages } from './readStyle.js'

const IMG = 'data:image/png;base64,iVBORw0KGgo='

function reply(content) {
  return vi.fn(async () => ({
    ok: true,
    json: async () => ({ choices: [{ message: { content } }], usage: { total_tokens: 1200 } }),
  }))
}

describe('readStyle', () => {
  it('asks for the system, not the content, and lists the diagram kinds', () => {
    const prompt = buildStyleReadPrompt()
    expect(prompt).toContain('the system, not the content')
    expect(prompt).toContain('"pyramid"')
    expect(prompt).toContain('illustration')
  })

  it('parses fenced or chatty JSON', () => {
    expect(parseStyleRead('```json\n{"name":"A"}\n```').card.name).toBe('A')
    expect(parseStyleRead('Here you go: {"name":"B"} hope it helps').card.name).toBe('B')
    expect(parseStyleRead('no json here').error).toBeTruthy()
    expect(parseStyleRead('').error).toBeTruthy()
  })

  it('sends every reference in one call and returns a normalized card', async () => {
    const fetchImpl = reply(JSON.stringify({
      name: 'Model name',
      confidence: 'high',
      palette: { paper: '#EEE8E3', ink: '#111111' },
      type: { body: { family: 'mono', scale: 1 } },
    }))
    const urls = Array.from({ length: MAX_STYLE_REFERENCES + 3 }, () => IMG)
    const result = await readStyleFromImages({ imageUrls: urls, name: 'Quiet editorial', apiKey: 'k', fetchImpl })

    expect(result.error).toBeUndefined()
    expect(result.card.name).toBe('Quiet editorial')
    expect(result.card.confidence).toBe('high')
    expect(result.card.type.body.family).toBe('mono')
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body)
    const images = body.messages[1].content.filter(part => part.type === 'image_url')
    expect(images).toHaveLength(MAX_STYLE_REFERENCES)
    expect(body.messages[1].content[0].text).toContain('share one style')
  })

  it('caps confidence at medium for a single reference', async () => {
    const fetchImpl = reply('{"name":"One","confidence":"high"}')
    const result = await readStyleFromImages({ imageUrls: [IMG], apiKey: 'k', fetchImpl })
    expect(result.card.confidence).toBe('medium')
  })

  it('fails plainly without images, a key, or a good reply', async () => {
    expect((await readStyleFromImages({ imageUrls: ['file:///x.png'], apiKey: 'k' })).error).toMatch(/at least one/)
    expect((await readStyleFromImages({ imageUrls: [IMG] })).error).toMatch(/API key/)
    const bad = vi.fn(async () => ({ ok: false, status: 429, text: async () => 'slow down' }))
    expect((await readStyleFromImages({ imageUrls: [IMG], apiKey: 'k', fetchImpl: bad })).error).toMatch(/429/)
  })

  it('refuses a model that cannot read images before spending a call', async () => {
    const fetchImpl = vi.fn()
    const result = await readStyleFromImages({ imageUrls: [IMG], apiKey: 'k', model: 'some/text-only-model', fetchImpl })
    expect(result.error).toMatch(/cannot read images/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
