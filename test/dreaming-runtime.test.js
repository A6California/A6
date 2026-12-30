import { afterEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { initVault } from '../src/commands/init.js'
import { vaultPaths } from '../src/lib/paths.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { appendTurnJournal, readTurnJournal } from '../src/runtime/turn-journal.js'
import { listDreamNoteKeys, readDreamNote } from '../src/vault/dream-notes.js'
import { writeJsonl } from '../src/vault/memory.js'
import { writeDreamNote } from '../src/vault/dream-notes.js'
import { createVaultKv } from '../src/runtime/vault-kv.js'
import { formatDreamRow } from '../src/runtime/jev-watch.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const OSLO = 'Europe/Oslo' // UTC+2 in September

const clean = []
afterEach(async () => {
  while (clean.length) await clean.pop()()
})

/** A mocked model: answers the daily or weekly prompt with a fixed JSON note. */
function mockModel({ fail = false, weeklyReplies = null } = {}) {
  const calls = []
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    const system = body.messages[0].content
    const weekly = /weekly note/.test(system)
    calls.push({ url, weekly, body })
    const scripted = weekly && weeklyReplies ? weeklyReplies[Math.min(calls.filter((c) => c.weekly).length - 1, weeklyReplies.length - 1)] : null
    const content = scripted !== null ? scripted : fail
      ? '{"worked_on": ["Bisque firing'
      : JSON.stringify(weekly
        ? { themes: ['Pottery: bisque then glaze'], progress: ['Bisque firing done'], recurring: ['Reading on AI and the PM role'], faded: [], open_threads: ['Glaze test results'] }
        : { worked_on: ['Pottery bisque firing at the studio'], open_threads: ['Check the kiln at 6am'], decisions: [], remember: [], energy: '' })
    return new Response(JSON.stringify({
      choices: [{ message: { content }, finish_reason: fail ? 'length' : 'stop' }],
      usage: { prompt_tokens: 1800, completion_tokens: 140, cost: 0.0011 },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return { calls, fetchImpl }
}

async function vault() {
  const t = await tempCtx()
  t.env.A6_DREAMING = '1'
  t.env.A6_JEV_PREFLIGHT = '0'
  clean.push(() => rmTempRoot(t.root))
  await initVault(t.vault, t.ctx)
  await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
  return t
}

/** One Em exchange on a board at a given instant: thread + journal row, as a real turn leaves them. */
async function seedTurn(t, { surfaceId, at, user, em }) {
  const file = join(vaultPaths(t.vault).threads, `${surfaceId}.jsonl`)
  const { readJsonl } = await import('../src/vault/memory.js')
  const rows = await readJsonl(file)
  await writeJsonl(file, [...rows, { role: 'user', content: user }, { role: 'assistant', content: em }])
  await appendTurnJournal(t.vault, { surfaceId, userMessage: user, ok: true, now: new Date(at), boardNote: { added: 2 } }, t.ctx)
}

async function launch(t, clock, model) {
  const started = await startServer(t.vault, {
    ...t.ctx,
    skipVite: true,
    port: 0,
    timeZone: OSLO,
    dreamFetch: model.fetchImpl,
    jobRunnerOptions: { idleMs: 50, clock },
  })
  let closed = null
  const close = () => (closed ||= started.close())
  clean.push(close)
  await started.jobRunner.dreamsSettled()
  return { started, close }
}

async function dreamRows(t) {
  return (await readTurnJournal(t.vault, t.ctx)).filter((row) => row.kind === 'dream')
}

describe('dreaming in the running app', () => {
  it('03:59 → nothing; 04:01 → yesterday once; relaunch → nothing; Monday → weekly roll-up', async () => {
    const t = await vault()
    const model = mockModel()
    // Thursday Sep 24 (week 39): pottery on Home, a line on the daily board.
    await seedTurn(t, { surfaceId: 'home', at: '2026-09-24T08:00:00Z', user: 'Bisque firing today at the studio, cone 04', em: 'Good luck with the firing.' })
    await seedTurn(t, { surfaceId: 'daily-2026-09-24', at: '2026-09-24T18:30:00Z', user: 'remind me to check the kiln at 6am', em: 'I will remind you at 6am.' })

    // Friday 03:59 in Oslo: Thursday is still "tonight".
    let now = new Date('2026-09-25T01:59:00Z')
    const first = await launch(t, () => now, model)
    expect(model.calls).toHaveLength(0)
    expect((await listDreamNoteKeys(t.vault)).days).toEqual([])

    // Left open overnight: the minute scan at 04:00 dreams Thursday.
    now = new Date('2026-09-25T02:00:30Z')
    await first.started.jobRunner.scanSchedules()
    await first.started.jobRunner.dreamsSettled()
    expect(model.calls).toHaveLength(1)
    expect((await listDreamNoteKeys(t.vault)).days).toEqual(['2026-09-24'])
    await first.close()

    // Launch at 04:01: already dreamed, nothing to do (and no double run on the next minute scan).
    now = new Date('2026-09-25T02:01:00Z')
    const second = await launch(t, () => now, model)
    await second.started.jobRunner.scanSchedules()
    await second.started.jobRunner.dreamsSettled()
    expect(model.calls).toHaveLength(1)
    await second.close()

    const note = await readDreamNote(t.vault, '2026-09-24')
    expect(note.meta).toMatchObject({ a6: 'daily-note', date: '2026-09-24', chats: 2, boards: 2 })
    expect(note.body).toContain('# Thursday, September 24, 2026')
    expect(note.body).toContain('## What you worked on\n- Pottery bisque firing at the studio')
    expect(note.body).toContain('## Open threads / follow-ups\n- Check the kiln at 6am')
    expect(note.body).not.toContain('## Decisions') // empty sections are left out
    // The model saw both boards' exchanges and the board-change counts.
    const input = model.calls[0].body.messages[1].content
    expect(input).toContain('### Inbox [board: home]')
    expect(input).not.toContain('Home board')
    expect(input).toContain('You: Bisque firing today at the studio, cone 04')
    expect(input).toContain('You: remind me to check the kiln at 6am')
    expect(input).toContain('you added 2 item(s)')
    expect(model.calls[0].body.reasoning).toEqual({ effort: 'minimal' })
    expect(model.calls[0].body.max_tokens).toBe(2000)

    // Saturday activity, then the Monday 04:01 launch: Saturday's note, then week 39.
    await seedTurn(t, { surfaceId: 'home', at: '2026-09-26T09:00:00Z', user: 'Reading about AI and the PM role, tea, sketch mode', em: 'Nice setup.' })
    now = new Date('2026-09-28T02:01:00Z')
    const monday = await launch(t, () => now, model)
    await monday.close()
    expect(model.calls.map((call) => call.weekly)).toEqual([false, false, true])
    const keys = await listDreamNoteKeys(t.vault)
    expect(keys).toEqual({ days: ['2026-09-24', '2026-09-26'], weeks: ['2026-W39'] })
    const weekly = await readDreamNote(t.vault, '2026-W39')
    expect(weekly.body).toContain('# Week 39, 2026 (Sep 21 – Sep 27)')
    expect(weekly.body).toContain('## Themes\n- Pottery: bisque then glaze')
    expect(weekly.body).not.toContain('## Faded')
    expect(model.calls[2].body.messages[1].content).toContain('=== Thu, Sep 24 (2026-09-24)')

    // Counts only in the journal, and the watcher line.
    const rows = await dreamRows(t)
    expect(rows.map((row) => `${row.scope}:${row.key}:${row.status}`)).toEqual(['day:2026-09-24:ok', 'day:2026-09-26:ok', 'week:2026-W39:ok'])
    expect(rows[0]).toMatchObject({ chats: 2, promptTokens: 1800, completionTokens: 140, costUsd: 0.0011 })
    expect(JSON.stringify(rows)).not.toMatch(/Bisque|kiln|Pottery/)
    // No board card: no board files were written for the dream.
    const { existsSync } = await import('node:fs')
    expect(existsSync(join(vaultPaths(t.vault).daily, '2026-09-24.json'))).toBe(false)
  })

  it('writes no note on a bad reply, retries once on the next launch, then stops', async () => {
    const t = await vault()
    const model = mockModel({ fail: true })
    await seedTurn(t, { surfaceId: 'home', at: '2026-09-24T08:00:00Z', user: 'Bisque firing today', em: 'Good luck.' })
    const now = new Date('2026-09-25T06:00:00Z')

    const a = await launch(t, () => now, model)
    await a.started.jobRunner.scanSchedules() // same launch: no retry
    await a.started.jobRunner.dreamsSettled()
    await a.close()
    expect(model.calls).toHaveLength(1)
    expect((await listDreamNoteKeys(t.vault)).days).toEqual([])

    const b = await launch(t, () => now, model)
    await b.close()
    expect(model.calls).toHaveLength(2)

    const c = await launch(t, () => now, model)
    await c.close()
    expect(model.calls).toHaveLength(2)
    const rows = await dreamRows(t)
    expect(rows.map((row) => `${row.status}:${row.reason}`)).toEqual(['failed:parse-truncated', 'failed:parse-truncated'])
  })

  it('writes nothing for days without activity, and is off with A6_DREAMING=0', async () => {
    const t = await vault()
    const model = mockModel()
    const idle = await launch(t, () => new Date('2026-09-28T08:00:00Z'), model)
    await idle.close()
    expect(model.calls).toHaveLength(0)
    expect(await dreamRows(t)).toEqual([])

    await seedTurn(t, { surfaceId: 'home', at: '2026-09-27T08:00:00Z', user: 'Design leadership reflection', em: 'Tell me more.' })
    t.env.A6_DREAMING = '0'
    const off = await launch(t, () => new Date('2026-09-28T08:00:00Z'), model)
    await off.close()
    expect(model.calls).toHaveLength(0)
  })

  it('defaults dreaming OFF on a fresh vault with A6_DREAMING unset and runs once enabled in Settings → Experimental', async () => {
    const t = await tempCtx()
    delete t.env.A6_DREAMING
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const model = mockModel()
    await seedTurn(t, { surfaceId: 'home', at: '2026-09-24T08:00:00Z', user: 'Design leadership reflection', em: 'Tell me more.' })

    const off = await launch(t, () => new Date('2026-09-25T08:00:00Z'), model)
    await off.close()
    expect(model.calls).toHaveLength(0)

    const { setExperimentalSettings } = await import('../src/runtime/experimental-settings.js')
    await setExperimentalSettings(t.vault, { dreaming: true }, t.ctx)
    const on = await launch(t, () => new Date('2026-09-25T08:00:00Z'), model)
    await on.close()
    expect(model.calls).toHaveLength(1)
  })

  it('rolls up a week 8–14 days back even when one of its days fell out of the daily window; a failing week is retried once, then given up', async () => {
    const t = await vault()
    // Week 38 (Sep 14–20) has a daily note; Sep 16 failed once and is now outside the 7-day window.
    await writeDreamNote(t.vault, '2026-09-15', { meta: { date: '2026-09-15' }, body: '# Tue\n\n## What you worked on\n- Wedging clay for the new bowls' })
    await createVaultKv(t.vault, t.ctx).set('dream:state', { days: { '2026-09-16': { status: 'failed', failures: 1, launchId: 'old' } }, weeks: {} })
    const model = mockModel({ weeklyReplies: ['not json at all', '{"themes": ["cut off'] })
    const now = () => new Date('2026-09-28T06:00:00Z') // Monday 08:00 Oslo

    const a = await launch(t, now, model)
    await a.close()
    // No daily calls (no activity); week 38 is attempted although Sep 16 never got its retry.
    expect(model.calls.map((c) => c.weekly)).toEqual([true])
    const b = await launch(t, now, model)
    await b.close()
    expect(model.calls.map((c) => c.weekly)).toEqual([true, true])
    const c = await launch(t, now, model)
    await c.close()
    expect(model.calls).toHaveLength(2) // given up: never waits or retries again

    const rows = (await dreamRows(t)).filter((row) => row.scope === 'week')
    expect(rows.map((row) => [row.key, row.status, row.reason, row.final === true])).toEqual([
      ['2026-W38', 'failed', 'parse-no-json', false],
      ['2026-W38', 'failed', 'parse-truncated', true],
    ])
    expect(formatDreamRow(rows[1])).toBe('Dream    ✗ week 2026-W38 not written (parse-truncated) · gave up')
    expect(JSON.stringify(rows)).not.toMatch(/clay/)
    expect((await listDreamNoteKeys(t.vault)).weeks).toEqual([])
  })

  it('journals an empty weekly JSON as empty, writes no note and does not retry', async () => {
    const t = await vault()
    await writeDreamNote(t.vault, '2026-09-22', { meta: { date: '2026-09-22' }, body: '# Tue\n\n## What you worked on\n- A short check-in' })
    const model = mockModel({ weeklyReplies: [JSON.stringify({ themes: [], progress: [], recurring: [], faded: [], open_threads: [] })] })
    const now = () => new Date('2026-09-28T06:00:00Z')
    const a = await launch(t, now, model)
    await a.close()
    const b = await launch(t, now, model)
    await b.close()
    expect(model.calls.filter((c) => c.weekly)).toHaveLength(1)
    const rows = (await dreamRows(t)).filter((row) => row.scope === 'week')
    expect(rows.map((row) => `${row.key}:${row.status}:${row.reason}`)).toEqual(['2026-W39:empty:null'])
    expect((await listDreamNoteKeys(t.vault)).weeks).toEqual([])
  })
})
