import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.js'
import { captureToVault, cameraForFrame } from '../src/commands/capture.js'
import { initVault } from '../src/commands/init.js'
import { createProjectBoard, loadCanvas } from '../src/storage/store.js'
import { tempCtx } from './helpers.js'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

describe('a6 capture', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((path) => rm(path, { recursive: true, force: true })))
  })

  it('reports a loopback URL and a file URL as blocked before any browser launch', async () => {
    const { vault, ctx } = await tempCtx()
    clean.push(join(vault, '..'))
    const result = await captureToVault(vault, ['http://127.0.0.1:7340/home', 'file:///tmp/x'], { ctx })
    expect(result.pages.map((page) => page.status)).toEqual(['blocked', 'blocked'])
    expect(result.pages.map((page) => page.reason)).toEqual(['loopback', 'file'])
    expect(result.tray).toBeNull()
  })

  it('writes a fold asset and stages it on a board with the page URL and the facts in alt', async () => {
    const { vault, ctx } = await tempCtx()
    clean.push(join(vault, '..'))
    await initVault(vault, ctx)
    await createProjectBoard(vault, { title: 'Quiet references' }, ctx)
    const result = await captureToVault(vault, ['https://fixture.test/story'], {
      board: 'Quiet references',
      title: 'Quiet references',
      ctx,
      capture: async () => [{
        url: 'https://fixture.test/story',
        finalUrl: 'https://fixture.test/story',
        status: 'captured',
        facts: {
          title: 'Fixture Press',
          h1: 'Quiet editorial',
          description: 'A quiet editorial page.',
          fonts: { body: 'Georgia, serif', h1: 'Iowan Old Style, Georgia, serif' },
          colors: { all: ['#1f4d3a', '#c4a574'] },
        },
        fold: PNG,
        full: PNG,
        heroes: [],
      }],
    })
    expect(result.pages[0].status).toBe('captured')
    expect(result.pages[0].assets.fold).toMatch(/^a6-asset:\/\/[a-f0-9]{64}$/)
    expect(result.tray.href).toBe('/project/quiet-references')
    const loaded = await loadCanvas(vault, 'project', 'quiet-references', ctx)
    const images = Object.values(loaded.document.shapes).filter((shape) => shape.type === 'image')
    expect(images).toHaveLength(1)
    expect(images[0].props.src).toBe(result.pages[0].assets.fold)
    expect(images[0].props.alt).toContain('Quiet editorial')
    expect(images[0].props.alt).toContain('Georgia')
    expect(images[0].props.alt).toContain('#1f4d3a')
    expect(images[0].meta.source).toBe('layout:staging-tray')
    expect(images[0].meta.page).toEqual({
      url: 'https://fixture.test/story',
      kind: 'fold',
      capturedAt: expect.any(String),
    })
    const frame = Object.values(loaded.document.shapes).find((shape) => shape.type === 'frame')
    expect(frame.props.label).toBe('Quiet references')
    expect(loaded.view.camera.z).toBeGreaterThan(0)
  })

  it('refuses an unknown board and lists the ids that exist', async () => {
    const { vault, ctx } = await tempCtx()
    clean.push(join(vault, '..'))
    await initVault(vault, ctx)
    await createProjectBoard(vault, { title: 'Quiet references' }, ctx)
    let captured = false
    await expect(captureToVault(vault, ['https://fixture.test/story'], {
      board: 'welcome-to-a6',
      ctx,
      capture: async () => { captured = true; return [] },
    })).rejects.toThrow(/No board "welcome-to-a6"[\s\S]*quiet-references/)
    expect(captured).toBe(false)
  })

  it('hands the folds to the open window instead of writing the board file', async () => {
    const { vault, ctx } = await tempCtx()
    clean.push(join(vault, '..'))
    await initVault(vault, ctx)
    await createProjectBoard(vault, { title: 'Quiet references' }, ctx)
    const before = await loadCanvas(vault, 'project', 'quiet-references', ctx)
    const posts = []
    const fetchImpl = async (url, init) => {
      const href = String(url)
      if (href.endsWith('/health')) {
        return { ok: true, json: async () => ({ ok: true, vault }) }
      }
      posts.push(JSON.parse(init.body))
      return { ok: true, json: async () => ({ ok: true, jobId: 'mj_test' }) }
    }
    const result = await captureToVault(vault, ['https://fixture.test/story'], {
      board: 'quiet-references',
      ctx: { ...ctx, fetch: fetchImpl },
      capture: async () => [{
        url: 'https://fixture.test/story',
        finalUrl: 'https://fixture.test/story',
        status: 'captured',
        facts: { title: 'Fixture Press', h1: 'Quiet editorial' },
        fold: PNG,
        full: PNG,
        heroes: [],
      }],
    })
    expect(result.tray.delivered).toBe(true)
    expect(result.tray.wroteFile).toBe(false)
    expect(result.tray.href).toBe('/project/quiet-references')
    expect(result.tray.note).toMatch(/handed to that window/)
    expect(posts).toHaveLength(1)
    expect(posts[0].surfaceId).toBe('project-quiet-references')
    expect(posts[0].operations.some((op) => op.actionType === 'create' && op.params?.type === 'image')).toBe(true)
    const after = await loadCanvas(vault, 'project', 'quiet-references', ctx)
    expect(after.contentRev).toBe(before.contentRev)
    expect(Object.keys(after.document.shapes || {})).toEqual(Object.keys(before.document.shapes || {}))
  })

  it('frames a wide tray inside the window', () => {
    const camera = cameraForFrame({ x: 120, y: 120, w: 2400, h: 800 })
    expect(camera.z).toBeLessThan(1)
    const screenX = (120 + camera.x) * camera.z
    expect(screenX).toBeGreaterThan(20)
    expect(screenX).toBeLessThan(80)
  })

  it('prints a blocked line from the CLI', async () => {
    const { root, vault, env } = await tempCtx()
    clean.push(root)
    await initVault(vault, { env, platform: 'linux' })
    let out = ''
    const code = await runCli(['capture', 'http://10.0.0.1/', '--vault', vault], {
      cwd: root,
      env,
      stdout: { write: (chunk) => { out += chunk } },
      stderr: { write: () => {} },
    })
    expect(code).toBe(1)
    expect(out).toContain('blocked')
    expect(out).toContain('private')
  })
})
