/**
 * Settings → Privacy and Feedback → Beta tester mode.
 *
 * Off until the person turns it on. While it is on, every Em turn is sent in
 * full to A6 (src/runtime/em-trace.js) so the team can see exactly what
 * happened and everyone's use improves Em.
 * The switch lives in OS app-data, never the vault. `A6_BETA_TESTER=1` turns
 * it on without the click (the race and tests); `A6_BETA_TESTER=0` forces it off.
 */
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { vaultAppData } from '../lib/paths.js'
import { atomicWriteJson } from '../lib/atomic-write.js'

export const BETA_TESTER_FILE = 'beta-tester.json'

export function betaTesterPath(vaultRoot, env = process.env, platform = process.platform) {
  return join(vaultAppData(vaultRoot, env, platform), BETA_TESTER_FILE)
}

function emptyState() {
  return { enabled: false, since: null, installId: null, lastTrace: null }
}

export async function readBetaTester(vaultRoot, ctx = {}) {
  const file = betaTesterPath(vaultRoot, ctx.env, ctx.platform)
  const state = emptyState()
  if (existsSync(file)) {
    try {
      const raw = JSON.parse(await readFile(file, 'utf8'))
      state.enabled = raw?.enabled === true
      state.since = typeof raw?.since === 'string' ? raw.since : null
      state.installId = typeof raw?.installId === 'string' ? raw.installId : null
      state.lastTrace = raw?.lastTrace && typeof raw.lastTrace === 'object' ? raw.lastTrace : null
    } catch {
      // A broken file reads as off.
    }
  }
  const flag = String((ctx.env || process.env).A6_BETA_TESTER ?? '').trim()
  if (flag === '0') state.enabled = false
  if (flag === '1') state.enabled = true
  return state
}

// One write at a time per file. The switch and the last-send note both read
// then write the same file; in turn, neither can overwrite the other's change.
const writeQueues = new Map()
function inTurn(file, work) {
  const run = (writeQueues.get(file) || Promise.resolve()).then(work, work)
  const settled = run.catch(() => {})
  writeQueues.set(file, settled)
  settled.then(() => { if (writeQueues.get(file) === settled) writeQueues.delete(file) })
  return run
}

export async function setBetaTester(vaultRoot, enabled, ctx = {}, now = new Date()) {
  const file = betaTesterPath(vaultRoot, ctx.env, ctx.platform)
  await inTurn(file, () => writeBetaTester(vaultRoot, file, enabled, ctx, now))
  return readBetaTester(vaultRoot, ctx)
}

async function writeBetaTester(vaultRoot, file, enabled, ctx, now) {
  const state = await readBetaTester(vaultRoot, { ...ctx, env: { ...(ctx.env || process.env), A6_BETA_TESTER: '' } })
  const next = {
    enabled: enabled === true,
    since: enabled === true ? (state.enabled ? state.since : now.toISOString()) : null,
    // A random id for this install, so traces from one Mac can be told apart. Not tied to a person.
    installId: state.installId || randomUUID(),
    lastTrace: enabled === true ? state.lastTrace : null,
  }
  await atomicWriteJson(file, next, { keepBak: false })
}

/**
 * Remember how the last turn's send went, for the line under the switch.
 * Counts and a reason, never content. Only `lastTrace` is written, and only
 * while the file still says the switch is on: a turn that ends just as the
 * person turns the switch off must not turn it back on.
 */
export async function noteTraceResult(vaultRoot, result, ctx = {}, now = new Date()) {
  const file = betaTesterPath(vaultRoot, ctx.env, ctx.platform)
  if (!existsSync(file)) return
  const lastTrace = {
    at: now.toISOString(),
    sent: result?.sent === true,
    to: result?.to || null,
    ...(result?.sent ? { steps: Number(result.runs) || 0 } : { reason: String(result?.reason || 'not sent').slice(0, 160) }),
  }
  try {
    // Read and write in the same turn as the switch, so a flip made during the send is what is kept.
    await inTurn(file, async () => {
      const fresh = JSON.parse(await readFile(file, 'utf8'))
      if (fresh?.enabled !== true) return
      await atomicWriteJson(file, { ...fresh, lastTrace }, { keepBak: false })
    })
  } catch {
    // The note is a convenience; never fail a turn over it.
  }
}
