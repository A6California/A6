import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.js'
import { initVault } from '../src/commands/init.js'
import { deleteAppDataSqlite, doctor } from '../src/commands/doctor.js'
import { memoryExport, memoryLs, memoryRm } from '../src/commands/memory.js'
import { appendMemory } from '../src/vault/memory.js'
import { DataUrlRejectedError, migrateDocument } from '../src/vault/documents.js'
import { saveAsset, saveCanvas, loadCanvas, rebuildIndex, openIndex, listCanvases } from '../src/storage/store.js'
import { searchMemoryFts } from '../src/index/db.js'
import { enqueuePending, replayPending } from '../src/runtime/pending.js'
import { appDataPaths } from '../src/lib/paths.js'
import { detectSyncFolder, readSyncFolderWarning } from '../src/lib/sync-folder.js'
import { sampleDocument, tempCtx } from './helpers.js'

const execFileP = promisify(execFile)

const io = (cwd, env) => {
  let out = ''
  let err = ''
  return {
    cwd,
    env,
    stdout: { write: (s) => { out += s } },
    stderr: { write: (s) => { err += s } },
    read: () => ({ out, err }),
  }
}

describe('a6 init + doctor rebuild', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((p) => rm(p, { recursive: true, force: true })))
  })

  it('creates a vault with no sqlite inside it', async () => {
    const t = await tempCtx()
    clean.push(t.root)
    const result = await initVault(t.vault, t.ctx)
    expect(existsSync(join(t.vault, '.a6', 'config.toml'))).toBe(true)
    expect(existsSync(join(t.vault, 'memory', 'facts.jsonl'))).toBe(true)
    expect(existsSync(join(t.vault, 'a6.sqlite'))).toBe(false)
    expect(result.appData).toContain(t.env.A6_APPDATA)
  })

  it('zip-equivalent: delete sqlite, doctor --rebuild restores canvases and memory', async () => {
    const t = await tempCtx()
    clean.push(t.root)
    await initVault(t.vault, t.ctx)
    await saveCanvas(t.vault, {
      kind: 'daily',
      id: '2026-09-05',
      snapshot: sampleDocument({
        shapes: { n1: { id: 'n1', type: 'note', props: { text: 'hello' } } },
      }),
      title: 'Friday',
    }, t.ctx)
    await appendMemory(t.vault, 'facts', { id: 'fact-1', text: 'Espen likes grid refs' })
    await rebuildIndex(t.vault, t.ctx)

    await deleteAppDataSqlite(t.vault, t.ctx)
    expect(existsSync(appDataPaths(t.vault, t.env, 'linux').sqlite)).toBe(false)

    const report = await doctor(t.vault, { rebuild: true }, t.ctx)
    expect(report.rebuilt).toBe(true)
    expect(report.errors).toEqual([])

    const loaded = await loadCanvas(t.vault, 'daily', '2026-09-05', t.ctx)
    expect(loaded.document.shapes.n1.props.text).toBe('hello')
    const memory = await memoryLs(t.vault, 'facts', t.ctx)
    expect(memory.some((row) => row.id === 'fact-1')).toBe(true)
    const db = openIndex(t.vault, t.env, 'linux')
    expect(listCanvases(db).length).toBe(1)
    expect(listCanvases(db)[0].rev).toBe(loaded.rev)
    expect(searchMemoryFts(db, 'grid').length).toBeGreaterThan(0)
    db.close()
  })

  it('archived vault rebuilds canvases and memory on a new machine via a6 doctor --rebuild', async () => {
    const t = await tempCtx()
    clean.push(t.root)
    await initVault(t.vault, t.ctx)
    const asset = await saveAsset(t.vault, Buffer.from('fake-png-bytes'), 'image/png', t.ctx)
    await saveCanvas(t.vault, {
      kind: 'daily',
      id: '2026-09-05',
      snapshot: sampleDocument({
        shapes: {
          n1: { id: 'n1', type: 'note', props: { text: 'hello' } },
          img: { id: 'img', type: 'image', props: { src: asset.href } },
        },
      }),
      title: 'Friday',
    }, t.ctx)
    await appendMemory(t.vault, 'facts', { id: 'fact-1', text: 'Espen likes grid refs' })
    await appendMemory(t.vault, 'episodes', { id: 'ep-1', text: 'Talked through E-6' })

    const archive = join(t.root, 'vault.tgz')
    await execFileP('tar', ['-czf', archive, '-C', t.vault, '.'])

    const machine = await tempCtx()
    clean.push(machine.root)
    await mkdir(machine.vault, { recursive: true })
    await execFileP('tar', ['-xzf', archive, '-C', machine.vault])
    expect(existsSync(appDataPaths(machine.vault, machine.env, 'linux').sqlite)).toBe(false)

    const rebuildIo = io(machine.root, machine.env)
    expect(await runCli(['doctor', '--rebuild', '--vault', machine.vault], rebuildIo)).toBe(0)
    const report = JSON.parse(rebuildIo.read().out)
    expect(report.rebuilt).toBe(true)
    expect(report.errors).toEqual([])

    const loaded = await loadCanvas(machine.vault, 'daily', '2026-09-05', machine.ctx)
    expect(loaded.document.shapes.n1.props.text).toBe('hello')
    expect(loaded.document.shapes.img.props.src).toBe(asset.href)
    const memory = await memoryLs(machine.vault, undefined, machine.ctx)
    expect(memory.some((row) => row.id === 'fact-1')).toBe(true)
    expect(memory.some((row) => row.id === 'ep-1')).toBe(true)
    const db = openIndex(machine.vault, machine.env, 'linux')
    expect(searchMemoryFts(db, 'grid').length).toBeGreaterThan(0)
    db.close()
  })

  it('skips a corrupt canvas and keeps the rest on rebuild', async () => {
    const t = await tempCtx()
    clean.push(t.root)
    await initVault(t.vault, t.ctx)
    await saveCanvas(t.vault, {
      kind: 'home',
      id: 'home',
      snapshot: sampleDocument({ shapes: { n: { id: 'n', type: 'note', props: { text: 'ok' } } } }),
    }, t.ctx)
    await writeFile(join(t.vault, 'canvases', 'daily', '2026-01-01.json'), '{not-json')
    const rebuilt = await rebuildIndex(t.vault, t.ctx)
    expect(rebuilt.errors.some((e) => e.includes('2026-01-01'))).toBe(true)
    expect(rebuilt.canvases.some((c) => c.id === 'home')).toBe(true)
  })
})

describe('write path', () => {
  it('writes the vault file before the sqlite row (crash mid-write)', async () => {
    const t = await tempCtx()
    await initVault(t.vault, t.ctx)
    const file = join(t.vault, 'canvases', 'home.json')
    await writeFile(file, JSON.stringify(sampleDocument({
      shapes: { a: { id: 'a', type: 'note', props: { text: 'on disk' } } },
    }), null, 2))
    // no sqlite upsert — simulate crash after file, before index
    const report = await doctor(t.vault, { rebuild: true }, t.ctx)
    expect(report.rebuilt).toBe(true)
    const loaded = await loadCanvas(t.vault, 'home', 'home', t.ctx)
    expect(loaded.document.shapes.a.props.text).toBe('on disk')
    await rm(t.root, { recursive: true, force: true })
  })

  it('rejects data: src on save', async () => {
    const t = await tempCtx()
    await initVault(t.vault, t.ctx)
    await expect(saveCanvas(t.vault, {
      kind: 'home',
      id: 'home',
      snapshot: sampleDocument({
        shapes: { img: { id: 'img', type: 'image', props: { src: 'data:image/png;base64,aaaa' } } },
      }),
    }, t.ctx)).rejects.toBeInstanceOf(DataUrlRejectedError)
    await rm(t.root, { recursive: true, force: true })
  })

  it('migrates snapshot version 1 and drops camera from the document', async () => {
    const { document, view, migrated } = migrateDocument({
      version: 1,
      shapes: { n: { id: 'n', type: 'note', props: { text: 'x' } } },
      pages: { 'page-1': { id: 'page-1', name: 'Idea', index: 0 } },
      currentPageId: 'page-1',
      camera: { x: 10, y: 20, z: 2 },
    })
    expect(migrated).toBe(true)
    expect(document.version).toBe(2)
    expect(document.camera).toBeUndefined()
    expect(document.currentPageId).toBe('page-1')
    expect(view.camera.z).toBe(2)
  })

  it('reuses a hashed image', async () => {
    const t = await tempCtx()
    await initVault(t.vault, t.ctx)
    const bytes = Buffer.from('fake-png-bytes')
    const first = await saveAsset(t.vault, bytes, 'image/png', t.ctx)
    const second = await saveAsset(t.vault, bytes, 'image/png', t.ctx)
    expect(first.hash).toBe(second.hash)
    expect(first.href).toMatch(/^a6-asset:\/\//)
    expect(second.reused).toBe(true)
    await rm(t.root, { recursive: true, force: true })
  })

  it('replays pending writes after runtime-down', async () => {
    const t = await tempCtx()
    await initVault(t.vault, t.ctx)
    await enqueuePending(t.vault, {
      pendingId: 'p1',
      kind: 'project',
      id: 'riverlight',
      snapshot: sampleDocument({
        shapes: { n: { id: 'n', type: 'note', props: { text: 'offline' } } },
      }),
    }, t.ctx)
    expect(await loadCanvas(t.vault, 'project', 'riverlight', t.ctx)).toBeNull()
    const replayed = await replayPending(t.vault, t.ctx)
    expect(replayed.replayed).toEqual(['p1'])
    const loaded = await loadCanvas(t.vault, 'project', 'Riverlight', t.ctx)
    expect(loaded.document.shapes.n.props.text).toBe('offline')
    await rm(t.root, { recursive: true, force: true })
  })
})

describe('memory CLI', () => {
  it('lists, exports, and deletes vault memory', async () => {
    const t = await tempCtx()
    await initVault(t.vault, t.ctx)
    await appendMemory(t.vault, 'facts', { id: 'f1', text: 'keep' })
    await appendMemory(t.vault, 'episodes', { id: 'e1', text: 'session' })
    expect((await memoryLs(t.vault)).length).toBeGreaterThanOrEqual(2)
    const dumped = await memoryExport(t.vault)
    expect(dumped.facts.some((r) => r.id === 'f1')).toBe(true)
    expect(await memoryRm(t.vault, 'f1', t.ctx)).toBe(1)
    expect((await memoryLs(t.vault, 'facts')).some((r) => r.id === 'f1')).toBe(false)
    await rm(t.root, { recursive: true, force: true })
  })

  it('lists, exports, and deletes via runCli', async () => {
    const t = await tempCtx()
    await initVault(t.vault, t.ctx)
    await appendMemory(t.vault, 'facts', { id: 'cli-1', text: 'from argv' })
    const lsIo = io(t.root, t.env)
    expect(await runCli(['memory', 'ls', '--kind', 'facts', '--vault', t.vault], lsIo)).toBe(0)
    expect(JSON.parse(lsIo.read().out).some((row) => row.id === 'cli-1')).toBe(true)
    const exportIo = io(t.root, t.env)
    expect(await runCli(['memory', 'export', '--vault', t.vault], exportIo)).toBe(0)
    expect(JSON.parse(exportIo.read().out).facts.some((row) => row.id === 'cli-1')).toBe(true)
    const rmIo = io(t.root, t.env)
    expect(await runCli(['memory', 'rm', 'cli-1', '--vault', t.vault], rmIo)).toBe(0)
    expect(rmIo.read().out).toContain('removed 1')
    await rm(t.root, { recursive: true, force: true })
  })
})

describe('cli smoke', () => {
  it('prints help and inits via argv', async () => {
    const t = await tempCtx()
    const helpIo = io(t.root, t.env)
    expect(await runCli(['help'], helpIo)).toBe(0)
    expect(helpIo.read().out).toContain('a6 init')
    expect(helpIo.read().out).toContain('Node 22')
    expect(helpIo.read().out).toContain('open Home')
    expect(helpIo.read().out).toContain('A6_PORT')
    const initIo = io(t.root, t.env)
    expect(await runCli(['init', t.vault], initIo)).toBe(0)
    expect(initIo.read().out).toContain(`Next: a6 serve --vault ${t.vault}`)
    expect(existsSync(join(t.vault, '.a6', 'README.md'))).toBe(true)
    expect(await readFile(join(t.vault, '.a6', 'README.md'), 'utf8')).toContain('npx a6 serve --vault .')
    await rm(t.root, { recursive: true, force: true })
  })

  it('refuses Node older than 22', async () => {
    const t = await tempCtx()
    const helpIo = io(t.root, { ...t.env, A6_NODE_VERSION: '20.19.0' })
    expect(await runCli(['help'], helpIo)).toBe(1)
    expect(helpIo.read().err).toContain('Node 22')
    await rm(t.root, { recursive: true, force: true })
  })

  it('explains when the serve port is already taken', async () => {
    const { createServer } = await import('node:http')
    const t = await tempCtx()
    const blocker = createServer()
    await new Promise((resolve, reject) => {
      blocker.listen(0, '127.0.0.1', (error) => (error ? reject(error) : resolve()))
    })
    const port = String(blocker.address().port)
    const serveIo = io(t.root, {
      ...t.env,
      A6_PORT: port,
      A6_SERVE_EXIT: '1',
      A6_NO_BROWSER: '1',
    })
    expect(await runCli(['serve', '--vault', t.vault], serveIo)).toBe(1)
    expect(serveIo.read().err).toMatch(/already in use/)
    expect(serveIo.read().err).toContain('leftover A6 serve')
    expect(serveIo.read().err).toContain(port)
    await new Promise((resolve) => blocker.close(resolve))
    await rm(t.root, { recursive: true, force: true })
  })

  it('opens the existing tab when another A6 is already listening', async () => {
    const { createServer } = await import('node:http')
    const t = await tempCtx()
    const existing = createServer((req, res) => {
      if (req.url === '/health' || req.url === '/api/health') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true }))
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise((resolve, reject) => {
      existing.listen(0, '127.0.0.1', (error) => (error ? reject(error) : resolve()))
    })
    const port = String(existing.address().port)
    const serveIo = io(t.root, {
      ...t.env,
      A6_PORT: port,
      A6_SERVE_EXIT: '1',
      A6_NO_BROWSER: '1',
    })
    expect(await runCli(['serve', '--vault', t.vault], serveIo)).toBe(0)
    expect(serveIo.read().out).toMatch(/already listening/)
    expect(serveIo.read().out).toMatch(/listening on http:\/\/127\.0\.0\.1:\d+\/\./)
    await new Promise((resolve) => existing.close(resolve))
    await rm(t.root, { recursive: true, force: true })
  })
})

describe('sync folder warning', () => {
  it('detects dropbox and icloud paths', () => {
    expect(detectSyncFolder('/Users/x/Dropbox/A6')).toBe('dropbox')
    expect(detectSyncFolder('/Users/x/Library/Mobile Documents/com~apple~CloudDocs/A6')).toBe('icloud')
    expect(detectSyncFolder('/Users/x/OneDrive/A6')).toBe('onedrive')
    expect(detectSyncFolder('/Users/x/Google Drive/A6')).toBe('google-drive')
    expect(detectSyncFolder('/home/x/Documents/A6')).toBeNull()
  })

  it('recognizes provider roots and account folders without guessing from Desktop or Documents', () => {
    expect(detectSyncFolder('/Users/x/Dropbox')).toBe('dropbox')
    expect(detectSyncFolder('/Users/x/Library/CloudStorage/Dropbox-Personal/A6')).toBe('dropbox')
    expect(detectSyncFolder('/Users/x/Library/CloudStorage/GoogleDrive-me@example.com/My Drive/A6')).toBe('google-drive')
    expect(detectSyncFolder('/Users/x/Library/CloudStorage/OneDrive-Team/A6')).toBe('onedrive')
    expect(detectSyncFolder('C:\\Users\\x\\OneDrive - Team\\A6')).toBe('onedrive')
    expect(detectSyncFolder('/Users/x/iCloud Drive/Documents/A6')).toBe('icloud')
    for (const folder of ['Documents', 'Desktop', 'Dropbox-backup', 'OneDrive-old', 'iCloud Drive archive']) {
      expect(detectSyncFolder(`/Users/x/${folder}/A6`)).toBeNull()
    }
  })

  it('only recognizes a reverse iCloud link when the local folder is the same directory', async () => {
    const t = await tempCtx()
    try {
      const ctx = { ...t.ctx, platform: 'darwin' }
      const cloud = join(t.root, 'Library', 'Mobile Documents', 'com~apple~CloudDocs')
      await mkdir(join(cloud, 'Documents'), { recursive: true })
      await mkdir(join(t.root, 'Documents', 'A6'), { recursive: true })
      await mkdir(join(t.root, 'Desktop', 'A6'), { recursive: true })
      await symlink(join(t.root, 'Desktop'), join(cloud, 'Desktop'), 'junction')
      expect(await readSyncFolderWarning(join(t.root, 'Desktop', 'A6'), ctx)).toContain('iCloud Drive')
      expect(await readSyncFolderWarning(join(t.root, 'Documents', 'A6'), ctx)).toBeNull()
    } finally {
      await rm(t.root, { recursive: true, force: true })
    }
  })

  it('follows an alias into a reverse-mirrored Documents folder', async () => {
    const t = await tempCtx()
    try {
      const ctx = { ...t.ctx, platform: 'darwin' }
      const cloud = join(t.root, 'Library', 'Mobile Documents', 'com~apple~CloudDocs')
      await mkdir(cloud, { recursive: true })
      await mkdir(join(t.root, 'Documents', 'A6'), { recursive: true })
      await symlink(join(t.root, 'Documents', 'A6'), join(t.root, 'A6-alias'), 'junction')
      expect(await readSyncFolderWarning(join(t.root, 'A6-alias'), ctx)).toBeNull()
      await symlink(join(t.root, 'Documents'), join(cloud, 'Documents'), 'junction')
      expect(await readSyncFolderWarning(join(t.root, 'A6-alias'), ctx)).toContain('iCloud Drive')
    } finally {
      await rm(t.root, { recursive: true, force: true })
    }
  })

  it('surfaces the warning from doctor()', async () => {
    const t = await tempCtx()
    const vault = join(t.root, 'Dropbox', 'A6')
    await initVault(vault, t.ctx)
    const report = await doctor(vault, {}, t.ctx)
    expect(report.warnings.some((w) => /dropbox/i.test(w))).toBe(true)
    await rm(t.root, { recursive: true, force: true })
  })
})
