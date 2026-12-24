import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { rmTempRoot, tempCtx } from './helpers.js'

// The turn behind "Check the resulting layout · Blocked": Em on Lean + skill
// tools tidied a board of 21 images. Its prompt told it to run verify_visual
// before saying a layout looks right, but the profile does not offer
// verify_visual (and the house rule keeps the always-on list from growing).
// Em planned a check step it could not run and left it Blocked. A lean turn's
// prompt now names only tools it has, says to check with one glance after the
// change, and says an unrunnable check is skipped, not blocked.
describe('Em on a lean profile, checking a layout (runtime, scripted model)', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  async function firstCall(emProfile) {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const calls = []
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0,
      emActionTimeoutMs: 300,
      jevFetch: async () => { throw new Error('offline') },
      llm: async ({ messages, tools }) => {
        calls.push({ messages: messages.map((m) => ({ ...m })), tools: tools || [] })
        return { content: 'Done.', toolCalls: [] }
      },
    })
    clean.push(() => started.close())
    const images = Array.from({ length: 6 }, (_, i) => ({ id: `img${i}`, type: 'image', x: i * 37, y: (i % 2) * 91, w: 200, h: 150, props: {} }))
    const res = await fetch(`http://127.0.0.1:${started.port}/api/muse/v2`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        userMessage: 'organize the selected images into a neat grid',
        surfaceId: 'home',
        emProfile,
        canvasContext: { shapes: images, selectedShapeIds: images.map((image) => image.id) },
      }),
    })
    await res.text()
    const first = calls[0]
    return {
      names: first.tools.map((tool) => tool.function.name),
      system: first.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n'),
      descriptions: first.tools.map((tool) => tool.function.description).join('\n'),
    }
  }

  for (const profile of ['skills']) {
    it(`${profile}: names no check tool it does not offer, and says a check it cannot run is skipped`, async () => {
      const { names, system, descriptions } = await firstCall(profile)
      expect(names).not.toContain('verify_visual')
      expect(names).toContain('glance')
      expect(system).not.toMatch(/verify_visual/)
      expect(descriptions).toMatch(/use verify_visual for those claims when you have it/)
      expect(system).toMatch(/\*\*Check your work\.\*\*/)
      expect(system).toMatch(/mark that plan step skipped/)
    })
  }
})
