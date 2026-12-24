import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { startServer } from '../src/runtime/serve.js'
import { FAKE_TRANSCRIPT } from '../src/runtime/dictation/fake-engine.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const PCM = readFileSync(new URL('./fixtures/dictation/ask-not.wav', import.meta.url)).subarray(44)

describe('dictation HTTP API', () => {
  const clean = []
  afterEach(async () => { for (const fn of clean.splice(0)) await fn() })

  async function boot(extraEnv = {}) {
    const t = await tempCtx()
    Object.assign(t.env, { A6_DICTATION_ENGINE: 'fake', ...extraEnv })
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0, jobRunner: false })
    clean.push(() => started.close(), () => rmTempRoot(t.root))
    const base = `http://127.0.0.1:${started.port}/api/dictation`
    const call = async (method, path, { body, headers } = {}) => {
      const res = await fetch(`${base}${path}`, { method, body, headers })
      return { status: res.status, json: await res.json() }
    }
    return { call, origin: `http://127.0.0.1:${started.port}` }
  }

  it('asks for the model first, downloads it, then turns posted audio into live and final text', async () => {
    const { call } = await boot()
    expect((await call('GET', '/status')).json).toMatchObject({ enabled: true, engine: 'fake', language: 'en', model: { state: 'missing', source: 'Hugging Face' } })
    expect(await call('POST', '/sessions')).toMatchObject({ status: 409, json: { code: 'model-missing' } })

    expect((await call('POST', '/model')).json.model.state).toBe('downloading')
    await expect.poll(async () => (await call('GET', '/status')).json.model.state, { timeout: 5000 }).toBe('ready')

    const { json: started } = await call('POST', '/sessions')
    expect(started.id).toMatch(/^[0-9a-f-]{36}$/)
    let last = null
    for (let at = 0; at < PCM.length; at += 3200) {
      last = (await call('POST', `/sessions/${started.id}/audio`, {
        body: PCM.subarray(at, at + 3200),
        headers: { 'content-type': 'application/octet-stream' },
      })).json
    }
    expect(last.partial).toMatch(/^Um, so I think/)
    expect((await call('POST', `/sessions/${started.id}/stop`)).json).toEqual({ text: FAKE_TRANSCRIPT })
    expect((await call('POST', `/sessions/${started.id}/audio`, { body: PCM.subarray(0, 320) })).status).toBe(404)
  })

  it('only takes changes from A6’s own loopback page', async () => {
    const { call, origin } = await boot()
    expect((await call('POST', '/model', { headers: { origin: 'https://evil.example' } })).status).toBe(403)
    // A page on another local port is another site too.
    expect((await call('POST', '/model', { headers: { origin: 'http://127.0.0.1:1' } })).status).toBe(403)
    expect((await call('GET', '/status', { headers: { origin: 'https://evil.example' } })).json.model.state).toBe('missing')
    expect((await call('POST', '/model', { headers: { origin } })).status).toBe(202)
  })

  it('stays off with A6_DICTATION=0', async () => {
    const { call } = await boot({ A6_DICTATION: '0' })
    expect((await call('GET', '/status')).json.enabled).toBe(false)
    expect(await call('POST', '/model')).toMatchObject({ status: 503, json: { code: 'disabled' } })
  })

  it('tidies a transcript with cleanup on by default, and hands it back untouched once turned off', async () => {
    const { call } = await boot()
    const json = (body) => ({ body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
    expect((await call('GET', '/status')).json.settings).toEqual({ cleanup: true })
    expect((await call('POST', '/cleanup', json({ text: FAKE_TRANSCRIPT }))).json).toEqual({
      text: 'So I think we should ship the journal on Friday.',
      raw: FAKE_TRANSCRIPT,
      via: 'local',
    })

    expect((await call('POST', '/settings', json({ cleanup: false }))).json).toEqual({ cleanup: false })
    expect((await call('GET', '/settings')).json).toEqual({ cleanup: false })
    expect((await call('POST', '/cleanup', json({ text: FAKE_TRANSCRIPT }))).json).toEqual({ text: FAKE_TRANSCRIPT, raw: FAKE_TRANSCRIPT, via: 'off' })
    expect((await call('POST', '/cleanup', json({ nope: 1 }))).status).toBe(400)
  })
})
