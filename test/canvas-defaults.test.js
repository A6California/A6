import { afterEach, describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { initVault } from '../src/commands/init.js'
import { startServer } from '../src/runtime/serve.js'
import { canvasDefaultsPath } from '../src/runtime/canvas-defaults-setting.js'
import {
  A6_CANVAS_DEFAULTS,
  mergeCanvasDefaults,
  normalizeCanvasDefaults,
  toolStylesFromCanvasDefaults,
} from '../src/lib/canvas-defaults.js'
import { builtInToolStyles, useCanvasStore } from '../src/canvas-engine/core/store.js'
import { tempCtx } from './helpers.js'

async function jsonReq(port, method, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: res.status, json: await res.json() }
}

describe('Settings → Canvas defaults', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
    useCanvasStore.getState().applyCanvasDefaults({})
  })

  it("lists A6's own defaults exactly as the canvas store starts them", () => {
    const built = builtInToolStyles()
    const styles = toolStylesFromCanvasDefaults(A6_CANVAS_DEFAULTS)
    for (const [tool, style] of Object.entries(styles)) {
      for (const [key, value] of Object.entries(style)) {
        const want = typeof value === 'string' ? value.toLowerCase() : value
        const have = typeof built[tool][key] === 'string' ? built[tool][key].toLowerCase() : built[tool][key]
        expect(have, `${tool}.${key}`).toBe(want)
      }
    }
  })

  it('keeps only known, valid values', () => {
    expect(normalizeCanvasDefaults({
      arrow: { routing: 'elbow', dash: 'wiggly', color: '#abcdef', strokeWidth: 99 },
      shape: { fill: 'red' },
      pen: { size: 8 },
      secret: { x: 1 },
    })).toEqual({ arrow: { routing: 'elbow', color: '#ABCDEF' }, pen: { size: 8 } })
    expect(normalizeCanvasDefaults(null)).toEqual({})
  })

  it('keeps how a day starts as a named choice, and drops one it does not know', () => {
    expect(mergeCanvasDefaults({}, { board: { dailyStart: 'none' } })).toEqual({ board: { dailyStart: 'none' } })
    expect(mergeCanvasDefaults({ board: { dailyStart: 'none' } }, { board: { dailyStart: 'calendar' } })).toEqual({})
    expect(normalizeCanvasDefaults({ board: { dailyStart: 'someday' } })).toEqual({})
    expect(normalizeCanvasDefaults({ board: { dailyStart: false } })).toEqual({})
  })

  it("never pins A6's own value, and null clears a field", () => {
    const saved = mergeCanvasDefaults({}, { arrow: { routing: 'elbow', dash: 'dashed' } })
    expect(saved).toEqual({ arrow: { routing: 'elbow' } })
    expect(mergeCanvasDefaults(saved, { arrow: { routing: null } })).toEqual({})
  })

  it('new items start from the saved defaults, and a board reset keeps them', () => {
    const store = useCanvasStore.getState()
    store.applyCanvasDefaults(toolStylesFromCanvasDefaults({ arrow: { routing: 'elbow', dash: 'solid' }, shape: { fill: '#A8D5BA' } }))
    expect(useCanvasStore.getState().getToolStyle('arrow')).toMatchObject({ routing: 'elbow', dash: 'solid', color: '#2A2928' })
    expect(useCanvasStore.getState().getToolStyle('primitive').fill).toBe('#A8D5BA')
    useCanvasStore.getState().reset()
    expect(useCanvasStore.getState().getToolStyle('arrow').routing).toBe('elbow')
    useCanvasStore.getState().applyCanvasDefaults({})
    expect(useCanvasStore.getState().getToolStyle('arrow').routing).toBe('curved')
  })

  it('a style changed on the board before the defaults arrive is kept', () => {
    useCanvasStore.getState().setToolStyle('arrow', { color: '#6E9AC9' })
    useCanvasStore.getState().applyCanvasDefaults(toolStylesFromCanvasDefaults({ arrow: { routing: 'elbow' } }), { keepChanged: true })
    expect(useCanvasStore.getState().getToolStyle('arrow')).toMatchObject({ color: '#6E9AC9', routing: 'elbow' })
  })

  it('saves to app-data over HTTP, outside the vault, and resets', async () => {
    const t = await tempCtx()
    clean.push(() => rm(t.root, { recursive: true, force: true }))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0 })
    clean.push(() => started.close())

    expect((await jsonReq(started.port, 'GET', '/api/canvas/defaults')).json).toEqual({ defaults: {} })
    const saved = await jsonReq(started.port, 'POST', '/api/canvas/defaults', { patch: { arrow: { routing: 'elbow' }, sticky: { color: '#E9CEE5' } } })
    expect(saved.status).toBe(200)
    expect(saved.json.defaults).toEqual({ arrow: { routing: 'elbow' }, sticky: { color: '#E9CEE5' } })
    expect((await jsonReq(started.port, 'GET', '/api/canvas/defaults')).json.defaults.arrow.routing).toBe('elbow')

    const file = canvasDefaultsPath(t.vault, t.ctx.env, t.ctx.platform)
    expect(file.startsWith(t.vault)).toBe(false)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(saved.json.defaults)
    expect(existsSync(join(t.vault, 'canvas-defaults.json'))).toBe(false)

    // Quick picks in a row all land.
    await Promise.all([
      jsonReq(started.port, 'POST', '/api/canvas/defaults', { patch: { pen: { size: 8 } } }),
      jsonReq(started.port, 'POST', '/api/canvas/defaults', { patch: { line: { color: '#6E9AC9' } } }),
      jsonReq(started.port, 'POST', '/api/canvas/defaults', { patch: { text: { fontSize: 24 } } }),
    ])
    expect((await jsonReq(started.port, 'GET', '/api/canvas/defaults')).json.defaults).toMatchObject({
      pen: { size: 8 }, line: { color: '#6E9AC9' }, text: { fontSize: 24 }, arrow: { routing: 'elbow' },
    })

    // Background for new boards wins over the last pattern picked; a board's own pick wins over both.
    await jsonReq(started.port, 'POST', '/api/canvas/view', { canvasId: 'home', background: 'pages' })
    expect((await jsonReq(started.port, 'GET', '/api/canvas/view?canvasId=project:other')).json.lastBackground).toBe('pages')
    await jsonReq(started.port, 'POST', '/api/canvas/defaults', { patch: { board: { background: 'dots' } } })
    const other = (await jsonReq(started.port, 'GET', '/api/canvas/view?canvasId=project:other')).json
    expect(other.lastBackground).toBe('dots')
    expect(other.background ?? null).toBeNull()
    expect((await jsonReq(started.port, 'GET', '/api/canvas/view?canvasId=home')).json.background).toBe('pages')
    await jsonReq(started.port, 'POST', '/api/canvas/defaults', { patch: { board: { background: null } } })
    expect((await jsonReq(started.port, 'GET', '/api/canvas/view?canvasId=project:other')).json.lastBackground).toBe('pages')

    const reset = await jsonReq(started.port, 'POST', '/api/canvas/defaults', { reset: true })
    expect(reset.json.defaults).toEqual({})
  })
})
