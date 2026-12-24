import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { handleEmKeyRoutes } from '../src/runtime/muse-keys-http.js'
import { rmTempRoot, tempCtx } from './helpers.js'

function call(method, url, body, vault, ctx) {
  return new Promise((resolve, reject) => {
    const chunks = []
    const req = {
      method,
      url,
      headers: { 'content-type': 'application/json' },
      on(event, handler) {
        if (event === 'data' && body) handler(Buffer.from(JSON.stringify(body)))
        if (event === 'end') handler()
        return this
      },
      [Symbol.asyncIterator]: async function* () { if (body) yield Buffer.from(JSON.stringify(body)) },
    }
    const res = { writeHead() {}, end(text) { chunks.push(text); resolve(JSON.parse(chunks.join(''))) } }
    handleEmKeyRoutes(req, res, vault, ctx).catch(reject)
  })
}

describe('Settings → Em has no profile choice', () => {
  const clean = []
  afterEach(async () => {
    while (clean.length) await clean.pop()()
  })

  it('the status route names no profile, and a posted one is ignored', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    expect(await call('GET', '/api/muse/status', null, t.vault, t.ctx)).not.toHaveProperty('emProfile')
    expect(await call('POST', '/api/muse/keys', { emProfile: 'classic' }, t.vault, t.ctx)).not.toHaveProperty('emProfile')
  })
})

describe('beta tester mode', () => {
  const clean = []
  afterEach(async () => {
    while (clean.length) await clean.pop()()
  })
  const fresh = async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    return t
  }

  it('is off until switched on, goes to A6 by default, and switches off again', async () => {
    const t = await fresh()
    const before = await call('GET', '/api/muse/status', null, t.vault, t.ctx)
    expect(before).toMatchObject({ betaTester: false, lastTrace: null })
    const on = await call('POST', '/api/muse/keys', { betaTester: true }, t.vault, t.ctx)
    expect(on.betaTester).toBe(true)
    expect(typeof on.betaTesterSince).toBe('string')
    const off = await call('POST', '/api/muse/keys', { betaTester: false }, t.vault, t.ctx)
    expect(off).toMatchObject({ betaTester: false, betaTesterSince: null, lastTrace: null })
  })

  it('Settings cannot save a LangSmith key: turns go to A6, and only a developer\'s environment changes that', async () => {
    const { loadModelKeys } = await import('../src/runtime/keys.js')
    const { traceSettings } = await import('../src/runtime/em-trace.js')
    const t = await fresh()
    const saved = await call('POST', '/api/muse/keys', { langsmith: 'lsv2_not_real', betaTester: true }, t.vault, t.ctx)
    expect(saved).not.toHaveProperty('hasLangSmith')
    expect((await loadModelKeys(t.vault, t.ctx)).langsmith).toBe('')
    expect(traceSettings(await loadModelKeys(t.vault, t.ctx), { betaTester: true, a6Origin: 'https://a6.test' }).to).toBe('a6')
    const dev = { ...t.ctx, env: { ...t.env, A6_LANGSMITH_API_KEY: 'lsv2_dev' } }
    expect(traceSettings(await loadModelKeys(t.vault, dev), { betaTester: true, a6Origin: 'https://a6.test' }).to).toBe('langsmith')
  })

  it('keeps the switch in app-data, remembers how the last turn went, and obeys the env flag', async () => {
    const { betaTesterPath, noteTraceResult, readBetaTester, setBetaTester } = await import('../src/runtime/beta-tester.js')
    const t = await fresh()
    expect(betaTesterPath(t.vault, t.env, t.ctx.platform).startsWith(t.vault)).toBe(false)
    const on = await setBetaTester(t.vault, true, t.ctx)
    expect(on.enabled).toBe(true)
    expect(on.installId).toMatch(/^[0-9a-f-]{36}$/)
    await noteTraceResult(t.vault, { sent: false, to: 'a6', reason: 'A6 answered 404' }, t.ctx)
    expect((await readBetaTester(t.vault, t.ctx)).lastTrace).toMatchObject({ sent: false, to: 'a6', reason: 'A6 answered 404' })
    await noteTraceResult(t.vault, { sent: true, to: 'langsmith', runs: 6 }, t.ctx)
    expect((await readBetaTester(t.vault, t.ctx)).lastTrace).toMatchObject({ sent: true, steps: 6 })
    // A turn that ends after the switch went off does not turn it back on, and leaves no note.
    await setBetaTester(t.vault, false, t.ctx)
    await noteTraceResult(t.vault, { sent: true, to: 'a6', runs: 3 }, t.ctx)
    expect(await readBetaTester(t.vault, t.ctx)).toMatchObject({ enabled: false, lastTrace: null })
    await setBetaTester(t.vault, true, t.ctx)
    // A flip made while a note is being written is kept, whichever was asked first.
    await Promise.all([noteTraceResult(t.vault, { sent: true, to: 'a6', runs: 2 }, t.ctx), setBetaTester(t.vault, false, t.ctx)])
    expect((await readBetaTester(t.vault, t.ctx)).enabled).toBe(false)
    await Promise.all([setBetaTester(t.vault, true, t.ctx), noteTraceResult(t.vault, { sent: true, to: 'a6', runs: 2 }, t.ctx)])
    expect((await readBetaTester(t.vault, t.ctx)).enabled).toBe(true)
    // The env flag wins both ways and is not written down.
    expect((await readBetaTester(t.vault, { ...t.ctx, env: { ...t.env, A6_BETA_TESTER: '0' } })).enabled).toBe(false)
    await setBetaTester(t.vault, false, t.ctx)
    expect((await readBetaTester(t.vault, { ...t.ctx, env: { ...t.env, A6_BETA_TESTER: '1' } })).enabled).toBe(true)
    expect((await readBetaTester(t.vault, t.ctx)).enabled).toBe(false)
  })
})
