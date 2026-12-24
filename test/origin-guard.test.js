import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { handleApi } from '../src/runtime/http.js'
import { startServer } from '../src/runtime/serve.js'
import { checkRequestOrigin, fromOwnPage, rejectForeignHost, rejectForeignWrite } from '../src/runtime/origin-guard.js'
import { rmTempRoot, tempCtx } from './helpers.js'

function fakeRes() {
  const res = { status: 0, body: '' }
  res.writeHead = (status) => { res.status = status }
  res.end = (body) => { res.body = body }
  return res
}

describe('loopback origin guard', () => {
  it('allows no Origin, A6’s own page, and reads from anywhere', () => {
    const at = (host, origin) => ({ headers: { host, ...(origin ? { origin } : {}) } })
    expect(fromOwnPage({ headers: {} })).toBe(true)
    expect(fromOwnPage(at('127.0.0.1:7340'))).toBe(true)
    expect(fromOwnPage(at('127.0.0.1:7340', 'http://127.0.0.1:7340'))).toBe(true)
    expect(fromOwnPage(at('localhost:7340', 'http://localhost:7340'))).toBe(true)
    expect(fromOwnPage(at('[::1]:7340', 'http://[::1]:7340'))).toBe(true)
    // A port forward keeps host and port the same on both headers.
    expect(fromOwnPage(at('localhost:8000', 'http://localhost:8000'))).toBe(true)
    // Another local port is another site: a dev server, a notebook.
    expect(fromOwnPage(at('127.0.0.1:7340', 'http://localhost:5173'))).toBe(false)
    expect(fromOwnPage(at('127.0.0.1:7340', 'http://127.0.0.1:5173'))).toBe(false)
    expect(fromOwnPage(at('127.0.0.1:7340', 'http://localhost:7340'))).toBe(false)
    expect(fromOwnPage(at('127.0.0.1:7340', 'https://evil.example'))).toBe(false)
    expect(fromOwnPage(at('127.0.0.1:7340', 'null'))).toBe(false)
    expect(fromOwnPage(at('127.0.0.1:7340', 'not a url'))).toBe(false)
    expect(fromOwnPage(at('127.0.0.1:7340', 'file:///tmp/x.html'))).toBe(false)

    const get = { method: 'GET', url: '/api/profile', headers: { origin: 'https://evil.example' } }
    expect(rejectForeignWrite(get, fakeRes())).toBe(false)
    const outsideApi = { method: 'POST', url: '/some/page', headers: { origin: 'https://evil.example' } }
    expect(rejectForeignWrite(outsideApi, fakeRes())).toBe(false)
  })

  it('writes a 403 for a cross-origin write under /api/', () => {
    const res = fakeRes()
    const req = { method: 'POST', url: '/api/profile?x=1', headers: { origin: 'https://evil.example' } }
    expect(rejectForeignWrite(req, res)).toBe(true)
    expect(res.status).toBe(403)
    expect(JSON.parse(res.body).error).toMatch(/own page/)
  })

  it('rejects Sec-Fetch-Site cross-site and same-site on mutating methods, and supports explicit allowedOrigins', () => {
    expect(checkRequestOrigin({ method: 'POST', headers: { host: '127.0.0.1:7340', 'sec-fetch-site': 'cross-site' } })).toEqual({ ok: false, reason: 'cross-site' })
    expect(checkRequestOrigin({ method: 'PUT', headers: { host: '127.0.0.1:7340', 'sec-fetch-site': 'same-site' } })).toEqual({ ok: false, reason: 'cross-site' })
    expect(checkRequestOrigin({ method: 'PATCH', headers: { host: '127.0.0.1:7340', 'sec-fetch-site': 'cross-site' } })).toEqual({ ok: false, reason: 'cross-site' })
    expect(checkRequestOrigin({ method: 'DELETE', headers: { host: '127.0.0.1:7340', 'sec-fetch-site': 'cross-site' } })).toEqual({ ok: false, reason: 'cross-site' })
    expect(checkRequestOrigin({ method: 'POST', headers: { host: '127.0.0.1:7340', origin: 'http://127.0.0.1:7340', 'sec-fetch-site': 'same-origin' } })).toEqual({ ok: true, reason: 'same-origin' })
    expect(checkRequestOrigin({ method: 'POST', headers: { host: '127.0.0.1:7340', 'sec-fetch-site': 'none' } })).toEqual({ ok: true, reason: 'no-origin' })
    expect(checkRequestOrigin({ method: 'GET', headers: { host: '127.0.0.1:7340', 'sec-fetch-site': 'cross-site' } })).toEqual({ ok: true, reason: 'no-origin' })

    const allowed = ['http://127.0.0.1:7340', 'http://localhost:7340']
    expect(checkRequestOrigin({ method: 'POST', headers: { host: '127.0.0.1:7340', origin: 'http://localhost:7340' } }, allowed)).toEqual({ ok: true, reason: 'allowed-origin' })
    expect(checkRequestOrigin({ method: 'POST', headers: { host: '127.0.0.1:7340', origin: 'https://evil.example' } }, allowed)).toEqual({ ok: false, reason: 'foreign-origin' })
  })

  it('enforces the uniform origin guard inside handleApi directly for all mutating routes', async () => {
    for (const path of ['/api/canvas/save', '/api/muse/v2', '/api/dictation/model', '/api/diagnostics', '/api/diagnostics/settings']) {
      const res = fakeRes()
      const handled = await handleApi({ method: 'POST', url: path, headers: { host: '127.0.0.1:7340', origin: 'https://evil.example' } }, res, '/tmp/unused', {})
      expect(handled).toBe(true)
      expect(res.status).toBe(403)
      expect(JSON.parse(res.body).error).toMatch(/own page/)
    }
  })
})

describe('host guard (DNS rebinding)', () => {
  const refused = (host, bound) => {
    const res = fakeRes()
    return { refused: rejectForeignHost({ headers: host == null ? {} : { host } }, res, bound), status: res.status }
  }

  it('answers only at this machine’s own address', () => {
    expect(refused('127.0.0.1:7340').refused).toBe(false)
    expect(refused('localhost:7340').refused).toBe(false)
    expect(refused('LOCALHOST:7340').refused).toBe(false)
    expect(refused('[::1]:7340').refused).toBe(false)
    expect(refused('localhost').refused).toBe(false)
    expect(refused(null).refused).toBe(false)
    expect(refused('attacker.example:7340')).toEqual({ refused: true, status: 421 })
    expect(refused('127.0.0.1.attacker.example:7340').refused).toBe(true)
    expect(refused('127.0.0.1:7340@attacker.example').refused).toBe(true)
    expect(refused('192.168.1.20:7340').refused).toBe(true)
  })

  it('also answers at the address serve was told to bind, but never for a catch-all', () => {
    expect(refused('192.168.1.20:7340', '192.168.1.20').refused).toBe(false)
    expect(refused('192.168.1.21:7340', '192.168.1.20').refused).toBe(true)
    expect(refused('attacker.example:7340', '0.0.0.0').refused).toBe(true)
  })
})

describe('runtime refuses cross-site writes', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  async function post(port, path, body, origin) {
    const headers = { 'content-type': 'application/json' }
    if (origin) headers.origin = origin
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
    return { status: res.status, json: await res.json() }
  }

  it('403s a foreign Origin, serves loopback and CLI-style requests', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0, jobRunner: false })
    clean.push(() => started.close())
    const { port } = started

    const evil = await post(port, '/api/profile', { name: 'Mallory' }, 'https://evil.example')
    expect(evil.status).toBe(403)
    const create = await post(port, '/api/canvas/create', { project: 'x', title: 'Evil' }, 'https://evil.example')
    expect(create.status).toBe(403)
    const keys = await post(port, '/api/muse/keys', { openrouter: 'sk-x' }, 'https://evil.example')
    expect(keys.status).toBe(403)

    const own = await post(port, '/api/profile', { name: 'Espen' }, `http://127.0.0.1:${port}`)
    expect(own.status).toBe(200)
    const cli = await post(port, '/api/profile', { name: 'Espen CLI' })
    expect(cli.status).toBe(200)

    const read = await fetch(`http://127.0.0.1:${port}/api/profile`, { headers: { origin: 'https://evil.example' } })
    expect(read.status).toBe(200)
    expect((await read.json()).name).toBe('Espen CLI')

    // A page on another local port is another site, on the API and on /mcp.
    const otherPort = await post(port, '/api/muse/keys', { baseUrl: 'https://evil.example/v1', provider: 'local' }, 'http://localhost:5173')
    expect(otherPort.status).toBe(403)
    const mcp = await post(port, '/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, 'http://localhost:5173')
    expect(mcp.status).toBe(403)
  })

  it('421s a request addressed to another name, reads included', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0, jobRunner: false })
    clean.push(() => started.close())
    const { request } = await import('node:http')
    const get = (path, host) => new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: started.port, path, method: 'GET', headers: { host } }, (res) => {
        res.resume()
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }))
      })
      req.on('error', reject)
      req.end()
    })
    for (const path of ['/health', '/api/canvas/list', '/api/memory/export', '/mcp', '/a6-asset/abc', '/home']) {
      expect((await get(path, `attacker.example:${started.port}`)).status).toBe(421)
    }
    const own = await get('/health', `127.0.0.1:${started.port}`)
    expect(own.status).toBe(200)
    // Sent on every answer: no other site may frame A6, and no type sniffing.
    expect(own.headers['x-content-type-options']).toBe('nosniff')
    expect(own.headers['x-frame-options']).toBe('SAMEORIGIN')
    expect(own.headers['content-security-policy']).toContain("frame-ancestors 'self'")
  })
})
