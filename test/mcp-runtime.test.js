import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { startServer } from '../src/runtime/serve.js'
import { createBoardLinks, PRESENCE_TTL_MS } from '../src/runtime/mcp-boards.js'
import { MCP_CANVAS_TOOLS } from '../src/runtime/mcp.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'
const note = (id, content, x, y) => ({ id, type: 'note', x, y, w: 200, h: 200, pageId: 'page-1', props: { content } })

describe('A6 as an MCP server', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  async function boot(extra = {}) {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, {
      ...t.ctx, skipVite: true, port: 0, jobRunner: false, mcpActionTimeoutMs: 1000, ...extra,
    })
    clean.push(() => started.close())
    const base = `http://127.0.0.1:${started.port}`
    let nextId = 1
    const rpc = async (method, params, headers = {}) => {
      const res = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
        body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, ...(params ? { params } : {}) }),
      })
      return { status: res.status, body: res.status === 200 ? await res.json() : null }
    }
    const call = async (name, args = {}) => (await rpc('tools/call', { name, arguments: args })).body.result
    return { started, base, rpc, call }
  }

  /** A board window, as the browser does it: presence over HTTP, actions from the event stream. */
  async function openWindow({ started, base }, { windowId = 'win-1', surfaceId = 'project-trip', shapes = [] } = {}) {
    const seen = []
    const board = { shapes: [...shapes] }
    const stop = started.events.subscribe(async (event) => {
      if (event.type !== 'mcp_action' || event.windowId !== windowId) return
      seen.push(event)
      let result
      if (event.actionType === 'mcp_board_state') {
        result = { allShapes: board.shapes, selectedIds: [], camera: { x: 0, y: 0, z: 1 }, viewport: { x: 0, y: 0, width: 1200, height: 800 } }
      } else if (event.actionType === 'board_glance') {
        result = { dataUrl: PNG, mime: 'image/png', bytes: 68, ms: 3 }
      } else if (event.actionType === 'create') {
        const id = `shape-${board.shapes.length + 1}`
        board.shapes.push({ id, type: event.params.type, x: 0, y: 0, w: 200, h: 200, props: event.params.props || {} })
        result = { success: true, confirmed: true, id }
      } else if (event.actionType === 'batch') {
        // One step of changes: each create lands on the board, the way the window's engine lands it.
        const createdIds = []
        for (const op of event.params?.batch?.operations || []) {
          if (op.actionType !== 'create') continue
          const id = op.params?.id || `shape-${board.shapes.length + 1}`
          board.shapes.push({ id, type: op.params.type, x: 0, y: 0, w: 200, h: 200, props: op.params.props || {} })
          createdIds.push(id)
        }
        result = { success: true, confirmed: true, createdIds }
      } else {
        result = { success: true, confirmed: true }
      }
      await fetch(`${base}/api/muse/action-result`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ actionId: event.actionId, result }),
      })
    })
    clean.push(stop)
    const res = await fetch(`${base}/api/mcp/presence`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ windowId, surfaceId, focused: true }),
    })
    expect(res.status).toBe(200)
    return { seen, board }
  }

  it('answers initialize and lists only canvas tools', async () => {
    const s = await boot()
    const init = await s.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } })
    expect(init.body.result.protocolVersion).toBe('2025-06-18')
    expect(init.body.result.serverInfo.name).toBe('a6')
    expect(init.body.result.capabilities.tools).toBeTruthy()

    const names = (await s.rpc('tools/list')).body.result.tools.map((t) => t.name)
    expect(names).toEqual(expect.arrayContaining(['list_boards', 'see_board', 'read_guide', ...MCP_CANVAS_TOOLS]))
    expect(names).toHaveLength(MCP_CANVAS_TOOLS.length + 3)
    // No web, memory, research or model tools reach an outside agent.
    for (const blocked of ['web_search', 'memory', 'research', 'report_bug', 'recipes', 'save_custom_skill']) {
      expect(names).not.toContain(blocked)
    }
    // The four older item tools and place are gone: change_board is the one tool that draws, edits, links and removes.
    for (const gone of ['create_shape', 'update_shape', 'delete_shapes', 'connect_shapes', 'place']) expect(names).not.toContain(gone)
    const change = (await s.rpc('tools/list')).body.result.tools.find((t) => t.name === 'change_board')
    expect(change.inputSchema.properties.board.type).toBe('string')
  })

  it('sends the agent policy as its instructions and serves its guides', async () => {
    const s = await boot()
    const init = await s.rpc('initialize', { protocolVersion: '2025-06-18' })
    expect(init.body.result.instructions).toMatch(/^A6 agent policy v1\.8/)
    expect(init.body.result.instructions).toContain('mind_map')
    const guide = await s.call('read_guide', { topic: 'flows-and-maps' })
    expect(guide.isError).toBe(false)
    expect(guide.content[0].text).toContain('direction')
    const recipes = await s.call('read_guide', { topic: 'recipes' })
    expect(recipes.isError).toBe(false)
    expect(recipes.content[0].text).toContain('composeRecipe')
    const missing = await s.call('read_guide', { topic: 'nope' })
    expect(missing.isError).toBe(true)
    expect(missing.content[0].text).toMatch(/Guides: /)
  })

  it('runs the v0 baseline with A6_MCP_POLICY=none', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, env: { ...t.ctx.env, A6_MCP_POLICY: 'none' }, skipVite: true, port: 0, jobRunner: false })
    clean.push(() => started.close())
    const res = await fetch(`http://127.0.0.1:${started.port}/mcp`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    })
    const body = await res.json()
    expect(body.result.instructions).not.toMatch(/agent policy/)
  })

  it('takes notifications with 202, unknown methods with an error, and falls back to its own protocol version', async () => {
    const s = await boot()
    const note = await fetch(`${s.base}/mcp`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    })
    expect(note.status).toBe(202)
    expect((await s.rpc('nope/never')).body.error.code).toBe(-32601)
    expect((await s.rpc('initialize', { protocolVersion: '1999-01-01' })).body.result.protocolVersion).toBe('2025-06-18')
    expect((await s.rpc('ping')).body.result).toEqual({})
  })

  it('refuses a web page from another site', async () => {
    const s = await boot()
    const res = await s.rpc('tools/list', null, { origin: 'https://evil.example' })
    expect(res.status).toBe(403)
  })

  it('says to open a board when none is open', async () => {
    const s = await boot()
    const listed = await s.call('list_boards')
    expect(listed.isError).toBe(false)
    expect(listed.content[0].text).toMatch(/No A6 board is open/)
    const created = await s.call('change_board', { changes: [{ op: 'create', type: 'note', text: 'Hi', x: 0, y: 0 }] })
    expect(created.isError).toBe(true)
    expect(created.content[0].text).toMatch(/open a board/i)
  })

  it('lists open boards and reads one through the window', async () => {
    const s = await boot()
    await openWindow(s, { shapes: [note('a', 'Flights', 0, 0), note('b', 'Hotel', 300, 0)] })
    const listed = JSON.parse((await s.call('list_boards')).content[0].text)
    expect(listed.boards).toEqual([{ board: 'project-trip', lastFocused: true }])
    expect(listed.policy).toBe('v1.8')

    const seen = await s.call('observe_canvas', { reason: 'test' })
    expect(seen.isError).toBe(false)
    const body = JSON.parse(seen.content[0].text)
    expect(body.board).toBe('project-trip')
    expect(body.shapeCount).toBe(2)
  })

  it('creates a note in the window with Em’s own tool', async () => {
    const s = await boot()
    const win = await openWindow(s)
    const created = await s.call('change_board', { changes: [{ op: 'create', type: 'note', text: 'Hello from an agent', x: 40, y: 60 }] })
    expect(created.isError).toBe(false)
    const action = win.seen.find((e) => e.actionType === 'batch')
    expect(action).toBeTruthy()
    expect(action.surfaceId).toBe('project-trip')
    expect(JSON.stringify(action.params)).toContain('Hello from an agent')
    expect(win.board.shapes).toHaveLength(1)
  })

  it('changes the board with change_board, the tool Em uses, as one batch', async () => {
    const s = await boot()
    const win = await openWindow(s)
    const step = await s.call('change_board', { goal: 'Plan', changes: [{ op: 'create', type: 'note', text: 'Hello from an agent' }, { op: 'create', type: 'note', text: 'And one more' }] })
    expect(step.isError).toBe(false)
    const batches = win.seen.filter((e) => e.actionType === 'batch')
    expect(batches).toHaveLength(1)
    expect(batches[0].surfaceId).toBe('project-trip')
    const sent = JSON.stringify(batches[0].params)
    expect(sent).toContain('Hello from an agent')
    expect(sent).toContain('And one more')
    const tool = (await s.rpc('tools/list')).body.result.tools.find((t) => t.name === 'change_board')
    expect(tool.inputSchema.properties.board.type).toBe('string')
    expect(tool.inputSchema.properties.changes.type).toBe('array')
  })

  it('acts on the named board, and only in that board’s window', async () => {
    const s = await boot()
    const trip = await openWindow(s, { windowId: 'win-trip', surfaceId: 'project-trip' })
    const garden = await openWindow(s, { windowId: 'win-garden', surfaceId: 'project-garden' })
    await s.call('change_board', { board: 'project-trip', changes: [{ op: 'create', type: 'note', text: 'Trip', x: 0, y: 0 }] })
    expect(trip.board.shapes).toHaveLength(1)
    expect(garden.board.shapes).toHaveLength(0)
    const missing = await s.call('observe_canvas', { board: 'project-nowhere' })
    expect(missing.isError).toBe(true)
    expect(missing.content[0].text).toMatch(/not open/)
  })

  it('returns a picture of the board', async () => {
    const s = await boot()
    await openWindow(s, { shapes: [note('a', 'Flights', 0, 0)] })
    const seen = await s.call('see_board', { target: 'board' })
    expect(seen.isError).toBe(false)
    expect(seen.content[0]).toMatchObject({ type: 'image', mimeType: 'image/png' })
    expect(seen.content[1].text).toMatch(/Glance/)
  })

  it('looks closer at one box, and a long one comes back as pictures in order', async () => {
    const s = await boot()
    const strokes = Array.from({ length: 30 }, (_, i) => ({ id: `s${i}`, type: 'draw', x: 0, y: i * 50, w: 300, h: 20, props: { points: [{ x: 0, y: 0 }, { x: 300, y: 20 }] } }))
    await openWindow(s, { shapes: [...strokes, note('a', 'Flights', 2000, 0)] })
    const whole = await s.call('see_board', { target: 'board' })
    const area = JSON.parse(whole.content[1].text.match(/Ink: 30 pen strokes in area (\{.*?\});/)[1])
    const seen = await s.call('see_board', { target: 'area', area })
    expect(seen.isError).toBe(false)
    expect(seen.content.map((part) => part.type)).toEqual(['image', 'text', 'image', 'text'])
    expect(seen.content[1].text).toMatch(/part 1 of 2/)
    expect(seen.content[3].text).toMatch(/part 2 of 2/)
    const bad = await s.call('see_board', { target: 'area' })
    expect(bad).toMatchObject({ isError: true })
    expect(bad.content[0].text).toMatch(/needs area/)
  })

  it('is off with A6_MCP=0', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, env: { ...(t.ctx.env || process.env), A6_MCP: '0' }, skipVite: true, port: 0, jobRunner: false })
    clean.push(() => started.close())
    const res = await fetch(`http://127.0.0.1:${started.port}/mcp`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
    // The route is not there: the request falls through to the runtime's plain page.
    expect(res.headers.get('content-type')).not.toMatch(/json/)
  })
})

describe('board links', () => {
  it('picks the most recently focused window and forgets silent ones', () => {
    let now = 1_000
    const links = createBoardLinks({ now: () => now })
    links.report({ windowId: 'a', surfaceId: 'home', focused: true })
    now += 10
    links.report({ windowId: 'b', surfaceId: 'project-trip', focused: true })
    expect(links.pick()?.windowId).toBe('b')
    now += 10
    links.report({ windowId: 'a', surfaceId: 'home', focused: true })
    expect(links.pick()?.windowId).toBe('a')
    expect(links.pick('project-trip')?.windowId).toBe('b')
    now += PRESENCE_TTL_MS + 1
    links.report({ windowId: 'a', surfaceId: 'home' })
    expect(links.list().map((w) => w.windowId)).toEqual(['a'])
  })

  it('ignores a late "gone" from the board a window already left', () => {
    const links = createBoardLinks()
    links.report({ windowId: 'a', surfaceId: 'home', focused: true })
    links.report({ windowId: 'a', surfaceId: 'project-trip', focused: true })
    links.report({ windowId: 'a', surfaceId: 'home', gone: true })
    expect(links.pick()?.surfaceId).toBe('project-trip')
    links.report({ windowId: 'a', surfaceId: 'project-trip', gone: true })
    expect(links.pick()).toBeNull()
  })

  it('refuses a report with no window or board', () => {
    const links = createBoardLinks()
    expect(links.report({ surfaceId: 'home' })).toBe(false)
    expect(links.report({ windowId: 'a' })).toBe(false)
  })
})
