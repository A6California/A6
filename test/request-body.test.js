import { afterEach, describe, expect, it } from 'vitest'
import { Readable } from 'node:stream'
import { initVault } from '../src/commands/init.js'
import { startServer } from '../src/runtime/serve.js'
import { MAX_JSON_BYTES, RequestBodyError, readJsonBody, sendRequestBodyError } from '../src/runtime/request.js'
import { rmTempRoot, tempCtx } from './helpers.js'

function fakeReq(text, headers = {}) {
  const req = Readable.from([Buffer.from(text)])
  req.headers = headers
  return req
}

describe('readJsonBody', () => {
  it('parses JSON and treats an empty body as {}', async () => {
    expect(await readJsonBody(fakeReq('{"a":1}'))).toEqual({ a: 1 })
    expect(await readJsonBody(fakeReq(''))).toEqual({})
    expect(await readJsonBody(fakeReq('  \n'))).toEqual({})
  })

  it('throws a 400 on bad JSON', async () => {
    const err = await readJsonBody(fakeReq('{bad json')).catch((e) => e)
    expect(err).toBeInstanceOf(RequestBodyError)
    expect(err.status).toBe(400)
  })

  it('throws a 413 past the cap, streamed or declared', async () => {
    const streamed = await readJsonBody(fakeReq('x'.repeat(40)), { maxBytes: 32 }).catch((e) => e)
    expect(streamed.status).toBe(413)
    const declared = await readJsonBody(fakeReq('{}', { 'content-length': String(MAX_JSON_BYTES + 1) })).catch((e) => e)
    expect(declared.status).toBe(413)
    expect(await readJsonBody(fakeReq('{"ok":true}'), { maxBytes: 11 })).toEqual({ ok: true })
  })

  it('sendRequestBodyError answers only its own errors', () => {
    const res = { headersSent: false, writeHead(s) { this.status = s }, end(b) { this.body = b } }
    expect(sendRequestBodyError(res, new Error('other'))).toBe(false)
    expect(sendRequestBodyError(res, new RequestBodyError('nope', 400))).toBe(true)
    expect(res.status).toBe(400)
    expect(JSON.parse(res.body)).toEqual({ error: 'nope' })
  })
})

describe('runtime JSON bodies', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  async function raw(port, path, body) {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    })
    return { status: res.status, json: await res.json() }
  }

  it('answers 400 for bad JSON, 413 past the cap, and 200 for a large canvas save', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0, jobRunner: false })
    clean.push(() => started.close())
    const { port } = started

    const bad = await raw(port, '/api/profile', '{bad json')
    expect(bad.status).toBe(400)
    expect(bad.json.error).toMatch(/JSON/)

    const badComment = await raw(port, '/api/comments/pin', '{bad json')
    expect(badComment.status).toBe(400)

    const big = JSON.stringify({ kind: 'facts', record: { text: 'x'.repeat(MAX_JSON_BYTES + 1024) } })
    const tooBig = await raw(port, '/api/memory', big)
    expect(tooBig.status).toBe(413)

    const bigSnapshot = JSON.stringify({
      canvasId: 'home',
      snapshot: {
        version: 2,
        shapes: { n1: { id: 'n1', type: 'note', props: { content: 'x'.repeat(MAX_JSON_BYTES + 1024) } } },
        pages: { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } },
        currentPageId: 'page-1',
      },
    })
    const saved = await raw(port, '/api/canvas/save', bigSnapshot)
    expect(saved.status).toBe(200)
  })
})
