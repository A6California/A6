import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { initVault } from '../src/commands/init.js'
import { appDataPaths } from '../src/lib/paths.js'
import { startServer } from '../src/runtime/serve.js'
import {
  INGEST_PATH,
  SEND_EVERY_MS,
  readDiagnosticsState,
  scrubError,
  sendDiagnostics,
  setDiagnosticsEnabled,
  toSharedFeedback,
  toSharedTurn,
} from '../src/sync/diagnostics.js'
import { describeDiagnosticsRun } from '../src/pages/diagnosticsText.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const clean = []
afterEach(async () => {
  while (clean.length) await clean.pop()()
})

const ORIGIN = 'https://beta.test'

async function setup() {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  t.env.A6_BETA_ORIGIN = ORIGIN
  await initVault(t.vault, t.ctx)
  return t
}

function fakeBeta({ status = 201 } = {}) {
  const beta = { calls: [] }
  beta.fetch = async (url, init = {}) => {
    beta.calls.push({ url, body: JSON.parse(init.body) })
    return { ok: status < 300, status, json: async () => ({}) }
  }
  return beta
}

async function writeLines(file, rows) {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8')
}

function turn(at, extra = {}) {
  return {
    v: 1,
    at,
    surfaceId: 'project-kiln',
    userId: 'local',
    ms: 1200,
    ok: true,
    error: null,
    tools: ['add_note'],
    userPreview: 'my secret board idea',
    thread: 'threads/project-kiln.jsonl',
    ...extra,
  }
}

function rating(timestamp, extra = {}) {
  return {
    id: 'fb-1',
    timestamp,
    sessionId: 'project-kiln',
    promptVersion: 'em-v3',
    messageId: 'msg-project-kiln-123',
    kind: 'rating',
    verdict: 'down',
    reaction: 'down',
    on: true,
    note: 'it moved my notes',
    source: 'panel',
    agentType: 'home',
    outputPreview: 'Em reply text that mentions the board',
    ...extra,
  }
}

describe('diagnostics sharing', () => {
  it('is off by default and sends nothing', async () => {
    const t = await setup()
    const paths = appDataPaths(t.vault, t.env, 'linux')
    await writeLines(paths.turns, [turn('2026-10-08T10:00:00.000Z')])
    const beta = fakeBeta()
    const state = await readDiagnosticsState(t.vault, t.ctx)
    expect(state.enabled).toBe(false)
    const result = await sendDiagnostics(t.vault, { fetchImpl: beta.fetch, force: true }, t.ctx)
    expect(result).toEqual({ sent: false, reason: 'off' })
    expect(beta.calls).toHaveLength(0)
  })

  it('sends only what was written after opting in, without text or ids', async () => {
    const t = await setup()
    const paths = appDataPaths(t.vault, t.env, 'linux')
    await setDiagnosticsEnabled(t.vault, true, t.ctx, new Date('2026-10-08T12:00:00.000Z'))
    await writeLines(paths.turns, [
      turn('2026-10-08T11:59:00.000Z'),
      turn('2026-10-08T12:01:00.000Z', { ok: false, error: 'ENOENT /Users/espen/Documents/A6/x.json' }),
    ])
    await writeLines(paths.feedback, [
      rating('2026-10-08T11:00:00.000Z'),
      rating('2026-10-08T12:02:00.000Z'),
    ])
    const beta = fakeBeta()
    const result = await sendDiagnostics(t.vault, { fetchImpl: beta.fetch, now: new Date('2026-10-08T12:05:00.000Z') }, t.ctx)
    expect(result.sent).toBe(true)
    expect(beta.calls).toHaveLength(1)
    const { url, body } = beta.calls[0]
    expect(url).toBe(`${ORIGIN}${INGEST_PATH}`)
    expect(body.installId).toMatch(/^[0-9a-f-]{36}$/)
    expect(body.client.app).toBe('a6-local')
    expect(body.turns).toHaveLength(1)
    expect(body.feedback).toHaveLength(1)

    const sent = JSON.stringify(body)
    expect(sent).not.toContain('my secret board idea')
    expect(sent).not.toContain('Em reply text')
    expect(sent).not.toContain('project-kiln')
    expect(sent).not.toContain('/Users/espen')
    expect(body.turns[0].surface).toBe('project')
    expect(body.turns[0].error).toBe('ENOENT <path>')
    expect(sent).not.toContain('x.json')
    expect(body.feedback[0]).toMatchObject({ verdict: 'down', note: 'it moved my notes' })
  })

  it('moves the cursor only when Beta accepts, and waits between sends', async () => {
    const t = await setup()
    const paths = appDataPaths(t.vault, t.env, 'linux')
    await setDiagnosticsEnabled(t.vault, true, t.ctx, new Date('2026-10-08T12:00:00.000Z'))
    await writeLines(paths.turns, [turn('2026-10-08T12:01:00.000Z')])

    const down = fakeBeta({ status: 503 })
    const failed = await sendDiagnostics(t.vault, { fetchImpl: down.fetch, now: new Date('2026-10-08T12:05:00.000Z') }, t.ctx)
    expect(failed.lastRun.ok).toBe(false)

    const up = fakeBeta()
    const soon = await sendDiagnostics(t.vault, { fetchImpl: up.fetch, now: new Date('2026-10-08T12:06:00.000Z') }, t.ctx)
    expect(soon.reason).toBe('not-due')

    const later = new Date(Date.parse('2026-10-08T12:05:00.000Z') + SEND_EVERY_MS)
    const retried = await sendDiagnostics(t.vault, { fetchImpl: up.fetch, now: later }, t.ctx)
    expect(retried.sent).toBe(true)
    expect(up.calls[0].body.turns).toHaveLength(1)

    const again = await sendDiagnostics(t.vault, { fetchImpl: up.fetch, now: later, force: true }, t.ctx)
    expect(again.sent).toBe(false)
    expect(up.calls).toHaveLength(1)
  })

  it('keeps a fresh opt-in start when the switch flips during a send', async () => {
    const t = await setup()
    const paths = appDataPaths(t.vault, t.env, 'linux')
    await setDiagnosticsEnabled(t.vault, true, t.ctx, new Date('2026-10-08T12:00:00.000Z'))
    await writeLines(paths.turns, [turn('2026-10-08T12:01:00.000Z'), turn('2026-10-08T12:20:00.000Z')])
    const flipping = {
      fetch: async () => {
        await setDiagnosticsEnabled(t.vault, false, t.ctx)
        await setDiagnosticsEnabled(t.vault, true, t.ctx, new Date('2026-10-08T12:30:00.000Z'))
        return { ok: true, status: 201, json: async () => ({}) }
      },
    }
    await sendDiagnostics(t.vault, { fetchImpl: flipping.fetch, now: new Date('2026-10-08T12:05:00.000Z') }, t.ctx)
    const state = await readDiagnosticsState(t.vault, t.ctx)
    expect(state.cursor.turns).toBe('2026-10-08T12:30:00.000Z')
  })

  it('stops sending as soon as it is turned off', async () => {
    const t = await setup()
    const paths = appDataPaths(t.vault, t.env, 'linux')
    await setDiagnosticsEnabled(t.vault, true, t.ctx, new Date('2026-10-08T12:00:00.000Z'))
    await setDiagnosticsEnabled(t.vault, false, t.ctx)
    await writeLines(paths.turns, [turn('2026-10-08T12:01:00.000Z')])
    const beta = fakeBeta()
    expect((await sendDiagnostics(t.vault, { fetchImpl: beta.fetch, force: true }, t.ctx)).reason).toBe('off')
    expect(beta.calls).toHaveLength(0)
  })

  it('serves the switch over the local API, off by default', async () => {
    const t = await setup()
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0 })
    clean.push(() => started.close())
    const base = `http://127.0.0.1:${started.port}/api/diagnostics`

    const initial = await (await fetch(`${base}/status`)).json()
    expect(initial).toMatchObject({ enabled: false, origin: ORIGIN, lastRun: null })

    const notJson = await fetch(`${base}/settings`, { method: 'POST', body: 'enabled=true' })
    expect(notJson.status).toBe(415)

    const on = await fetch(`${base}/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })
    expect((await on.json()).enabled).toBe(true)
  })
})

describe('diagnostics shapes', () => {
  it('keeps dream rows whole and drops turn text', () => {
    expect(toSharedTurn({ v: 1, kind: 'dream', at: 'x', scope: 'day', chars: 10 })).toEqual({ v: 1, kind: 'dream', at: 'x', scope: 'day', chars: 10 })
    const shared = toSharedTurn(turn('x', { surfaceId: 'daily-2026-10-08' }))
    expect(shared.surface).toBe('daily')
    expect(shared).not.toHaveProperty('userPreview')
    expect(shared).not.toHaveProperty('thread')
  })

  it('hashes message ids and leaves out Em replies', () => {
    const shared = toSharedFeedback(rating('2026-10-08T12:00:00.000Z'))
    expect(shared.message).toMatch(/^[0-9a-f]{16}$/)
    expect(shared).not.toHaveProperty('outputPreview')
    expect(shared).not.toHaveProperty('sessionId')
  })

  it('takes every path, URL and file name out of errors', () => {
    expect(scrubError('at C:\\Users\\Ava\\A6\\x')).toBe('at <path>')
    expect(scrubError("open '/var/folders/ab/T/a6-1/board.json' failed")).toBe("open '<path>' failed")
    expect(scrubError('fetch https://a-6.org/api/x?y=1 failed')).toBe('fetch <url> failed')
    expect(scrubError('could not parse kiln-firings.json')).toBe('could not parse <file>')
    expect(scrubError('A6 Beta answered HTTP 503 on v0.1.0')).toBe('A6 Beta answered HTTP 503 on v0.1.0')
    expect(scrubError(null)).toBe(null)
  })

  it('sends only allowlisted journal fields', () => {
    const shared = toSharedTurn(turn('x', { futureField: 'board text', jev: { status: 'keep' } }))
    expect(shared).not.toHaveProperty('futureField')
    expect(shared.jev).toEqual({ status: 'keep' })
    expect(toSharedTurn({ kind: 'something-new', at: 'x', text: 'secret' })).toBe(null)
    expect(toSharedTurn({ v: 1, kind: 'dream', at: 'x', scope: 'day', chars: 10, note: 'dream text' })).not.toHaveProperty('note')
  })

  it('sends how often the loop stepped in, as fixed names and whole counts only', () => {
    const shared = toSharedTurn(turn('x', {
      corrections: { board_change_round_forced: 2, board_check_line: 1, 'Board text here': 3, tool_recovery_note: 'the reply', outside_source_note: 0 },
    }))
    expect(shared.corrections).toEqual({ board_change_round_forced: 2, board_check_line: 1 })
    // A counted turn where nothing fired is sent as {}; a row without counts sends no field.
    expect(toSharedTurn(turn('x', { corrections: {} })).corrections).toEqual({})
    expect(toSharedTurn(turn('x'))).not.toHaveProperty('corrections')
    expect(toSharedTurn(turn('x', { corrections: 'board text' }))).not.toHaveProperty('corrections')
  })

  it('sends where the turn time went, as names and milliseconds only', () => {
    const shared = toSharedTurn(turn('x', {
      timing: { model: 'x/y', totalMs: 72_000, modelMs: 66_000, modelCalls: [40_000, 26_000], toolMs: 1500, tools: { canvas_bash: { n: 2, ms: 1500, note: 'board text' } }, prompt: 'secret' },
    }))
    expect(shared.timing).toEqual({ model: 'x/y', totalMs: 72_000, modelMs: 66_000, modelCalls: [40_000, 26_000], toolMs: 1500, tools: { canvas_bash: { n: 2, ms: 1500 } } })
    expect(toSharedTurn(turn('x', {}))).not.toHaveProperty('timing')
  })

  it('describes the last send in one line', () => {
    expect(describeDiagnosticsRun(null)).toBe('Nothing sent yet.')
    expect(describeDiagnosticsRun({ at: '2026-10-08T12:00:00.000Z', ok: true, turns: 0, feedback: 0 })).toMatch(/nothing new/)
    expect(describeDiagnosticsRun({ at: '2026-10-08T12:00:00.000Z', ok: true, turns: 2, feedback: 1 })).toMatch(/2 turns · 1 rating$/)
    expect(describeDiagnosticsRun({ at: '2026-10-08T12:00:00.000Z', ok: false, error: 'HTTP 503' })).toMatch(/Could not send/)
  })
})
