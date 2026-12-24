import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { initVault } from '../src/commands/init.js'
import { buildErrorReport } from '../src/lib/error-report.js'
import { recordError, resetErrorJournal } from '../src/lib/error-journal.js'
import { getPackageRoot } from '../src/lib/package-info.js'
import { appDataPaths } from '../src/lib/paths.js'
import {
  EGRESS_KINDS,
  EgressBlockedError,
  assertEgressAllowed,
  checkRedactedErrorReport,
  egressFetch,
} from '../src/runtime/outbound-egress.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const clean = []
beforeEach(() => resetErrorJournal())
afterEach(async () => {
  while (clean.length) await clean.pop()()
})

describe('outbound egress guard seam', () => {
  it('blocks every optional channel when its switch is off or disconnected', async () => {
    expect(EGRESS_KINDS).toEqual(['diagnostics', 'beta-trace', 'cloud-backup'])
    let calls = 0
    const fetchImpl = async () => { calls += 1; return { ok: true, status: 200 } }

    await expect(egressFetch('diagnostics', 'http://127.0.0.1/x', {}, { enabled: false, fetchImpl }))
      .rejects.toMatchObject({ name: 'EgressBlockedError', code: 'EGRESS_BLOCKED', kind: 'diagnostics' })
    await expect(egressFetch('beta-trace', 'http://127.0.0.1/x', {}, { enabled: false, fetchImpl }))
      .rejects.toMatchObject({ name: 'EgressBlockedError', code: 'EGRESS_BLOCKED', kind: 'beta-trace' })
    await expect(egressFetch('cloud-backup', 'http://127.0.0.1/x', {}, { connected: false, fetchImpl }))
      .rejects.toMatchObject({ name: 'EgressBlockedError', code: 'EGRESS_BLOCKED', kind: 'cloud-backup' })
    expect(() => assertEgressAllowed('unknown-channel', { enabled: true })).toThrow(EgressBlockedError)
    expect(calls).toBe(0)
  })

  it('allows each channel when explicitly enabled and notifies onEgress audit hook', async () => {
    const audit = []
    const fetchImpl = async (url, init) => ({ ok: true, status: 201, url, method: init.method })

    const diag = await egressFetch('diagnostics', 'http://127.0.0.1/api/diagnostics/ingest', { method: 'POST' }, {
      enabled: true,
      fetchImpl,
      onEgress: (event) => audit.push(event),
    })
    const trace = await egressFetch('beta-trace', 'http://127.0.0.1/api/traces/ingest', { method: 'POST' }, {
      enabled: true,
      fetchImpl,
      onEgress: (event) => audit.push(event),
    })
    const backup = await egressFetch('cloud-backup', 'http://127.0.0.1/api/sync/push-board', { method: 'POST' }, {
      connected: true,
      fetchImpl,
      onEgress: (event) => audit.push(event),
    })

    expect([diag.status, trace.status, backup.status]).toEqual([201, 201, 201])
    expect(audit.map((e) => [e.kind, e.method])).toEqual([
      ['diagnostics', 'POST'],
      ['beta-trace', 'POST'],
      ['cloud-backup', 'POST'],
    ])
  })

  it('detects unredacted leaks and passes redacted + deduplicated error journal reports', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)

    const apiKey = 'sk-or-v1-0123456789abcdef0123456789abcdef0123456789abcdef'
    const email = 'ava@private.example'
    const boardText = 'Kiln budget secret note'
    const leakCheck = checkRedactedErrorReport(
      { message: `open ${t.vault}/canvases/home.json for ${email} with ${apiKey} "${boardText}"` },
      { vaultRoot: t.vault, home: t.root, secrets: [apiKey], emails: [email], boardTexts: [boardText] },
    )
    expect(leakCheck.ok).toBe(false)
    expect(leakCheck.leaks).toEqual(expect.arrayContaining(['vaultRoot', 'home', 'secret', 'email', 'boardText', 'key-pattern', 'email-pattern']))

    const app = getPackageRoot().replace(/\/$/, '')
    const payload = {
      source: 'renderer',
      name: 'TypeError',
      message: `Failed on ${t.vault}/canvases/home.json for ${email} with ${apiKey} "${boardText} extra words"`,
      stack: `TypeError: boom\n    at renderBoard (${app}/src/pages/Board.jsx:42:9)`,
    }
    const at = new Date('2026-11-26T10:00:00.000Z')
    const first = recordError(t.vault, payload, t.ctx, at)
    const dup1 = recordError(t.vault, payload, t.ctx, new Date(at.getTime() + 1000))
    const dup2 = recordError(t.vault, payload, t.ctx, new Date(at.getTime() + 2000))
    expect(first).not.toBeNull()
    expect(dup1).toBeNull()
    expect(dup2).toBeNull()

    const rows = readFileSync(appDataPaths(t.vault, t.env, t.ctx.platform).errors, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    expect(rows).toHaveLength(1)
    const cleanCheck = checkRedactedErrorReport(rows[0], {
      vaultRoot: t.vault,
      home: t.root,
      secrets: [apiKey],
      emails: [email],
      boardTexts: [boardText],
    })
    expect(cleanCheck).toEqual({ ok: true, leaks: [] })

    const built = buildErrorReport(payload, { roots: { vaultRoot: t.vault, appRoot: app, home: t.root }, now: at })
    expect(checkRedactedErrorReport(built, {
      vaultRoot: t.vault,
      home: t.root,
      secrets: [apiKey],
      emails: [email],
      boardTexts: [boardText],
    })).toEqual({ ok: true, leaks: [] })
  })
})
