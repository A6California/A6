import { afterEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { rm, symlink } from 'node:fs/promises'
import { initVault } from '../src/commands/init.js'
import { handleApi } from '../src/runtime/http.js'
import { startServer } from '../src/runtime/serve.js'
import { sampleDocument, tempCtx } from './helpers.js'

async function jsonReq(port, method, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { json = { raw: text } }
  return { status: res.status, json }
}

describe('local canvas HTTP API', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  it('warns about synced vaults on both health routes, including a Documents link into iCloud', async () => {
    const t = await tempCtx()
    clean.push(() => rm(t.root, { recursive: true, force: true }))
    const cloud = join(t.root, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'Documents')
    await initVault(join(cloud, 'A6'), t.ctx)
    await symlink(cloud, join(t.root, 'Documents'), 'junction')
    for (const [vault, provider] of [
      [join(t.root, 'Dropbox', 'A6'), 'Dropbox'],
      [join(t.root, 'Documents', 'A6'), 'iCloud Drive'],
    ]) {
      await initVault(vault, t.ctx)
      for (const url of ['/health', '/api/health']) {
        const res = { writeHead(status) { this.status = status }, end(body) { this.json = JSON.parse(body) } }
        await handleApi({ method: 'GET', url, headers: {} }, res, vault, t.ctx)
        expect(res.status).toBe(200)
        expect(res.json.syncFolderWarning).toContain(provider)
        expect(res.json.syncFolderWarning).toContain('conflicting copies')
        expect(res.json.syncFolderWarning).toContain('Wait for sync to finish')
      }
    }
  })

  it('saves and loads a vault canvas, then 409s on a stale rev', async () => {
    const t = await tempCtx()
    clean.push(() => rm(t.root, { recursive: true, force: true }))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0 })
    clean.push(() => started.close())
    const port = started.port

    const snapshot = sampleDocument({
      shapes: { n1: { id: 'n1', type: 'note', props: { content: 'hello vault' } } },
    })
    const saved = await jsonReq(port, 'POST', '/api/canvas/save', {
      canvasId: 'home',
      snapshot,
    })
    expect(saved.status).toBe(200)
    expect(saved.json.ok).toBe(true)
    expect(Number(saved.json.rev)).toBeGreaterThan(0)

    const loaded = await jsonReq(port, 'GET', `/api/canvas/load?canvasId=home`)
    expect(loaded.status).toBe(200)
    expect(loaded.json.found).toBe(true)
    expect(loaded.json.snapshot.shapes.n1.props.content).toBe('hello vault')
    expect(loaded.json.updatedAt).toBe(String(saved.json.rev))

    const stale = await jsonReq(port, 'POST', '/api/canvas/save', {
      canvasId: 'home',
      snapshot: sampleDocument({
        shapes: { n1: { id: 'n1', type: 'note', props: { content: 'stale tab' } } },
      }),
      baseUpdatedAt: '0',
    })
    expect(stale.status).toBe(409)
    expect(stale.json.error).toBe('stale')

    const next = await jsonReq(port, 'POST', '/api/canvas/save', {
      canvasId: 'home',
      snapshot: sampleDocument({
        shapes: { n1: { id: 'n1', type: 'note', props: { content: 'second save' } } },
      }),
      baseUpdatedAt: saved.json.updatedAt,
    })
    expect(next.status).toBe(200)
    expect(Number(next.json.rev)).toBe(Number(saved.json.rev) + 1)

    const blind = await jsonReq(port, 'POST', '/api/canvas/save', {
      canvasId: 'home',
      snapshot: sampleDocument({
        shapes: { n1: { id: 'n1', type: 'note', props: { content: 'blind overwrite' } } },
      }),
    })
    expect(blind.status).toBe(409)
  })

  it('lets an open canvas keep saving after a rename or star, but still 409s on a real edit elsewhere', async () => {
    const t = await tempCtx()
    clean.push(() => rm(t.root, { recursive: true, force: true }))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0 })
    clean.push(() => started.close())
    const port = started.port
    const note = (content) => sampleDocument({ shapes: { n1: { id: 'n1', type: 'note', props: { content } } } })

    const created = await jsonReq(port, 'POST', '/api/canvas/create', { title: 'Swatches' })
    const canvasId = created.json.canvasId
    const opened = await jsonReq(port, 'GET', `/api/canvas/load?canvasId=${canvasId}`)
    let base = opened.json.updatedAt

    // The open tab saves an edit.
    const first = await jsonReq(port, 'POST', '/api/canvas/save', { canvasId, snapshot: note('lavender'), baseUpdatedAt: base })
    expect(first.status).toBe(200)
    base = first.json.updatedAt

    // The sidebar renames and stars the same board.
    expect((await jsonReq(port, 'POST', '/api/canvas/rename', { canvasId, title: 'Palette' })).status).toBe(200)
    expect((await jsonReq(port, 'POST', '/api/canvas/patch', { id: created.json.id, starred: true })).status).toBe(200)
    expect((await jsonReq(port, 'GET', `/api/canvas/updatedAt?canvasId=${canvasId}`)).json.updatedAt).toBe(base)

    // The open tab's next save is not a conflict, and the rename and star survive it.
    const second = await jsonReq(port, 'POST', '/api/canvas/save', { canvasId, snapshot: note('periwinkle'), baseUpdatedAt: base })
    expect(second.status).toBe(200)
    const after = await jsonReq(port, 'GET', `/api/canvas/load?canvasId=${canvasId}`)
    expect(after.json.snapshot.shapes.n1.props.content).toBe('periwinkle')
    expect(after.json.snapshot.title).toBe('Palette')
    expect(after.json.snapshot.starred).toBe(true)

    // A real edit from somewhere else still blocks the stale tab.
    const elsewhere = await jsonReq(port, 'POST', '/api/canvas/save', { canvasId, snapshot: note('from another window'), baseUpdatedAt: second.json.updatedAt })
    expect(elsewhere.status).toBe(200)
    const stale = await jsonReq(port, 'POST', '/api/canvas/save', { canvasId, snapshot: note('stale tab'), baseUpdatedAt: second.json.updatedAt })
    expect(stale.status).toBe(409)
  })

  it('never rolls back shapes when a rename races a content save', async () => {
    const t = await tempCtx()
    clean.push(() => rm(t.root, { recursive: true, force: true }))
    await initVault(t.vault, t.ctx)
    const { saveCanvas, loadCanvas, renameBoard } = await import('../src/storage/store.js')
    const doc = (content) => sampleDocument({ shapes: { n1: { id: 'n1', type: 'note', props: { content } } } })
    await saveCanvas(t.vault, { kind: 'project', id: 'race', snapshot: doc('v1'), expectedRev: null }, t.ctx)
    const loaded = await loadCanvas(t.vault, 'project', 'race', t.ctx)
    await saveCanvas(t.vault, { kind: 'project', id: 'race', snapshot: doc('v2'), expectedRev: loaded.contentRev }, t.ctx)
    await renameBoard(t.vault, { kind: 'project', id: 'race', title: 'Renamed' }, t.ctx)
    const final = await loadCanvas(t.vault, 'project', 'race', t.ctx)
    expect(final.document.shapes.n1.props.content).toBe('v2')
    expect(final.document.title).toBe('Renamed')
    expect(final.rev).toBe(final.contentRev + 1)
  })

  it('materializes data URLs to a6-asset hrefs and serves the bytes', async () => {
    const t = await tempCtx()
    clean.push(() => rm(t.root, { recursive: true, force: true }))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0 })
    clean.push(() => started.close())
    const port = started.port

    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const uploaded = await jsonReq(port, 'POST', '/api/images/upload', {
      fileData: png,
      mimeType: 'image/png',
    })
    expect(uploaded.status).toBe(200)
    expect(uploaded.json.hash).toMatch(/^[a-f0-9]{64}$/)

    const asset = await fetch(`http://127.0.0.1:${port}/a6-asset/${uploaded.json.hash}`)
    expect(asset.status).toBe(200)
    expect((await asset.arrayBuffer()).byteLength).toBeGreaterThan(0)
  })

  it('lists vault boards and creates a project canvas', async () => {
    const t = await tempCtx()
    clean.push(() => rm(t.root, { recursive: true, force: true }))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0 })
    clean.push(() => started.close())
    const port = started.port

    await jsonReq(port, 'POST', '/api/canvas/save', {
      canvasId: 'home',
      snapshot: sampleDocument({ title: 'Home', shapes: { n1: { id: 'n1', type: 'note', x: 0, y: 0, props: { content: 'Pricing scan' } } } }),
    })
    const created = await jsonReq(port, 'POST', '/api/canvas/create', { title: 'Ideas' })
    expect(created.status).toBe(200)
    expect(created.json.ok).toBe(true)
    expect(created.json.kind).toBe('project')
    expect(created.json.href).toMatch(/^\/project\//)
    expect(created.json.canvasId).toMatch(/^project-/)

    const listed = await jsonReq(port, 'GET', '/api/canvas/list')
    expect(listed.status).toBe(200)
    // The Inbox is listed once something is on it (home-desk.test.js: an empty one is not).
    expect(listed.json.canvases.some((row) => row.canvasId === 'home')).toBe(true)
    expect(listed.json.boards.some((row) => row.kind === 'project' && row.title === 'Ideas')).toBe(true)
    // Recent in the sidebar sorts by the board file's own edit time.
    expect(listed.json.boards.find((row) => row.title === 'Ideas').editedAt).toBeGreaterThan(Date.now() - 60_000)

    const index = await jsonReq(port, 'GET', '/api/boards/index')
    expect(index.status).toBe(200)
    expect(index.json.boards.some((row) => row.title === 'Ideas' && Array.isArray(row.lines) && !('shapes' in row))).toBe(true)

    // Listing boards must not rewrite a Home board already titled "Home": the
    // rewrite raced Home saves and failed the list, emptying the sidebar.
    const homeRev = listed.json.boards.find((row) => row.kind === 'home').rev
    const relisted = await jsonReq(port, 'GET', '/api/canvas/list')
    expect(relisted.json.boards.find((row) => row.kind === 'home').rev).toBe(homeRev)

    const renamed = await jsonReq(port, 'POST', '/api/canvas/rename', {
      canvasId: created.json.canvasId,
      title: 'Kerning',
    })
    expect(renamed.status).toBe(200)
    expect(renamed.json.title).toBe('Kerning')
    expect(renamed.json.canvasId).toBe(created.json.canvasId)

    const afterRename = await jsonReq(port, 'GET', '/api/canvas/list')
    expect(afterRename.json.boards.some((row) => row.kind === 'project' && row.title === 'Kerning')).toBe(true)
    expect(afterRename.json.boards.some((row) => row.title === 'Ideas')).toBe(false)
    expect(afterRename.json.boards.some((row) => row.kind === 'home' && row.title === 'Home')).toBe(true)

    const homeRename = await jsonReq(port, 'POST', '/api/canvas/rename', {
      canvasId: 'home',
      title: 'Studio board',
    })
    expect(homeRename.status).toBe(200)
    expect(homeRename.json.title).toBe('Studio board')

    const pinned = await jsonReq(port, 'POST', '/api/canvas/patch', {
      canvasId: created.json.canvasId,
      starred: true,
    })
    expect(pinned.status).toBe(200)
    expect(pinned.json.starred).toBe(true)

    const archived = await jsonReq(port, 'POST', '/api/canvas/patch', {
      canvasId: created.json.canvasId,
      archived: true,
    })
    expect(archived.status).toBe(200)
    expect(archived.json.archived).toBe(true)

    const profile = await jsonReq(port, 'POST', '/api/profile', { name: 'Espen' })
    expect(profile.status).toBe(200)
    expect(profile.json.name).toBe('Espen')
    const loadedProfile = await jsonReq(port, 'GET', '/api/profile')
    expect(loadedProfile.json.name).toBe('Espen')
  })

  it('stamps a creation time on new boards and keeps it through edits', async () => {
    const t = await tempCtx()
    clean.push(() => rm(t.root, { recursive: true, force: true }))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0 })
    clean.push(() => started.close())
    const port = started.port

    const first = await jsonReq(port, 'POST', '/api/canvas/create', { title: 'Zebra' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    const second = await jsonReq(port, 'POST', '/api/canvas/create', { title: 'Apple' })
    expect(Number.isFinite(first.json.createdAt)).toBe(true)
    expect(second.json.createdAt).toBeGreaterThan(first.json.createdAt)

    await jsonReq(port, 'POST', '/api/canvas/rename', { canvasId: first.json.canvasId, title: 'Zebra 2' })
    const listed = await jsonReq(port, 'GET', '/api/canvas/list')
    const row = listed.json.boards.find((board) => board.canvasId === first.json.canvasId)
    expect(row.createdAt).toBe(first.json.createdAt)
  })

  it('renames the home board on a fresh vault before home.json exists and keeps the title on first save', async () => {
    const t = await tempCtx()
    clean.push(() => rm(t.root, { recursive: true, force: true }))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0 })
    clean.push(() => started.close())
    const port = started.port

    // Fresh vault has no canvases/home.json yet.
    const before = await jsonReq(port, 'GET', '/api/canvas/load?canvasId=home')
    expect(before.status).toBe(200)
    expect(before.json.found).toBe(false)

    // Renaming Inbox on a fresh vault initializes home.json and returns 200.
    const renamed = await jsonReq(port, 'POST', '/api/canvas/rename', {
      canvasId: 'home',
      title: 'Studio Inbox',
    })
    expect(renamed.status).toBe(200)
    expect(renamed.json.ok).toBe(true)
    expect(renamed.json.id).toBe('home')
    expect(renamed.json.kind).toBe('home')
    expect(renamed.json.title).toBe('Studio Inbox')
    expect(renamed.json.rev).toBe(1)

    const afterRename = await jsonReq(port, 'GET', '/api/canvas/load?canvasId=home')
    expect(afterRename.status).toBe(200)
    expect(afterRename.json.found).toBe(true)
    expect(afterRename.json.snapshot.title).toBe('Studio Inbox')

    // An already-open tab that saw found=false (no baseUpdatedAt) can still save its first content edit.
    const firstSave = await jsonReq(port, 'POST', '/api/canvas/save', {
      canvasId: 'home',
      snapshot: sampleDocument({
        shapes: { n1: { id: 'n1', type: 'note', props: { content: 'first note' } } },
      }),
    })
    expect(firstSave.status).toBe(200)
    const afterSave = await jsonReq(port, 'GET', '/api/canvas/load?canvasId=home')
    expect(afterSave.json.snapshot.title).toBe('Studio Inbox')
    expect(afterSave.json.snapshot.shapes.n1.props.content).toBe('first note')

    // Missing project boards still return 404.
    const missingProject = await jsonReq(port, 'POST', '/api/canvas/rename', {
      canvasId: 'project-does-not-exist',
      title: 'Nope',
    })
    expect(missingProject.status).toBe(404)
  })

  it('rejects a describe-image request without an image payload', async () => {
    const t = await tempCtx()
    clean.push(() => rm(t.root, { recursive: true, force: true }))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0 })
    clean.push(() => started.close())
    const missing = await jsonReq(started.port, 'POST', '/api/canvas/describe-image', { mode: 'caption' })
    expect(missing.status).toBe(400)
    expect(missing.json.error).toMatch(/data:image/)
  })

  it('serves health, 404s unknown or mismatched /api/* routes, and returns false outside /api/', async () => {
    const t = await tempCtx()
    clean.push(() => rm(t.root, { recursive: true, force: true }))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, jobRunner: false, port: 0 })
    clean.push(() => started.close())

    for (const path of ['/health', '/api/health']) {
      const res = await jsonReq(started.port, 'GET', path)
      expect(res.status).toBe(200)
      expect(res.json.ok).toBe(true)
      expect(res.json.vault).toBe(t.vault)
      expect(res.json.syncFolderWarning).toBeNull()
      expect(typeof res.json.version).toBe('string')
    }

    for (const [method, path] of [
      ['GET', '/api/does-not-exist'],
      ['DELETE', '/api/profile'],
      ['DELETE', '/api/canvas/defaults'],
      ['GET', '/api/canvas/save'],
      ['POST', '/api/canvas/load'],
      ['POST', '/api/notes'],
    ]) {
      const res = await jsonReq(started.port, method, path)
      expect(res.status, `${method} ${path}`).toBe(404)
      expect(res.json).toEqual({ error: 'not found' })
    }

    for (const [method, url] of [
      ['GET', '/home'],
      ['POST', '/health'],
      ['POST', '/a6-asset/abc'],
      ['GET', '/mcp'],
    ]) {
      const res = { status: 0, body: '', writeHead(s) { this.status = s }, end(b) { this.body = b } }
      const handled = await handleApi({ method, url, headers: {} }, res, t.vault, t.ctx)
      expect(handled, `${method} ${url}`).toBe(false)
      expect(res.status).toBe(0)
    }
  })

  it('validates save rev, materializes shape asset srcs, enforces rename/patch board kinds, and secures assets + profile avatars', async () => {
    const t = await tempCtx()
    clean.push(() => rm(t.root, { recursive: true, force: true }))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, jobRunner: false, port: 0 })
    clean.push(() => started.close())
    const port = started.port
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

    for (const badRev of ['abc', '1.5']) {
      const bad = await jsonReq(port, 'POST', '/api/canvas/save', {
        canvasId: 'home',
        baseUpdatedAt: badRev,
        snapshot: sampleDocument(),
      })
      expect(bad.status).toBe(400)
      expect(bad.json.error).toBe('baseUpdatedAt must be an integer rev')
    }

    const uploaded = await jsonReq(port, 'POST', '/api/images/upload', { fileData: png, mimeType: 'image/png' })
    expect(uploaded.status).toBe(200)
    const assetRes = await fetch(`http://127.0.0.1:${port}${uploaded.json.url}`)
    expect(assetRes.status).toBe(200)
    expect(assetRes.headers.get('x-content-type-options')).toBe('nosniff')
    expect(assetRes.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(assetRes.headers.get('content-security-policy')).toContain('sandbox')
    expect(assetRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')

    const saved = await jsonReq(port, 'POST', '/api/canvas/save', {
      canvasId: 'home',
      snapshot: sampleDocument({
        shapes: {
          imgData: { id: 'imgData', type: 'image', props: { src: png } },
          imgPath: { id: 'imgPath', type: 'image', props: { src: uploaded.json.url } },
        },
      }),
    })
    expect(saved.status).toBe(200)
    const loaded = await jsonReq(port, 'GET', '/api/canvas/load?canvasId=home')
    expect(loaded.json.snapshot.shapes.imgData.props.src).toBe(uploaded.json.href)
    expect(loaded.json.snapshot.shapes.imgPath.props.src).toBe(uploaded.json.href)

    const dailyRename = await jsonReq(port, 'POST', '/api/canvas/rename', { canvasId: 'daily-2026-10-10', title: 'X' })
    expect(dailyRename.status).toBe(400)
    // The Inbox archives like any board, but only when it is named.
    const homePatch = await jsonReq(port, 'POST', '/api/canvas/patch', { canvasId: 'home', archived: true })
    expect(homePatch.status).toBe(200)
    expect(homePatch.json).toMatchObject({ kind: 'home', archived: true, href: '/home' })
    const homeListed = await jsonReq(port, 'GET', '/api/canvas/list')
    expect(homeListed.json.boards.find((row) => row.kind === 'home')).toMatchObject({ archived: true })
    const unnamedPatch = await jsonReq(port, 'POST', '/api/canvas/patch', { archived: true })
    expect(unnamedPatch.status).toBe(400)
    const dailyPatch = await jsonReq(port, 'POST', '/api/canvas/patch', { canvasId: 'daily-2026-10-10', starred: true })
    expect(dailyPatch.status).toBe(400)
    const missingPatch = await jsonReq(port, 'POST', '/api/canvas/patch', { canvasId: 'project-does-not-exist', starred: true })
    expect(missingPatch.status).toBe(404)

    const badAvatar = await jsonReq(port, 'POST', '/api/profile', { name: 'Espen', avatarDataUrl: 'https://evil.example/a.png' })
    expect(badAvatar.status).toBe(400)
    expect(badAvatar.json.error).toBe('Avatar must be an image data URL')

    const withAvatar = await jsonReq(port, 'POST', '/api/profile', { name: 'Espen', avatarDataUrl: png })
    expect(withAvatar.status).toBe(200)
    expect(withAvatar.json.avatar).toBe(uploaded.json.href)
    expect(withAvatar.json.avatarUrl).toBe(uploaded.json.url)

    const clearedAvatar = await jsonReq(port, 'POST', '/api/profile', { clearAvatar: true })
    expect(clearedAvatar.status).toBe(200)
    expect(clearedAvatar.json.avatar).toBeNull()
    expect(clearedAvatar.json.avatarUrl).toBeNull()
  })
})
