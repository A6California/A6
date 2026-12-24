import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { startServer } from '../src/runtime/serve.js'
import { putAsset } from '../src/vault/assets.js'
import { FAILURE_PHRASES, retinaScreenshotPng } from './fixtures/screenshot-fixture.js'
import { rmTempRoot, tempCtx } from './helpers.js'

/**
 * Live eval: the real conversation and vision models read a pasted
 * screenshot. Runs only with A6_LIVE_MUSE=1 and an OpenRouter key in env,
 * so it never gates CI. `A6_LIVE_MUSE=1 npm run eval`.
 */

const LIVE = Boolean(process.env.A6_LIVE_MUSE) && Boolean(process.env.A6_OPENROUTER_API_KEY || process.env.OPENROUTER_API_KEY)

describe.skipIf(!LIVE)('Em reads a pasted screenshot (live model)', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  it('reads the text in the image aloud, with no "blank" or "read failed"', async () => {
    const t = await tempCtx({ keepModelKeys: true })
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const asset = await putAsset(t.vault, retinaScreenshotPng(), 'image/png')
    const image = { id: 'img-1', type: 'image', x: 400, y: 80, w: 1200, h: 760, props: { src: asset.href, w: 1200, h: 760 } }
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0, emActionTimeoutMs: 500 })
    clean.push(() => started.close())

    const res = await fetch(`http://127.0.0.1:${started.port}/api/muse/v2`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        userMessage: 'Read me the text in the screenshot I just pasted.',
        surfaceId: 'home',
        canvasContext: { shapes: [image], selectedIds: ['img-1'] },
      }),
    })
    const events = (await res.text())
      .split('\n')
      .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
      .map((line) => JSON.parse(line.slice(6)))
    const reply = events.filter((e) => e.type === 'content').map((e) => e.content).join('')
    console.log(`[live image read] ${reply}`)

    expect(events.find((e) => e.type === 'done')?.toolsUsed).toContain('see_image')
    for (const known of ['Journal summary', '47', '9:15', '3,820', 'Ingrid']) expect(reply).toContain(known)
    for (const phrase of FAILURE_PHRASES) expect(reply).not.toMatch(phrase)
  }, 180_000)
})
