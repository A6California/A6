import { afterEach, describe, expect, it } from 'vitest'
import { rm } from 'node:fs/promises'
import { initVault } from '../src/commands/init.js'
import { startServer } from '../src/runtime/serve.js'
import { sampleDocument, tempCtx } from './helpers.js'

async function jsonReq(port, method, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: res.status, json: await res.json() }
}

async function serve(clean) {
  const t = await tempCtx()
  clean.push(() => rm(t.root, { recursive: true, force: true }))
  await initVault(t.vault, t.ctx)
  const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0 })
  clean.push(() => started.close())
  return started.port
}

describe('board view (camera + background pattern)', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  it('a saved camera comes back on load, and a content save does not reset it', async () => {
    const port = await serve(clean)
    const saved = await jsonReq(port, 'POST', '/api/canvas/save', {
      canvasId: 'home',
      snapshot: sampleDocument({ shapes: { n1: { id: 'n1', type: 'note', props: {} } } }),
    })
    expect(saved.status).toBe(200)

    const view = await jsonReq(port, 'POST', '/api/canvas/view', {
      canvasId: 'home',
      camera: { x: -140, y: -60, z: 1.75 },
    })
    expect(view.status).toBe(200)

    // A later content save (which carries a stale camera) must not move it.
    const edit = await jsonReq(port, 'POST', '/api/canvas/save', {
      canvasId: 'home',
      snapshot: { ...sampleDocument({ shapes: { n1: { id: 'n1', type: 'note', props: {} } } }), camera: { x: 0, y: 0, z: 1 } },
      baseUpdatedAt: saved.json.updatedAt,
    })
    expect(edit.status).toBe(200)

    const loaded = await jsonReq(port, 'GET', '/api/canvas/load?canvasId=home')
    expect(loaded.json.snapshot.camera).toEqual({ x: -140, y: -60, z: 1.75 })
    const read = await jsonReq(port, 'GET', '/api/canvas/view?canvasId=home')
    expect(read.json.camera).toEqual({ x: -140, y: -60, z: 1.75 })
  })

  it('keeps the pattern per board, merges with camera, and remembers the last pick', async () => {
    const port = await serve(clean)
    const empty = await jsonReq(port, 'GET', '/api/canvas/view?canvasId=daily-2031-03-04')
    expect(empty.json).toEqual({ camera: null, background: null, lastBackground: null })

    await jsonReq(port, 'POST', '/api/canvas/view', { canvasId: 'daily-2031-03-04', background: 'dots' })
    await jsonReq(port, 'POST', '/api/canvas/view', { canvasId: 'daily-2031-03-04', camera: { x: 1, y: 2, z: 0.5 } })

    const day = await jsonReq(port, 'GET', '/api/canvas/view?canvasId=daily-2031-03-04')
    expect(day.json).toEqual({ camera: { x: 1, y: 2, z: 0.5 }, background: 'dots', lastBackground: 'dots' })

    const other = await jsonReq(port, 'GET', '/api/canvas/view?canvasId=project-new-board')
    expect(other.json.background).toBe(null)
    expect(other.json.lastBackground).toBe('dots')

    // Moving an older browser choice over does not change the last pick.
    await jsonReq(port, 'POST', '/api/canvas/view', { canvasId: 'home', background: 'pages', remember: false })
    const home = await jsonReq(port, 'GET', '/api/canvas/view?canvasId=home')
    expect(home.json.background).toBe('pages')
    expect(home.json.lastBackground).toBe('dots')
  })

  // Espen, 2026-12-07 (recurring): picking a pattern must be sticky for NEW
  // boards only. A board that is already there keeps the pattern it shows.
  it('a pick on one board never changes a board that is already there', async () => {
    const port = await serve(clean)
    const bg = async (id) => (await jsonReq(port, 'GET', `/api/canvas/view?canvasId=${id}`)).json

    // A board with cards and no pattern of its own, and an empty day you only looked at.
    await jsonReq(port, 'POST', '/api/canvas/save', {
      canvasId: 'project-older',
      snapshot: sampleDocument({ shapes: { n1: { id: 'n1', type: 'note', props: {} } } }),
    })
    await jsonReq(port, 'POST', '/api/canvas/view', { canvasId: 'daily-2031-03-03', camera: { x: 0, y: 0, z: 1 } })

    await jsonReq(port, 'POST', '/api/canvas/view', { canvasId: 'daily-2031-03-04', background: 'dots' })
    expect((await bg('project-older')).background).toBe('cells')
    expect((await bg('daily-2031-03-03')).background).toBe('cells')
    // A board that does not exist yet starts with the pick.
    expect(await bg('project-brand-new')).toMatchObject({ background: null, lastBackground: 'dots' })

    // A second pick elsewhere: every board keeps what it had, including the first pick.
    await jsonReq(port, 'POST', '/api/canvas/view', { canvasId: 'project-third', background: 'pages' })
    expect((await bg('daily-2031-03-04')).background).toBe('dots')
    expect((await bg('project-older')).background).toBe('cells')
    expect(await bg('project-brand-new')).toMatchObject({ background: null, lastBackground: 'pages' })
  })

  it('Settings → Background for new boards does not repaint boards that are already there', async () => {
    const port = await serve(clean)
    const bg = async (id) => (await jsonReq(port, 'GET', `/api/canvas/view?canvasId=${id}`)).json
    // Last pick was A6 page; a board made after it shows A6 page without a pick of its own.
    await jsonReq(port, 'POST', '/api/canvas/view', { canvasId: 'home', background: 'page' })
    await jsonReq(port, 'POST', '/api/canvas/save', {
      canvasId: 'project-older',
      snapshot: sampleDocument({ shapes: { n1: { id: 'n1', type: 'note', props: {} } } }),
    })
    expect(await bg('project-older')).toMatchObject({ background: null, lastBackground: 'page' })

    await jsonReq(port, 'POST', '/api/canvas/defaults', { patch: { board: { background: 'off' } } })
    expect((await bg('project-older')).background).toBe('page')
    expect((await bg('home')).background).toBe('page')
    expect(await bg('project-brand-new')).toMatchObject({ background: null, lastBackground: 'off' })
  })

  it('rejects junk instead of storing a broken view', async () => {
    const port = await serve(clean)
    const badPattern = await jsonReq(port, 'POST', '/api/canvas/view', { canvasId: 'home', background: 'plaid' })
    expect(badPattern.status).toBe(400)
    const badCamera = await jsonReq(port, 'POST', '/api/canvas/view', { canvasId: 'home', camera: { x: 0, y: 0, z: 0 } })
    expect(badCamera.status).toBe(400)
    const read = await jsonReq(port, 'GET', '/api/canvas/view?canvasId=home')
    expect(read.json).toEqual({ camera: null, background: null, lastBackground: null })
  })
})
