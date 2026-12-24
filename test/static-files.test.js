import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { initVault } from '../src/commands/init.js'
import { contentTypeFor, resolveStaticFile } from '../src/runtime/static-files.js'
import { startServer } from '../src/runtime/serve.js'
import { packageInfo } from '../src/lib/package-info.js'
import { tempCtx } from './helpers.js'

describe('static UI serve', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  it('maps SPA routes to index.html and rejects path traversal', async () => {
    const t = await tempCtx()
    clean.push(() => rm(t.root, { recursive: true, force: true }))
    const staticRoot = join(t.root, 'ui')
    await mkdir(join(staticRoot, 'assets'), { recursive: true })
    await writeFile(join(staticRoot, 'index.html'), '<!doctype html><title>A6</title>')
    await writeFile(join(staticRoot, 'assets', 'app.js'), 'window.A6=1')

    expect(resolveStaticFile(staticRoot, '/home')).toBe(join(staticRoot, 'index.html'))
    expect(resolveStaticFile(staticRoot, '/assets/app.js')).toBe(join(staticRoot, 'assets', 'app.js'))
    expect(resolveStaticFile(staticRoot, '/../secrets.toml')).toBe(null)
  })

  it('serves the packaged UI and keeps /health on the same origin', async () => {
    const t = await tempCtx()
    clean.push(() => rm(t.root, { recursive: true, force: true }))
    await initVault(t.vault, t.ctx)
    const staticRoot = join(t.root, 'ui')
    await mkdir(staticRoot, { recursive: true })
    await writeFile(join(staticRoot, 'index.html'), '<!doctype html><html><body>A6 home</body></html>')
    const started = await startServer(t.vault, {
      ...t.ctx,
      port: 0,
      staticRoot,
    })
    clean.push(() => started.close())

    const home = await fetch(`http://127.0.0.1:${started.port}/home`)
    expect(home.status).toBe(200)
    expect(await home.text()).toContain('A6 home')
    expect(home.headers.get('content-type')).toMatch(/text\/html/)

    const health = await fetch(`http://127.0.0.1:${started.port}/health`).then((r) => r.json())
    expect(health.ok).toBe(true)
    expect(health.version).toBe(packageInfo().version)
    expect(health.vault).toBe(t.vault)
  })

  // The packaged Mac app serves the built UI from here. A browser runs a module
  // script or a module worker only when it is served as JavaScript, so a file
  // type this table does not know breaks that feature in the app and nowhere else
  // (PDF import: the worker is built as .mjs).
  it('serves a built module worker as JavaScript', async () => {
    const t = await tempCtx()
    clean.push(() => rm(t.root, { recursive: true, force: true }))
    await initVault(t.vault, t.ctx)
    const staticRoot = join(t.root, 'ui')
    await mkdir(join(staticRoot, 'assets'), { recursive: true })
    await writeFile(join(staticRoot, 'index.html'), '<!doctype html><title>A6</title>')
    await writeFile(join(staticRoot, 'assets', 'pdf.worker.min-abc123.mjs'), 'export {}')
    const started = await startServer(t.vault, { ...t.ctx, port: 0, staticRoot })
    clean.push(() => started.close())

    const worker = await fetch(`http://127.0.0.1:${started.port}/assets/pdf.worker.min-abc123.mjs`)
    expect(worker.status).toBe(200)
    expect(worker.headers.get('content-type')).toMatch(/^text\/javascript/)
    expect(await worker.text()).toBe('export {}')
  })

  it('knows the type of every file the UI asks the build to emit by URL', async () => {
    const source = await readFile(new URL('../src/utils/pdfToImages.js', import.meta.url), 'utf8')
    const byUrl = [...source.matchAll(/import\(\s*'([^']+)\?url'/g)].map((match) => match[1])
    expect(byUrl.length).toBeGreaterThan(0)
    for (const file of byUrl) expect(contentTypeFor(file), file).not.toBe('application/octet-stream')
    expect(contentTypeFor('x.mjs')).toMatch(/^text\/javascript/)
  })
})
