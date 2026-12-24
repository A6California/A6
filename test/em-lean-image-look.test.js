import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { rmTempRoot, tempCtx } from './helpers.js'

// Trim the look tools: the lean profiles drop see_image. glance on one
// image's id shows Em the image itself, so a lean prompt must send Em there and
// never name see_image. Classic keeps see_image as it was.
const MODEL = 'test/vision-model'

describe('Em on a lean profile, reading an image (runtime, scripted model)', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  async function firstCall(emProfile, { vision = true } = {}) {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real', preferredModel: MODEL }, t.ctx)
    const calls = []
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      emActionTimeoutMs: 300,
      modelCapabilitiesFetch: async () => new Response(JSON.stringify({ data: [
        { id: MODEL, architecture: { input_modalities: vision ? ['text', 'image'] : ['text'] } },
      ] })),
      jevFetch: async () => { throw new Error('offline') },
      llm: async ({ messages, tools }) => {
        calls.push({ messages: messages.map((m) => ({ ...m })), tools: tools || [] })
        return { content: 'Done.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())
    const image = { id: 'img1', type: 'image', x: 0, y: 0, w: 400, h: 300, props: {}, meta: { visualSummary: 'A whiteboard photo of a flow' } }
    const res = await fetch(`http://127.0.0.1:${started.port}/api/muse/v2`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        userMessage: 'read the text in this image',
        surfaceId: 'home',
        emProfile,
        canvasContext: { shapes: [image], selectedShapeIds: ['img1'] },
      }),
    })
    await res.text()
    const first = calls[0]
    return {
      tools: first.tools,
      names: first.tools.map((tool) => tool.function.name),
      system: first.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n'),
    }
  }

  for (const profile of ['skills']) {
    it(`${profile}: offers glance on an image's id in place of see_image`, async () => {
      const { tools, names, system } = await firstCall(profile)
      expect(names).not.toContain('see_image')
      const glance = tools.find((tool) => tool.function.name === 'glance')
      expect(glance.function.parameters.properties.target.enum).not.toContain('image')
      expect(glance.function.description).toMatch(/one image's id you see that image itself/)
      expect(system).toMatch(/call `glance` with target "shapeIds" and that one image's id/)
      expect(system).not.toMatch(/target "image"/)
      // The whole prompt, the live caption block included. The one mention left is the profile's own "not available" list.
      expect(system.replace('navigate_canvas, see_image, read_shape_content) are not available', '')).not.toMatch(/see_image|deep: true/)
      expect(system).toMatch(/img1: A whiteboard photo of a flow/)
    })
  }

  it('skills, on a model that cannot take pictures: captions are all there is', async () => {
    const { names, system } = await firstCall('skills', { vision: false })
    expect(names).not.toContain('glance')
    expect(names).not.toContain('see_image')
    expect(system).toMatch(/they are all you can know about an image this turn/)
    expect(system).toMatch(/They are all you can know about an image this turn/)
    expect(system.replace('navigate_canvas, see_image, read_shape_content) are not available', '')).not.toMatch(/see_image|deep: true|target "image"|call `glance` with target "shapeIds"/)
  })
})
