import { afterEach, describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import { initVault } from '../src/commands/init.js'
import { deleteAppDataSqlite, doctor } from '../src/commands/doctor.js'
import { memoryLs } from '../src/commands/memory.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { startServer } from '../src/runtime/serve.js'
import { readTurnJournal } from '../src/runtime/turn-journal.js'
import { appendMemory } from '../src/vault/memory.js'
import { formatNote } from '../src/vault/dream-notes.js'
import { atomicWriteFile } from '../src/lib/atomic-write.js'
import { dreamNoteFile } from '../src/vault/dream-notes.js'
import { vaultPaths } from '../src/lib/paths.js'
import { rmTempRoot, tempCtx } from './helpers.js'

async function readSse(port, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api/muse/v2`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  return text
    .split('\n')
    .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
    .map((line) => JSON.parse(line.slice(6)))
}

function capturingLlm(seen, reply = 'Noted.') {
  return async ({ messages }) => {
    seen.push(messages)
    return { content: reply, toolCalls: [], streamed: false }
  }
}

/** Em saves a memory on the first round, then answers. */
function savingLlm(seen, args) {
  let round = 0
  return async ({ messages }) => {
    seen.push(messages)
    round += 1
    if (round === 1) return { content: '', toolCalls: [{ id: 'm1', name: 'memory', arguments: { action: 'save', ...args } }], streamed: false }
    return { content: 'Noted — I will remember that.', toolCalls: [], streamed: false }
  }
}

async function writeNote(vault, key, meta, body) {
  await atomicWriteFile(dreamNoteFile(vault, key), formatNote(meta, body))
}

describe('local Em memory', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((fn) => fn()))
  })

  async function setup(extraCtx = {}) {
    const t = await tempCtx()
    t.env.A6_JEV_PREFLIGHT = '0'
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    const started = await startServer(t.vault, { ...t.ctx, skipVite: true, port: 0, ...extraCtx })
    clean.push(async () => { await started.close() })
    return { t, started }
  }

  it('puts a vault fact into the system prompt as collaborator context, counts only in the journal', async () => {
    const seen = []
    const { t, started } = await setup({ llm: capturingLlm(seen) })
    await appendMemory(t.vault, 'facts', { id: 'f-ava', text: 'Daughter Ava is 14' })

    await readSse(started.port, { userMessage: 'plan the weekend', surfaceId: 'fresh-board', canvasContext: { shapes: [] } })

    const [stable, live] = seen[0]
    expect(live.content).toContain('## Collaborator Context')
    expect(live.content).toContain('Daughter Ava is 14')
    // Memory leads the live system message; the cached stable one never holds it.
    expect(live.content.indexOf('Daughter Ava is 14')).toBeLessThan(live.content.indexOf('## Current scene'))
    expect(stable.content).toContain('## What you can say is true')
    expect(stable.content).not.toContain('Daughter Ava is 14')

    const [row] = await readTurnJournal(t.vault, t.ctx)
    expect(row.memory).toMatchObject({ sections: ['collaborator'], capped: false })
    expect(row.memory.chars).toBeGreaterThan(0)
    expect(JSON.stringify(row)).not.toMatch(/Ava/)
  })

  it('adds nothing when memory is empty', async () => {
    const seen = []
    const { t, started } = await setup({ llm: capturingLlm(seen) })

    await readSse(started.port, { userMessage: 'hi there', surfaceId: 'home', canvasContext: { shapes: [] } })

    const system = `${seen[0][0].content}\n${seen[0][1].content}`
    expect(system).not.toMatch(/Background only|Collaborator Context|Conversation Context|Reminders/)
    const [row] = await readTurnJournal(t.vault, t.ctx)
    expect(row.memory).toEqual({ chars: 0, sections: [], capped: false })
  })

  it('does no per-turn extraction: no model call after the reply, no facts or episodes, no learn row', async () => {
    const seen = []
    let memoryCalls = 0
    const { t, started } = await setup({
      llm: capturingLlm(seen, 'Got it — Youth design at Meta.'),
      memoryFetch: async () => { memoryCalls += 1; throw new Error('per-turn extraction is off') },
      dreamFetch: async () => { memoryCalls += 1; throw new Error('no dream during a turn') },
    })

    const events = await readSse(started.port, {
      userMessage: 'I lead Youth design at Meta and my daughter Ava is 14',
      surfaceId: 'board-a',
      canvasContext: { shapes: [] },
    })
    expect(events.some((e) => e.type === 'done' && e.conversationPersisted)).toBe(true)
    await new Promise((r) => setTimeout(r, 150))
    expect(memoryCalls).toBe(0)
    expect(seen).toHaveLength(1)
    expect(await readFile(vaultPaths(t.vault).facts, 'utf8').catch(() => '')).toBe('')
    expect(await readFile(vaultPaths(t.vault).episodes, 'utf8').catch(() => '')).toBe('')
    const rows = await readTurnJournal(t.vault, t.ctx)
    expect(rows.some((row) => row.kind === 'learn')).toBe(false)
  })

  it('keeps the explicit memory tool: "remember this" lands in the vault and in the next turn', async () => {
    const seen = []
    const { t, started } = await setup({ llm: savingLlm(seen, { content: 'Glaze firing is on Tuesday at the studio', type: 'goal' }) })

    const events = await readSse(started.port, { userMessage: 'Good to remember for future sessions: glaze firing is Tuesday', surfaceId: 'home', canvasContext: { shapes: [] } })
    expect(events.some((e) => e.type === 'memory_saved')).toBe(true)
    const facts = await readFile(vaultPaths(t.vault).facts, 'utf8')
    expect(facts).toMatch(/Glaze firing is on Tuesday/)
    expect(facts).toMatch(/"source":"explicit_tool"/)

    // A reminder, the same way.
    const reminderSeen = []
    const second = await setup({ llm: savingLlm(reminderSeen, { content: 'Wake-up call at 6am for the kiln', type: 'reminder' }) })
    await readSse(second.started.port, { userMessage: 'remind me: 6am kiln check', surfaceId: 'home', canvasContext: { shapes: [] } })
    await readSse(second.started.port, { userMessage: 'morning', surfaceId: 'home', canvasContext: { shapes: [] } })
    const next = reminderSeen.at(-1)[1].content
    expect(next).toContain('## Reminders')
    expect(next).toContain('Wake-up call at 6am for the kiln')

    await readSse(started.port, { userMessage: 'what is coming up?', surfaceId: 'home', canvasContext: { shapes: [] } })
    const system = seen.at(-1)[1].content
    expect(system).toContain('## Collaborator Context')
    expect(system).toContain('Goal: Glaze firing is on Tuesday at the studio')

    await deleteAppDataSqlite(t.vault, t.ctx)
    const report = await doctor(t.vault, { rebuild: true }, t.ctx)
    expect(report.errors).toEqual([])
    const listed = await memoryLs(t.vault, 'facts', t.ctx)
    expect(listed.some((row) => row.content === 'Glaze firing is on Tuesday at the studio')).toBe(true)
  })

  it('reads yesterday\'s daily note and last week\'s weekly note into recall, edited text included', async () => {
    const seen = []
    // Wednesday 2026-09-30, 10:00 in Oslo.
    const { t, started } = await setup({ llm: capturingLlm(seen), clock: () => new Date('2026-09-30T08:00:00Z'), timeZone: 'Europe/Oslo' })
    await writeNote(t.vault, '2026-W39', { a6: 'weekly-note', week: '2026-W39' }, '# Week 39\n\n## Themes\n- Pottery: bisque and glaze firing\n- The PM role in an AI world\n\n## Open threads\n- Glaze test results')
    await writeNote(t.vault, '2026-09-29', { a6: 'daily-note', date: '2026-09-29' }, '# Tuesday\n\n## What you worked on\n- Reading about AI and the PM role\n\n## Open threads / follow-ups\n- 6am kiln check')
    // The person edited Monday's note after A6 wrote it.
    const monday = dreamNoteFile(t.vault, '2026-09-28')
    await writeNote(t.vault, '2026-09-28', { a6: 'daily-note', date: '2026-09-28' }, '# Monday\n\n## What you worked on\n- Design leadership reflection')
    const text = await readFile(monday, 'utf8')
    await atomicWriteFile(monday, text.replace('Design leadership reflection', 'Design leadership reflection (my edit: coaching, not managing)'))

    await readSse(started.port, { userMessage: 'where were we?', surfaceId: 'home', canvasContext: { shapes: [] } })
    const system = seen[0][1].content
    expect(system).toContain('## Last week (2026-W39, weekly note)')
    expect(system).toContain('Themes: Pottery: bisque and glaze firing; The PM role in an AI world')
    expect(system).toContain('## Yesterday (Tue, Sep 29, daily note)')
    expect(system).toContain('Open: 6am kiln check')
    const [row] = await readTurnJournal(t.vault, t.ctx)
    expect(row.memory.sections).toEqual(['week', 'this_week', 'yesterday'])
    // Monday's note is "this week so far", read as the person edited it.
    expect(system).toContain('- Mon: Design leadership reflection (my edit: coaching, not managing)')
    expect(row.memory.chars).toBeLessThanOrEqual(1600)
    expect(JSON.stringify(row)).not.toMatch(/Pottery|kiln/)

    // No weekly note: last week drops out; this week so far and yesterday stay.
    await readFile(dreamNoteFile(t.vault, '2026-W39'))
    const { rm } = await import('node:fs/promises')
    await rm(dreamNoteFile(t.vault, '2026-W39'))
    await readSse(started.port, { userMessage: 'and this week?', surfaceId: 'home', canvasContext: { shapes: [] } })
    const second = seen[1][1].content
    expect(second).not.toContain('## Last week')
    expect(second).toContain('## This week so far (daily notes)')
    expect(second).toContain('## Yesterday (Tue, Sep 29, daily note)')
  })
})
