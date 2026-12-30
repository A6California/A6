import { readFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { vaultPaths } from '../src/lib/paths.js'
import { renameBoard } from '../src/storage/store.js'
import { createJobRunner } from '../src/runtime/job-runner.js'
import {
  checkInCardOps,
  parseCheckInTime,
  runCheckInTool,
  takeDueCheckIns,
} from '../src/runtime/check-ins.js'
import { readVaultCheckIns, readVaultSchedules, writeVaultCheckIns, writeVaultSchedules } from '../src/vault/schedules.js'
import { desktopJobNotification } from '../src/desktop/job-notify.js'
import { checkInNotificationText, inAppCheckInNotice } from '../src/services/museJobDelivery.js'
import { createVaultKv } from '../src/runtime/vault-kv.js'
import { getEmJob } from '../server/agent-v2/jobs/museJobStore.js'
import { matchMarkdownSkillFromUserText } from '../server/agent-v2/skills/skillMatch.js'
import { getVisibleSkillInventory } from '../server/agent-v2/skills/index.js'
import { localCapabilityAccess } from '../src/runtime/local-skills.js'
import { localTurnTools } from '../src/runtime/local-turn-tools.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const ZONE = 'America/Los_Angeles'
// Friday Nov 20 2026, 10:00 AM in Los Angeles.
const MORNING = new Date('2026-11-20T18:00:00Z')

const clean = []
afterEach(async () => {
  while (clean.length) await clean.pop()()
})

async function vault() {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  await initVault(t.vault, t.ctx)
  return t
}

function eventsStub({ listening = true } = {}) {
  const seen = []
  const stub = { emit: (event) => seen.push(event), listening: () => stub.on, on: listening, seen }
  return stub
}

async function runner(t, { now, events }) {
  let clock = now
  const r = createJobRunner({
    vaultRoot: t.vault,
    ctx: t.ctx,
    events,
    clock: () => clock,
    tick: async () => ({ idle: true }),
    scan: async () => [],
    dreamer: null,
    cloudBackup: null,
    diagnostics: null,
    bugReports: null,
    idleMs: 60_000,
  })
  clean.push(() => r.stop())
  return { r, setNow: (next) => { clock = next } }
}

describe('check-in time', () => {
  const at = (phrase, now = MORNING) => parseCheckInTime(phrase, { now, zone: ZONE })

  it('reads end of day as 5:00 PM local and says so', () => {
    const got = at('end of day')
    expect(got.dueAt.toISOString()).toBe('2026-11-21T01:00:00.000Z')
    expect(got.assumed).toMatch(/5:00 PM/)
  })

  it('reads a bare 3 as 3:00 PM, and the other usual forms', () => {
    expect(at('3').dueAt.toISOString()).toBe('2026-11-20T23:00:00.000Z')
    expect(at('at 3pm').dueAt.toISOString()).toBe('2026-11-20T23:00:00.000Z')
    expect(at('15:30').dueAt.toISOString()).toBe('2026-11-20T23:30:00.000Z')
    expect(at('tomorrow 9am').dueAt.toISOString()).toBe('2026-11-21T17:00:00.000Z')
    expect(at('monday 10:30am').dueAt.toISOString()).toBe('2026-11-23T18:30:00.000Z')
    expect(at('in 2 minutes').dueAt.toISOString()).toBe('2026-11-20T18:02:00.000Z')
    expect(at('2026-11-24 08:00').dueAt.toISOString()).toBe('2026-11-24T16:00:00.000Z')
  })

  it('refuses a past time and one it cannot read, without guessing', () => {
    const late = new Date('2026-11-21T00:30:00Z') // 4:30 PM
    expect(at('3pm', late)).toMatchObject({ past: true })
    expect(at('3pm', late).error).toMatch(/already past/)
    expect(at('9am', MORNING).error).toMatch(/already past/)
    expect(at('whenever').error).toMatch(/cannot read/)
    expect(at('').error).toBeTruthy()
  })
})

describe('check_in tool', () => {
  it('sets one in the vault and answers with the saved time, words and board', async () => {
    const t = await vault()
    const set = await runCheckInTool(
      { action: 'set', at: 'end of day', words: 'check back on the list: what got done, how did it work' },
      { vaultRoot: t.vault, surfaceId: 'daily-2026-11-20', now: MORNING, zone: ZONE, ctx: t.ctx },
    )
    expect(set.ok).toBe(true)
    expect(set.checkIn.when).toBe('today at 5:00 PM (PST)')
    expect(set.confirm).toContain('today at 5:00 PM (PST)')
    expect(set.confirm).toContain('only while A6 is open')
    expect(set.assumed).toMatch(/5:00 PM/)
    const saved = await readVaultCheckIns(t.vault)
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ dueAt: '2026-11-21T01:00:00.000Z', timezone: ZONE, surfaceId: 'daily-2026-11-20' })
    // Plain JSON in the vault, next to the recurring schedules.
    const file = JSON.parse(await readFile(vaultPaths(t.vault).schedules, 'utf8'))
    expect(file.checkIns[0].words).toContain('what got done')
  })

  it('refuses a past time', async () => {
    const t = await vault()
    const result = await runCheckInTool({ action: 'set', at: '8am', words: 'x' }, { vaultRoot: t.vault, surfaceId: 'home', now: MORNING, zone: ZONE, ctx: t.ctx })
    expect(result.error).toMatch(/already past/)
    expect(await readVaultCheckIns(t.vault)).toHaveLength(0)
  })

  it('lists and cancels; a cancelled one never fires', async () => {
    const t = await vault()
    const opts = { vaultRoot: t.vault, surfaceId: 'home', now: MORNING, zone: ZONE, ctx: t.ctx }
    const set = await runCheckInTool({ action: 'set', at: '3', words: 'call the print shop' }, opts)
    expect((await runCheckInTool({ action: 'list' }, opts)).checkIns.map((c) => c.words)).toEqual(['call the print shop'])
    const cancel = await runCheckInTool({ action: 'cancel', id: set.checkIn.id }, opts)
    expect(cancel.confirm).toMatch(/Cancelled.*print shop/)
    expect((await runCheckInTool({ action: 'list' }, opts)).checkIns).toEqual([])
    expect(await takeDueCheckIns(t.vault, new Date('2026-11-21T06:00:00Z'))).toEqual([])
  })

  it('calls the default home board Inbox in confirmations and fired notices, while respecting a renamed Inbox', async () => {
    const t = await vault()
    const set = await runCheckInTool(
      { action: 'set', at: '3', words: 'review the sketches' },
      { vaultRoot: t.vault, surfaceId: 'home', now: MORNING, zone: ZONE, ctx: t.ctx },
    )
    expect(set.ok).toBe(true)
    expect(set.checkIn.board).toBe('Inbox')
    expect(set.confirm).toContain('on “Inbox”')

    // Even a legacy check-in stored with boardTitle: "Home" announces as Inbox when it fires.
    await writeVaultCheckIns(t.vault, [{
      id: 'ci_legacy',
      dueAt: '2026-11-20T17:00:00.000Z',
      timezone: ZONE,
      surfaceId: 'home',
      boardTitle: 'Home',
      words: 'check legacy reminder',
    }])
    const events = eventsStub()
    const { r } = await runner(t, { now: MORNING, events })
    await r.start()
    await r.scanSchedules()
    const ready = events.seen.find((e) => e.type === 'job_ready')
    expect(ready).toMatchObject({ surfaceId: 'home', boardTitle: 'Inbox', href: '/home' })
    expect(checkInNotificationText(ready).body).toContain('check legacy reminder — on Inbox')
    expect(inAppCheckInNotice(ready, { desktop: false, focused: true }).body).toContain('— on Inbox')
    expect(desktopJobNotification(ready, { focused: false }).body).toContain('— on Inbox')

    // Renaming Inbox preserves the custom board name.
    await renameBoard(t.vault, { kind: 'home', id: 'home', title: 'Studio Inbox' }, t.ctx)
    const renamed = await runCheckInTool(
      { action: 'set', at: '3', words: 'check the kiln' },
      { vaultRoot: t.vault, surfaceId: 'home', now: MORNING, zone: ZONE, ctx: t.ctx },
    )
    expect(renamed.checkIn.board).toBe('Studio Inbox')
    expect(renamed.confirm).toContain('on “Studio Inbox”')
  })

  it('survives a recipe write to the same file', async () => {
    const t = await vault()
    await runCheckInTool({ action: 'set', at: '3', words: 'call the print shop' }, { vaultRoot: t.vault, surfaceId: 'home', now: MORNING, zone: ZONE, ctx: t.ctx })
    const state = await readVaultSchedules(t.vault)
    await writeVaultSchedules(t.vault, { enrollments: state.enrollments, userRecipes: [], drafts: [] })
    expect(await readVaultCheckIns(t.vault)).toHaveLength(1)
  })
})

describe('firing', () => {
  it('fires once at its time: one card for the board, one event, no model run', async () => {
    const t = await vault()
    await runCheckInTool({ action: 'set', at: '3', words: 'call the print shop' }, { vaultRoot: t.vault, surfaceId: 'project-print', now: MORNING, zone: ZONE, ctx: t.ctx })
    const events = eventsStub()
    const { r, setNow } = await runner(t, { now: MORNING, events })
    await r.start()
    await r.scanSchedules()
    expect(events.seen.filter((e) => e.type === 'job_ready')).toHaveLength(0)

    setNow(new Date('2026-11-20T23:00:30Z'))
    await r.scanSchedules()
    await r.scanSchedules()
    const ready = events.seen.filter((e) => e.type === 'job_ready')
    expect(ready).toHaveLength(1)
    expect(ready[0]).toMatchObject({ jobType: 'check-in', href: '/project/print', checkIn: { words: 'call the print shop', dueText: '3:00 PM', late: null } })
    const job = await getEmJob(createVaultKv(t.vault, t.ctx), 'local', ready[0].jobId)
    expect(job.status).toBe('done')
    expect(job.canvasQueue).toHaveLength(1)
    expect(job.canvasQueue[0].params.config.content).toContain('call the print shop')
    expect((await readVaultCheckIns(t.vault))[0].firedAt).toBeTruthy()
  })

  it('fires once on the next launch when A6 was closed at the time, and says when it was due', async () => {
    const t = await vault()
    await runCheckInTool({ action: 'set', at: 'end of day', words: 'check back on the Friday list' }, { vaultRoot: t.vault, surfaceId: 'home', now: MORNING, zone: ZONE, ctx: t.ctx })
    // A6 opens again at 8:15 PM.
    const events = eventsStub()
    const { r } = await runner(t, { now: new Date('2026-11-21T04:15:00Z'), events })
    await r.start()
    await r.scanSchedules()
    const ready = events.seen.filter((e) => e.type === 'job_ready')
    expect(ready).toHaveLength(1)
    expect(ready[0].checkIn.late).toBe('This was due at 5:00 PM; A6 was closed then.')
    expect(checkInNotificationText(ready[0]).body).toContain('This was due at 5:00 PM')
    await r.stop()

    const again = eventsStub()
    const second = await runner(t, { now: new Date('2026-11-21T05:00:00Z'), events: again })
    await second.r.start()
    await second.r.scanSchedules()
    expect(again.seen.filter((e) => e.type === 'job_ready')).toHaveLength(0)
  })

  it('waits while nothing listens, so a launch catch-up is not announced to nobody', async () => {
    const t = await vault()
    await writeVaultCheckIns(t.vault, [{ id: 'ci_1', dueAt: '2026-11-20T17:00:00.000Z', timezone: ZONE, surfaceId: 'home', words: 'stretch' }])
    const events = eventsStub({ listening: false })
    const { r } = await runner(t, { now: MORNING, events })
    await r.start()
    await r.scanSchedules()
    expect(events.seen).toHaveLength(0)
    events.on = true
    await r.scanSchedules()
    expect(events.seen.filter((e) => e.type === 'job_ready')).toHaveLength(1)
  })

  it('puts a late line on the card', () => {
    const [op] = checkInCardOps({ id: 'ci_2', dueAt: '2026-11-20T17:00:00.000Z', timezone: ZONE, words: 'stretch' }, new Date('2026-11-21T18:00:00Z'))
    expect(op.params.config.content).toMatch(/Check back · 9:00 AM\nstretch\n\nThis was due yesterday at 9:00 AM/)
  })
})

describe('delivery', () => {
  const event = {
    type: 'job_ready', jobType: 'check-in', jobId: 'j1', surfaceId: 'project-print', href: '/project/print',
    title: 'call the print shop', boardTitle: 'Print', checkIn: { words: 'call the print shop', dueText: '3:00 PM', late: null },
  }

  it('A6 behind: a Mac notification that opens the board; no in-app notice', () => {
    expect(desktopJobNotification(event, { focused: false })).toMatchObject({ title: 'Check-in · 3:00 PM', body: 'call the print shop — on Print', route: '/project/print' })
    expect(inAppCheckInNotice(event, { desktop: true, focused: false })).toBeNull()
  })

  it('A6 in front: no Mac notification; the same notice inside the app', () => {
    expect(desktopJobNotification(event, { focused: true })).toBeNull()
    expect(inAppCheckInNotice(event, { desktop: true, focused: true })).toMatchObject({ title: 'Check-in · 3:00 PM', route: '/project/print' })
    expect(inAppCheckInNotice(event, { desktop: true, focused: true, onBoard: true }).route).toBeNull()
    expect(inAppCheckInNotice({ ...event, jobType: 'research' }, { desktop: true, focused: true })).toBeNull()
  })
})

describe('the check-ins skill', () => {
  it('is visible locally, hidden on hosted, and brings check_in', () => {
    expect(getVisibleSkillInventory({ capabilityAccess: localCapabilityAccess() }).builtIn).toContain('check-ins')
    expect(getVisibleSkillInventory({ userEmail: 'someone@example.com' }).builtIn).not.toContain('check-ins')
    expect(localTurnTools({ capabilityAccess: localCapabilityAccess() }).map((tool) => tool.function.name)).toContain('check_in')
  })

  it('routes the real asks to it', () => {
    expect(matchMarkdownSkillFromUserText('simple friday list - give me a reminder to check back on the list end of day (what got done, how did it work..)')?.skillId).toBe('check-ins')
    expect(matchMarkdownSkillFromUserText('can you ping me at 3 to call the print shop')?.skillId).toBe('check-ins')
  })
})
