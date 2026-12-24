import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { putAsset } from '../src/vault/assets.js'
import { FAILURE_PHRASES, FIXTURE_TEXT, imageStats, retinaScreenshotPng } from './fixtures/screenshot-fixture.js'
import { rmTempRoot, tempCtx } from './helpers.js'

/**
 * Espen pasted a screenshot and asked Em to read it. The pasted image lives
 * in the vault as a6-asset://. Em looks at it with glance on its id, which
 * shows her own model the whole picture at reading size, so there is no second
 * vision call. Model and capability lookups are stubbed.
 */

async function readSse(port, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/v2`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  return text
    .split('\n')
    .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
    .map((line) => JSON.parse(line.slice(6)))
}

describe('Em reads a pasted screenshot', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  it('shows Em the whole image when she glances at it, and she answers from what she saw', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const model = 'google/gemini-3-flash-preview'
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real', preferredModel: model }, t.ctx)

    const png = retinaScreenshotPng()
    const asset = await putAsset(t.vault, png, 'image/png')
    // The paste is bigger than the image budget, so it has to be resized, not cut.
    expect(Math.ceil(png.length / 3) * 4).toBeGreaterThan(480_000)
    const image = { id: 'img-1', type: 'image', x: 400, y: 80, w: 1200, h: 760, props: { src: asset.href, w: 1200, h: 760 } }

    const visionCalls = []
    const llmCalls = []
    const imagesIn = (messages) => messages
      .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .filter((part) => part?.type === 'image_url')
      .map((part) => part.image_url.url)
    const started = await startServer(t.vault, {
      ...t.ctx,
      skipVite: true,
      port: 0,
      emActionTimeoutMs: 200,
      visionFetch: async (url) => { visionCalls.push(url); throw new Error('no second vision call') },
      modelCapabilitiesFetch: async () => new Response(JSON.stringify({ data: [
        { id: model, architecture: { input_modalities: ['text', 'image'] } },
      ] })),
      jevFetch: async () => { throw new Error('offline') },
      llm: async ({ messages, tools }) => {
        llmCalls.push({ messages, tools: (tools || []).map((tool) => tool.function.name) })
        if (!messages.some((m) => m.role === 'tool')) {
          return { content: '', toolCalls: [{ id: 'g1', name: 'glance', arguments: { target: 'shapeIds', shapeIds: ['img-1'] } }] }
        }
        // The scripted model "reads" the text it was shown.
        return { content: imagesIn(messages).length ? `It says: ${FIXTURE_TEXT.join(' / ')}` : 'I could not see it.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())

    const events = await readSse(started.port, {
      userMessage: 'can you read the screenshot I pasted?',
      surfaceId: 'home',
      canvasContext: { shapes: [image], selectedIds: ['img-1'] },
    })

    expect(llmCalls[0].tools).toContain('glance')
    expect(llmCalls[0].tools).not.toContain('see_image')
    // The next round shows Em one whole image that decodes and carries the text's contrast.
    const shown = imagesIn(llmCalls[1].messages)
    expect(shown).toHaveLength(1)
    expect(shown[0].length).toBeLessThanOrEqual(480_000)
    const stats = imageStats(shown[0])
    expect(Math.max(stats.width, stats.height)).toBeLessThanOrEqual(1536)
    expect(stats.width / stats.height).toBeCloseTo(1200 / 760, 1)
    expect(stats.stddev).toBeGreaterThan(15)
    expect(stats.darkShare).toBeGreaterThan(0.01)
    // Em's own model read it: no second vision call.
    expect(visionCalls).toHaveLength(0)

    const done = events.find((e) => e.type === 'done')
    expect(done.toolsUsed).toEqual(['glance'])
    const reply = events.filter((e) => e.type === 'content').map((e) => e.content).join('')
    expect(reply).toContain('Heron count: 47')
    for (const phrase of FAILURE_PHRASES) expect(reply).not.toMatch(phrase)
  }, 30_000)
})
