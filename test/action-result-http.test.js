import { afterEach, describe, expect, it, vi } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { startServer } from '../src/runtime/serve.js'
import { registerPendingAction } from '../src/runtime/action-registry.js'
import { rmTempRoot, tempCtx } from './helpers.js'

// A6-641: Em's request code takes about 0.7 s to load the first time. If the
// window's answer needed it, this mock would make the answer fail.
vi.mock('../src/runtime/muse.js', () => {
  throw new Error('the window answer loaded Em’s code')
})

describe('a board window’s answer', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  it('settles the waiting action without loading Em’s code', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0, jobRunner: false })
    clean.push(() => started.close())

    const waiting = registerPendingAction('act-1', 1000)
    const res = await fetch(`http://127.0.0.1:${started.port}/api/muse/action-result`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ actionId: 'act-1', result: { success: true, confirmed: true } }),
    })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(await waiting).toEqual({ result: { success: true, confirmed: true }, error: null, timedOut: false })
  })
})
