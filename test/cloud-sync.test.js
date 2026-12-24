import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { runCli } from '../src/cli.js'
import { saveCanvas } from '../src/storage/store.js'
import {
  fetchBetaBoards,
  parseMcpResponse,
  planCloudSync,
  readLocalBoards,
  readSyncState,
  syncStatePath,
} from '../src/sync/cloud-sync.js'
import { rmTempRoot, sampleDocument, tempCtx } from './helpers.js'

const clean = []
afterEach(async () => {
  while (clean.length) await clean.pop()()
})

const HASH = 'a'.repeat(64)

async function vaultWithBoards() {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  await initVault(t.vault, t.ctx)
  await saveCanvas(t.vault, { kind: 'daily', id: '2026-10-03', snapshot: sampleDocument() }, t.ctx)
  await saveCanvas(t.vault, {
    kind: 'project',
    id: 'trip',
    title: 'Trip',
    snapshot: sampleDocument({
      shapes: { 'shape:img': { id: 'shape:img', type: 'image', props: { src: `a6-asset://${HASH}` } } },
    }),
  }, t.ctx)
  return t
}

function board(cloudId, hash = 'h1') {
  return { cloudId, kind: 'daily', title: cloudId, hash, bytes: 10, assets: [] }
}

describe('planCloudSync', () => {
  it('pushes a board Beta has never seen', () => {
    const plan = planCloudSync({ local: [board('daily-2026-10-03')], remote: [] })
    expect(plan.push.map((b) => b.cloudId)).toEqual(['daily-2026-10-03'])
    expect(plan.conflict).toEqual([])
  })

  it('skips a board unchanged since the last push', () => {
    const plan = planCloudSync({
      local: [board('home', 'same')],
      remote: [{ canvasId: 'home', updatedAt: 'later' }],
      state: { boards: { home: { localHash: 'same', cloudUpdatedAt: 'earlier' } } },
    })
    expect(plan.unchanged).toHaveLength(1)
    expect(plan.push).toEqual([])
  })

  it('pushes over Beta only when Beta has not moved since the last push', () => {
    const plan = planCloudSync({
      local: [board('home', 'new')],
      remote: [{ canvasId: 'home', updatedAt: 't1' }],
      state: { boards: { home: { localHash: 'old', cloudUpdatedAt: 't1' } } },
    })
    expect(plan.push).toHaveLength(1)
    expect(plan.push[0].baseUpdatedAt).toBe('t1')
  })

  it('never overwrites a board that changed on both sides', () => {
    const plan = planCloudSync({
      local: [board('home', 'new')],
      remote: [{ canvasId: 'home', updatedAt: 't2' }],
      state: { boards: { home: { localHash: 'old', cloudUpdatedAt: 't1' } } },
    })
    expect(plan.push).toEqual([])
    expect(plan.conflict[0]).toMatchObject({ cloudId: 'home', sideCopyId: 'project-from-mac-home' })
  })

  it('treats a first run against an existing Beta board as a conflict', () => {
    const plan = planCloudSync({
      local: [board('daily-2026-10-03')],
      remote: [{ canvasId: 'daily-2026-10-03', updatedAt: 't1' }],
    })
    expect(plan.conflict).toHaveLength(1)
  })
})

describe('local boards', () => {
  it('maps vault boards to Beta ids and lists their images', async () => {
    const t = await vaultWithBoards()
    const boards = await readLocalBoards(t.vault, t.ctx)
    const byId = Object.fromEntries(boards.map((b) => [b.cloudId, b]))
    expect(byId['daily-2026-10-03']).toBeTruthy()
    expect(byId['project-trip'].assets).toEqual([HASH])
    expect(byId['project-trip'].hash).toMatch(/^[a-f0-9]{64}$/)
  })

  it('reads sync state from app-data and tolerates a broken file', async () => {
    const t = await vaultWithBoards()
    const file = syncStatePath(t.vault, t.env, 'linux')
    expect(file.startsWith(join(t.root, 'appdata'))).toBe(true)
    expect((await readSyncState(t.vault, t.env, 'linux')).boards).toEqual({})
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, '{nope')
    expect((await readSyncState(t.vault, t.env, 'linux')).boards).toEqual({})
  })
})

describe('Beta board list (read-only MCP)', () => {
  it('parses JSON and SSE replies', () => {
    const body = { jsonrpc: '2.0', id: 1, result: { content: [] } }
    expect(parseMcpResponse(JSON.stringify(body))).toEqual(body)
    expect(parseMcpResponse(`event: message\ndata: ${JSON.stringify(body)}\n\n`)).toEqual(body)
  })

  it('calls a6_list_boards with the bearer token', async () => {
    const calls = []
    const fetchImpl = async (url, init) => {
      calls.push({ url, init })
      const listing = { canvases: [{ canvasId: 'home', updatedAt: 't1' }], count: 1 }
      const reply = { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(listing) }] } }
      return { ok: true, status: 200, text: async () => `data: ${JSON.stringify(reply)}\n\n` }
    }
    const rows = await fetchBetaBoards({ url: 'https://beta.test/api/mcp/a6-board', token: 'tok', fetchImpl })
    expect(rows).toEqual([{ canvasId: 'home', updatedAt: 't1' }])
    expect(calls[0].init.headers.authorization).toBe('Bearer tok')
    expect(JSON.parse(calls[0].init.body).params.name).toBe('a6_list_boards')
  })
})

describe('a6 sync', () => {
  function io(t) {
    const out = []
    const err = []
    return {
      out,
      err,
      io: {
        stdout: { write: (s) => out.push(s) },
        stderr: { write: (s) => err.push(s) },
        env: t.env,
        cwd: t.root,
      },
    }
  }

  it('prints a dry-run plan from a saved board list and writes nothing', async () => {
    const t = await vaultWithBoards()
    const remote = join(t.root, 'beta.json')
    await writeFile(remote, JSON.stringify({ canvases: [{ canvasId: 'daily-2026-10-03', updatedAt: 't1' }] }))
    const run = io(t)
    const code = await runCli(['sync', '--dry-run', '--remote', remote, '--vault', t.vault], run.io)
    expect(code).toBe(0)
    const text = run.out.join('')
    expect(text).toContain('push      project-trip')
    expect(text).toContain('conflict  daily-2026-10-03')
    expect(text).toContain('Would upload up to 1 image(s)')
    expect(text).toContain('nothing was sent to Beta')
  })

  it('says plainly when the saved board list is not JSON', async () => {
    const t = await vaultWithBoards()
    const remote = join(t.root, 'beta.json')
    await writeFile(remote, 'not json')
    const run = io(t)
    expect(await runCli(['sync', '--dry-run', '--remote', remote, '--vault', t.vault], run.io)).toBe(1)
    expect(run.err.join('')).toContain('is not valid JSON')
  })

  it('refuses to push without --dry-run', async () => {
    const t = await vaultWithBoards()
    const run = io(t)
    expect(await runCli(['sync', '--vault', t.vault], run.io)).toBe(1)
    expect(run.err.join('')).toContain('--dry-run')
  })
})
