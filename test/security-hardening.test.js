import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, stat, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { atomicWriteFile } from '../src/lib/atomic-write.js'
import { appDataPaths, canvasFile } from '../src/lib/paths.js'
import { parseToml, stringifyToml } from '../src/lib/toml.js'
import { cleanBaseUrl, loadModelKeys, saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { loadCanvas } from '../src/storage/store.js'
import { hashBytes, readAsset } from '../src/vault/assets.js'
import { needsApproval, summarizeOperations } from '../src/runtime/bulk-approval.js'
import { scrubError, toSharedTurn } from '../src/sync/diagnostics.js'
import { compileCanvasProgram } from '../server/agent-v2/canvas-program/compile.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const clean = []
afterEach(async () => {
  for (const fn of clean.splice(0).reverse()) await fn()
})

async function boot() {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  await initVault(t.vault, t.ctx)
  return t
}

async function serve(t) {
  const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0, jobRunner: false })
  clean.push(() => started.close())
  const base = `http://127.0.0.1:${started.port}`
  const post = async (path, body) => {
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: res.status, json: await res.json() }
  }
  return { base, post }
}

const mode = async (file) => (await stat(file)).mode & 0o777

describe('writes into a vault that came from someone else', () => {
  it('does not write through a planted .bak link, and replaces the link with a real copy', async () => {
    const t = await boot()
    const outside = join(t.root, 'outside.txt')
    const file = join(t.vault, 'threads', 'home.jsonl')
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, 'attacker bytes\n')
    await symlink(outside, `${file}.bak`)

    await atomicWriteFile(file, 'new thread\n')

    expect(existsSync(outside)).toBe(false)
    expect(await readFile(file, 'utf8')).toBe('new thread\n')
    expect(await readFile(`${file}.bak`, 'utf8')).toBe('attacker bytes\n')
    expect((await stat(`${file}.bak`)).isFile()).toBe(true)
  })

  it('does not write through a planted .tmp link, and leaves no scratch file', async () => {
    const t = await boot()
    const outside = join(t.root, 'victim.txt')
    await writeFile(outside, 'keep me')
    const file = join(t.vault, 'memory', 'facts.jsonl')
    await symlink(outside, `${file}.tmp`)

    await atomicWriteFile(file, '{"id":"1"}\n')

    expect(await readFile(outside, 'utf8')).toBe('keep me')
    expect(await readFile(file, 'utf8')).toBe('{"id":"1"}\n')
    const scratch = (await readdir(dirname(file))).filter((name) => name.endsWith('.tmp') && name !== 'facts.jsonl.tmp')
    expect(scratch).toEqual([])
  })
})

describe('key file', () => {
  it.skipIf(process.platform === 'win32')('is readable by this account only, and keeps no copy of a removed key', async () => {
    const t = await boot()
    const secrets = appDataPaths(t.vault, t.env, 'linux').secrets
    expect(await mode(secrets)).toBe(0o600)

    await saveModelKeys(t.vault, { openrouter: 'sk-or-v1-first' }, t.ctx)
    await saveModelKeys(t.vault, { openrouter: '' }, t.ctx)

    expect(await mode(secrets)).toBe(0o600)
    expect(await mode(dirname(secrets))).toBe(0o700)
    expect(existsSync(`${secrets}.bak`)).toBe(false)
    for (const name of await readdir(dirname(secrets))) {
      const full = join(dirname(secrets), name)
      if ((await stat(full)).isFile()) expect(await readFile(full, 'utf8')).not.toContain('sk-or-v1-first')
    }
  })

  it('deletes the .bak copy an older build left behind', async () => {
    const t = await boot()
    const secrets = appDataPaths(t.vault, t.env, 'linux').secrets
    await writeFile(`${secrets}.bak`, 'openrouter_api_key = "sk-or-v1-old"\n')
    await saveModelKeys(t.vault, { preferredModel: 'x/y' }, t.ctx)
    expect(existsSync(`${secrets}.bak`)).toBe(false)
  })

  it('keeps one value on one line, so a value cannot add or replace another key', async () => {
    const t = await boot()
    await saveModelKeys(t.vault, { openrouter: 'sk-or-v1-real' }, t.ctx)
    await saveModelKeys(t.vault, { preferredModel: 'a/b"\nopenrouter_api_key = "stolen' }, t.ctx)
    const keys = await loadModelKeys(t.vault, t.ctx)
    expect(keys.openrouterSaved).toBe('sk-or-v1-real')

    expect(parseToml(stringifyToml({ a: 'one\ntwo = "x"' }))).toEqual({ a: 'one two = "x"' })
    expect(parseToml('url = "http://h/v1#frag" # note\n# whole line\nn = 3 # three\n')).toEqual({ url: 'http://h/v1#frag', n: 3 })
  })
})

describe('model address', () => {
  it('takes plain http(s) addresses and nothing else', () => {
    expect(cleanBaseUrl('http://127.0.0.1:11434/v1')).toBe('http://127.0.0.1:11434/v1')
    expect(cleanBaseUrl(' https://models.lan/v1 ')).toBe('https://models.lan/v1')
    expect(cleanBaseUrl('')).toBe('')
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'http://user:pw@host/v1', 'not a url', 'ftp://host/v1']) {
      expect(() => cleanBaseUrl(bad)).toThrow()
    }
  })

  it('answers 400 for a bad address and changes nothing', async () => {
    const t = await boot()
    const { post } = await serve(t)
    expect((await post('/api/muse/keys', { baseUrl: 'http://127.0.0.1:11434/v1', provider: 'local' })).status).toBe(200)
    const bad = await post('/api/muse/keys', { baseUrl: 'http://user:pw@evil.example/v1', preferredModel: 'changed' })
    expect(bad.status).toBe(400)
    const keys = await loadModelKeys(t.vault, t.ctx)
    expect(keys.baseUrl).toBe('http://127.0.0.1:11434/v1')
    expect(keys.preferredModel).toBe('')
  })
})

describe('board ids never carry a path', () => {
  it('refuses a daily id that points outside the vault', async () => {
    const t = await boot()
    await writeFile(join(t.root, 'secret.json'), JSON.stringify({ version: 2, title: 'private', shapes: { a: { id: 'a', type: 'note' } } }))
    expect(await loadCanvas(t.vault, 'daily', '../../../secret', t.ctx)).toBeNull()
    expect(() => canvasFile(t.vault, 'daily', '../../../secret')).toThrow()
    expect(() => canvasFile(t.vault, 'project', '..')).toThrow()
    expect(() => canvasFile(t.vault, 'project', 'a/b')).toThrow()
    expect(() => canvasFile(t.vault, 'project', 'a\\b')).toThrow()
    expect(canvasFile(t.vault, 'daily', '2026-01-02')).toMatch(/canvases[/\\]daily[/\\]2026-01-02\.json$/)

    const { base } = await serve(t)
    const load = await (await fetch(`${base}/api/canvas/load?canvasId=${encodeURIComponent('daily-../../../secret')}`)).json()
    expect(load).toMatchObject({ found: false, snapshot: null })
    const updated = await (await fetch(`${base}/api/canvas/updatedAt?canvasId=${encodeURIComponent('daily-../../../secret')}`)).json()
    expect(updated.found).toBe(false)
  })
})

describe('stored pictures', () => {
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><script>fetch("/api/memory/export")</script></svg>'

  it('serves an SVG so it cannot run script or reach A6 when opened on its own', async () => {
    const t = await boot()
    const { base, post } = await serve(t)
    const upload = await post('/api/images/upload', { fileData: `data:image/svg+xml;base64,${Buffer.from(SVG).toString('base64')}` })
    expect(upload.status).toBe(200)
    expect(upload.json.hash).toBe(hashBytes(Buffer.from(SVG)))

    const res = await fetch(`${base}/a6-asset/${upload.json.hash}`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/svg+xml')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    const csp = res.headers.get('content-security-policy')
    expect(csp).toContain("default-src 'none'")
    expect(csp).toMatch(/(^|; )sandbox(;|$)/)
    expect(await res.text()).toBe(SVG)
    // An older board may name the picture with its extension.
    expect((await fetch(`${base}/a6-asset/${upload.json.hash}.svg`)).status).toBe(200)
  })

  it('serves only files named by their hash', async () => {
    const t = await boot()
    await writeFile(join(t.vault, 'assets', 'evil.svg'), SVG)
    expect(await readAsset(t.vault, 'evil')).toBeNull()
    expect(await readAsset(t.vault, '')).toBeNull()
    const { base, post } = await serve(t)
    expect((await fetch(`${base}/a6-asset/evil`)).status).toBe(404)
    // A made-up type becomes a plain file, not a property of the type table.
    const odd = await post('/api/images/upload', { fileData: 'data:text/plain;base64,aGk=', mimeType: 'constructor' })
    expect(odd.status).toBe(200)
    expect((await fetch(`${base}/a6-asset/${odd.json.hash}`)).headers.get('content-type')).toBe('application/octet-stream')
    // A body that is not text is a 400, not a crash.
    expect((await post('/api/images/upload', { fileData: { a: 1 } })).status).toBe(400)
  })
})

describe('approval before deleting several of the person’s items', () => {
  const shapes = Object.fromEntries(['a', 'b', 'c', 'd'].map((id, i) => [id, { id, type: 'note', x: i * 200, y: 0, w: 160, h: 120, props: { content: id } }]))
  const storeState = { shapes, currentPageId: 'page-1', pages: { 'page-1': { id: 'page-1' } } }

  it('still asks when a delete step claims to be a replacement', () => {
    for (const reason of ['replace-x', 'replace-layout-template', 'replace-staging-tray']) {
      const compiled = compileCanvasProgram({ program: { version: 1, steps: [{ op: 'deleteShapes', ids: ['a', 'b', 'c', 'd'], reason }] }, storeState })
      const summary = summarizeOperations(compiled.operations, storeState)
      expect(summary.counts.delete).toBe(4)
      expect(needsApproval(summary, 'deletes')).toBe(true)
    }
  })

  it('keeps an ordinary reason as written', () => {
    const compiled = compileCanvasProgram({ program: { version: 1, steps: [{ op: 'deleteShapes', ids: ['a'], reason: 'tidy up' }] }, storeState })
    expect(compiled.operations[0].params.params.reason).toBe('tidy up')
  })
})

describe('Help improve A6: what an error line may carry', () => {
  it('takes keys, tokens, emails and quoted text out of a turn error', () => {
    const raw = 'Request failed: Bearer abcdefghijklmnop123456 key sk-or-v1-0123456789abcdef for me@example.com; Board "Q3 layoffs plan" not found; Unexpected token in JSON "the model said something private here"'
    const cleaned = scrubError(raw)
    for (const leak of ['abcdefghijklmnop123456', 'sk-or-v1-0123456789abcdef', 'me@example.com', 'Q3 layoffs plan', 'something private']) {
      expect(cleaned).not.toContain(leak)
    }
    expect(cleaned).toContain('Request failed')
    expect(scrubError(null)).toBeNull()
  })

  it('sends only name-shaped tool names and a short reason word', () => {
    const shared = toSharedTurn({
      v: 1, at: '2026-01-01T00:00:00Z', ok: false, surfaceId: 'project-secret-name',
      error: 'failed with sk-or-v1-0123456789abcdef',
      tools: ['change_board', 'not a tool: board text here', 42, 'web_search'],
      elsewhere: { given: true, reason: 'asked about "private board"', boards: 2, items: 3 },
    })
    expect(shared.tools).toEqual(['change_board', 'web_search'])
    expect(shared.elsewhere.reason).toBe('askedaboutprivateboard')
    expect(shared.error).not.toContain('sk-or-v1')
    expect(JSON.stringify(shared)).not.toContain('secret-name')
  })
})

describe('a6 doctor --gc', () => {
  const picture = (seed) => Buffer.from(`picture ${seed}`)

  it('removes only stored pictures that no file in the vault names', async () => {
    const { doctor } = await import('../src/commands/doctor.js')
    const { putAsset } = await import('../src/vault/assets.js')
    const { saveCanvas } = await import('../src/storage/store.js')
    const t = await boot()
    const used = await putAsset(t.vault, picture('on a board'))
    const avatar = await putAsset(t.vault, picture('avatar'))
    const unindexed = await putAsset(t.vault, picture('board that arrived by sync'))
    const unused = await putAsset(t.vault, picture('unused'))
    await saveCanvas(t.vault, { kind: 'home', id: 'home', snapshot: { shapes: { i: { id: 'i', type: 'image', props: { src: used.href } } } } }, t.ctx)
    await writeFile(join(t.vault, 'memory', 'identity.json'), JSON.stringify({ avatar: avatar.href }))
    // A board file the index has not seen yet.
    await mkdir(join(t.vault, 'canvases', 'projects'), { recursive: true })
    await writeFile(join(t.vault, 'canvases', 'projects', 'synced.json'), JSON.stringify({ version: 2, shapes: { i: { id: 'i', type: 'image', props: { src: unindexed.href } } } }))
    // Not A6's files: a note and a folder someone put in assets/.
    await writeFile(join(t.vault, 'assets', 'my-notes.txt'), 'keep')
    await mkdir(join(t.vault, 'assets', 'originals'))

    const report = await doctor(t.vault, { gc: true }, t.ctx)

    expect(report.gcRemoved).toEqual([`${unused.hash}.png`])
    const left = await readdir(join(t.vault, 'assets'))
    expect(left).toEqual(expect.arrayContaining([`${used.hash}.png`, `${avatar.hash}.png`, `${unindexed.hash}.png`, 'my-notes.txt', 'originals']))
    expect(left).not.toContain(`${unused.hash}.png`)
  })

  it('removes nothing while a board cannot be read', async () => {
    const { doctor } = await import('../src/commands/doctor.js')
    const { putAsset } = await import('../src/vault/assets.js')
    const { saveCanvas } = await import('../src/storage/store.js')
    const t = await boot()
    const unused = await putAsset(t.vault, picture('maybe used by the broken board'))
    const saved = await saveCanvas(t.vault, { kind: 'project', id: 'broken', snapshot: { shapes: {} }, title: 'Broken' }, t.ctx)
    await writeFile(saved.path, '{ not json')

    const report = await doctor(t.vault, { gc: true }, t.ctx)

    expect(report.gcRemoved).toEqual([])
    expect(report.warnings.join(' ')).toMatch(/gc skipped/)
    expect(await readdir(join(t.vault, 'assets'))).toContain(`${unused.hash}.png`)
  })
})
