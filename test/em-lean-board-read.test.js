import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { rmTempRoot, tempCtx } from './helpers.js'

// Trim the look tools: the lean profiles read the board with observe_canvas
// alone. read_shape_content is folded in (shapeIds), so a lean prompt must send
// Em there and never name read_shape_content as a tool to call. Classic keeps it.
const MODEL = 'test/vision-model'

describe('Em on a lean profile, reading the board (runtime, scripted model)', () => {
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
    it(`${profile}: observe_canvas reads items in full; read_shape_content is not offered`, async () => {
      const { tools, names, system } = await firstCall(profile)
      expect(names).not.toContain('read_shape_content')
      expect(names).toContain('observe_canvas')
      const observe = tools.find((tool) => tool.function.name === 'observe_canvas')
      expect(observe.function.parameters.properties).toHaveProperty('shapeIds')
      expect(system).toMatch(/items in full \(`shapeIds`\)/)
      expect(system.replace('see_image, read_shape_content) are not available', '')).not.toMatch(/read_shape_content/)
    })
  }
})
