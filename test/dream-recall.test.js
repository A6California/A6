import { afterEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { initVault } from '../src/commands/init.js'
import { vaultPaths } from '../src/lib/paths.js'
import { alignRowsToThread, gatherDay } from '../src/runtime/dream-sources.js'
import { localDay } from '../src/runtime/dream-days.js'
import { buildLocalMemoryPrompt, explicitMemories, MEMORY_RECALL_CHAR_BUDGET } from '../src/runtime/local-memory.js'
import { appendTurnJournal } from '../src/runtime/turn-journal.js'
import { normalizeDaily } from '../src/runtime/dreaming.js'
import { writeDreamNote } from '../src/vault/dream-notes.js'
import { writeJsonl } from '../src/vault/memory.js'
import { atomicWriteJson } from '../src/lib/atomic-write.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const OSLO = 'Europe/Oslo'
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

function storeWith(facts) {
  return { getFacts: async () => facts }
}

const long = (word, n) => Array.from({ length: n }, (_, i) => `${word} ${i + 1} with a fairly long description of what happened`)

describe('day sources', () => {
  it('lines journal rows up with the thread from the end, so a repeated "hi" lands on the right day', () => {
    const rows = [{ userPreview: 'hi' }, { userPreview: 'plan glaze' }, { userPreview: 'hi' }]
    const messages = [
      { role: 'user', content: 'hi' }, { role: 'assistant', content: 'Hello' },
      { role: 'user', content: 'plan glaze' }, { role: 'assistant', content: 'Sure' },
      { role: 'user', content: 'hi' }, { role: 'assistant', content: 'Hi again' },
    ]
    expect([...alignRowsToThread(rows, messages).entries()]).toEqual([[2, 4], [1, 2], [0, 0]])
  })

  it('reads only that day across boards, plus the daily board and explicit memories; a quiet day is empty', async () => {
    const t = await vault()
    const threads = vaultPaths(t.vault).threads
    await writeJsonl(join(threads, 'home.jsonl'), [
      { role: 'user', content: 'Old Tuesday question' }, { role: 'assistant', content: 'old answer' },
      { role: 'user', content: 'Reading about AI and the PM role' }, { role: 'assistant', content: 'What stands out?' },
    ])
    await appendTurnJournal(t.vault, { surfaceId: 'home', userMessage: 'Old Tuesday question', ok: true, now: new Date('2026-09-22T09:00:00Z') }, t.ctx)
    await appendTurnJournal(t.vault, { surfaceId: 'home', userMessage: 'Reading about AI and the PM role', ok: true, now: new Date('2026-09-27T09:00:00Z'), tools: ['create_shape'] }, t.ctx)
    await atomicWriteJson(join(vaultPaths(t.vault).daily, '2026-09-27.json'), { version: 2, shapes: { a: { id: 'a', type: 'note', props: { text: 'Tea, sketch mode' } } } })
    await writeJsonl(vaultPaths(t.vault).facts, [
      { id: 'f1', content: 'Glaze test on Tuesday', type: 'goal', source: 'explicit_tool', createdAt: '2026-09-27T10:00:00Z' },
      { id: 'f2', content: 'Inferred: likes tea', type: 'preference', source: 'turn_processor', createdAt: '2026-09-27T10:00:00Z' },
    ])
    const localDayOf = (d) => localDay(d, OSLO)

    const day = await gatherDay({ vaultRoot: t.vault, ctx: t.ctx, day: '2026-09-27', timeZone: OSLO, localDayOf })
    expect(day.empty).toBe(false)
    expect(day.text).toContain('You: Reading about AI and the PM role')
    expect(day.text).not.toContain('Old Tuesday question')
    expect(day.text).toContain('Em changed the board in 1 turn(s)')
    expect(day.text).toContain('- Tea, sketch mode')
    expect(day.text).toContain('(goal) Glaze test on Tuesday')
    expect(day.text).not.toContain('likes tea')
    expect(day.counts).toMatchObject({ chats: 1, boards: 1, boardItems: 1, remembered: 1 })

    const quiet = await gatherDay({ vaultRoot: t.vault, ctx: t.ctx, day: '2026-09-25', timeZone: OSLO, localDayOf })
    expect(quiet.empty).toBe(true)
  })

  it('counts change_board and canvas_bash_apply as board edits, but not read-only canvas_bash', async () => {
    const t = await vault()
    const threads = vaultPaths(t.vault).threads
    await writeJsonl(join(threads, 'home.jsonl'), [
      { role: 'user', content: 'Place three sticky notes' }, { role: 'assistant', content: 'Placed.' },
      { role: 'user', content: 'Search other boards for kiln notes' }, { role: 'assistant', content: 'Found them.' },
      { role: 'user', content: 'Fix typos across the board' }, { role: 'assistant', content: 'Applied.' },
    ])
    await appendTurnJournal(t.vault, { surfaceId: 'home', userMessage: 'Place three sticky notes', ok: true, now: new Date('2026-09-27T09:00:00Z'), tools: ['change_board'] }, t.ctx)
    await appendTurnJournal(t.vault, { surfaceId: 'home', userMessage: 'Search other boards for kiln notes', ok: true, now: new Date('2026-09-27T09:10:00Z'), tools: ['canvas_bash'] }, t.ctx)
    await appendTurnJournal(t.vault, { surfaceId: 'home', userMessage: 'Fix typos across the board', ok: true, now: new Date('2026-09-27T09:20:00Z'), tools: ['canvas_bash', 'canvas_bash_apply'] }, t.ctx)
    const localDayOf = (d) => localDay(d, OSLO)

    const day = await gatherDay({ vaultRoot: t.vault, ctx: t.ctx, day: '2026-09-27', timeZone: OSLO, localDayOf })
    expect(day.text).toContain('Em changed the board in 2 turn(s)')
    expect(day.counts.boardChanges).toBe(2)
  })
})

describe('recall assembly', () => {
  it('maps week + yesterday + explicit memories + reminders into one block under budget', async () => {
    const t = await vault()
    await writeDreamNote(t.vault, '2026-W39', { body: '# Week 39\n\n## Themes\n- Pottery\n- AI and the PM role\n\n## Open threads\n- Glaze results' })
    await writeDreamNote(t.vault, '2026-09-29', { body: '# Tue\n\n## What you worked on\n- Design leadership reflection\n\n## Energy / mode\nreading, tea, sketch mode' })
    const facts = [
      { id: 'a', content: 'Leads Youth design at Meta', type: 'identity', source: 'explicit_tool' },
      { id: 'b', content: 'Inferred: works late', type: 'identity', source: 'turn_processor', evidenceSurfaces: ['x', 'y'] },
      { id: 'c', content: 'Kiln check at 6am', type: 'reminder', source: 'explicit_tool' },
    ]
    const { text, stats } = await buildLocalMemoryPrompt({ vaultRoot: t.vault, surfaceStore: storeWith(facts), now: new Date('2026-09-30T08:00:00Z'), timeZone: OSLO })
    expect(stats.sections).toEqual(['week', 'yesterday', 'collaborator', 'reminders'])
    expect(text).toContain('Themes: Pottery; AI and the PM role')
    expect(text).toContain('## Yesterday (Tue, Sep 29, daily note)')
    expect(text).toContain('Mode: reading, tea, sketch mode')
    expect(text).toContain('- Leads Youth design at Meta')
    expect(text).not.toContain('works late') // inferred facts are no longer recalled
    expect(text).toContain('- Kiln check at 6am')
    expect(stats.chars).toBe(text.length)
    expect(stats.chars).toBeLessThanOrEqual(MEMORY_RECALL_CHAR_BUDGET)
  })

  it('Friday: adds "this week so far" from Mon–Wed notes, most recent first, deduped, yesterday separate, under budget', async () => {
    const t = await vault()
    await writeDreamNote(t.vault, '2026-W39', { body: '# Week 39\n\n## Themes\n- Pottery\n- AI and the PM role\n\n## Open threads\n- Taste workshop format' })
    await writeDreamNote(t.vault, '2026-09-28', { body: '# Mon\n\n## What you worked on\n- Glaze firing prep\n- Essay: PMs as editors, part one\n\n## Open threads / follow-ups\n- Taste workshop format' })
    await writeDreamNote(t.vault, '2026-09-29', { body: '# Tue\n\n## What you worked on\n- Essay: PMs as editors, part two\n\n## Open threads / follow-ups\n- Book the studio kiln for Thursday' })
    await writeDreamNote(t.vault, '2026-09-30', { body: '# Wed\n\n## What you worked on\n- Crit with the Youth team\n- Glaze firing prep\n\n## Open threads / follow-ups\n- Taste workshop format.' })
    await writeDreamNote(t.vault, '2026-10-01', { body: '# Thu\n\n## What you worked on\n- Glaze firing at the studio\n\n## Open threads / follow-ups\n- Pick up the kiln log' })
    const facts = [
      { id: 'a', content: 'Leads Youth design at Meta', type: 'identity', source: 'explicit_tool' },
      { id: 'r', content: 'Friday 6am: check the kiln', type: 'reminder', source: 'explicit_tool' },
    ]
    // Friday Oct 2, 10:00 Oslo.
    const { text, stats } = await buildLocalMemoryPrompt({ vaultRoot: t.vault, surfaceStore: storeWith(facts), now: new Date('2026-10-02T08:00:00Z'), timeZone: OSLO })
    expect(stats.sections).toEqual(['week', 'this_week', 'yesterday', 'collaborator', 'reminders'])
    const order = ['## Last week', '## This week so far', '## Yesterday (Thu, Oct 1', '## Collaborator Context', '## Reminders'].map((h) => text.indexOf(h))
    expect(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1]))).toBe(true)
    const block = text.slice(text.indexOf('## This week so far'), text.indexOf('## Yesterday'))
    const bullets = block.split('\n').filter((line) => line.startsWith('- '))
    expect(bullets).toEqual([
      '- Wed: Crit with the Youth team',
      '- Wed: Glaze firing prep',
      '- Wed, open: Taste workshop format.',
      '- Tue: Essay: PMs as editors, part two',
      '- Tue, open: Book the studio kiln for Thursday',
      '- Mon: Essay: PMs as editors, part one',
    ])
    expect(block).not.toMatch(/kiln log|Glaze firing at the studio/) // yesterday has its own section
    expect(text).toContain('Worked on: Glaze firing at the studio')
    expect(stats.chars).toBeLessThanOrEqual(MEMORY_RECALL_CHAR_BUDGET)
    expect(stats.capped).toBe(false)
  })

  it('Monday (and Tuesday): no "this week so far" section', async () => {
    const t = await vault()
    await writeDreamNote(t.vault, '2026-09-25', { body: '# Fri\n\n## What you worked on\n- Reading on AI and the PM role' })
    await writeDreamNote(t.vault, '2026-09-27', { body: '# Sun\n\n## What you worked on\n- Kiln check' })
    const monday = await buildLocalMemoryPrompt({ vaultRoot: t.vault, surfaceStore: storeWith([]), now: new Date('2026-09-28T08:00:00Z'), timeZone: OSLO })
    expect(monday.stats.sections).toEqual(['yesterday'])
    expect(monday.text).not.toContain('This week so far')
    await writeDreamNote(t.vault, '2026-09-28', { body: '# Mon\n\n## What you worked on\n- Glaze prep' })
    const tuesday = await buildLocalMemoryPrompt({ vaultRoot: t.vault, surfaceStore: storeWith([]), now: new Date('2026-09-29T08:00:00Z'), timeZone: OSLO })
    expect(tuesday.stats.sections).toEqual(['yesterday'])
  })

  it('over budget: trims this week so far first, then last week, then yesterday; never memories or reminders', async () => {
    const t = await vault()
    await writeDreamNote(t.vault, '2026-W39', { body: `# W\n\n## Themes\n${long('- theme', 6).join('\n')}` })
    for (const day of ['2026-09-28', '2026-09-29', '2026-09-30']) {
      await writeDreamNote(t.vault, day, { body: `# D\n\n## What you worked on\n${long(`- ${day} item`, 4).join('\n')}` })
    }
    await writeDreamNote(t.vault, '2026-10-01', { body: `# Thu\n\n## What you worked on\n${long('- thu', 6).join('\n')}` })
    const facts = [...long('fact', 6).map((content, i) => ({ id: `f${i}`, content, type: 'identity', source: 'user' })),
      ...long('reminder', 4).map((content, i) => ({ id: `r${i}`, content, type: 'reminder', source: 'explicit_tool' }))]
    const { stats } = await buildLocalMemoryPrompt({ vaultRoot: t.vault, surfaceStore: storeWith(facts), now: new Date('2026-10-02T08:00:00Z'), timeZone: OSLO })
    expect(stats.chars).toBeLessThanOrEqual(MEMORY_RECALL_CHAR_BUDGET)
    expect(stats.capped).toBe(true)
    expect(stats.sections).not.toContain('this_week')
    expect(stats.sections).toEqual(expect.arrayContaining(['collaborator', 'reminders']))
    // Yesterday outlives last week.
    if (!stats.sections.includes('yesterday')) expect(stats.sections).not.toContain('week')
  })

  it('caps each section and drops whole sections from the week down when over budget', async () => {
    const t = await vault()
    await writeDreamNote(t.vault, '2026-W39', { body: `# W\n\n## Themes\n${long('- theme', 12).join('\n')}` })
    await writeDreamNote(t.vault, '2026-09-29', { body: `# D\n\n## What you worked on\n${long('- item', 12).join('\n')}\n\n## Open threads / follow-ups\n${long('- open', 12).join('\n')}` })
    const facts = [...long('fact', 10).map((content, i) => ({ id: `f${i}`, content, type: 'identity', source: 'user' })),
      ...long('reminder', 10).map((content, i) => ({ id: `r${i}`, content, type: 'reminder', source: 'explicit_tool' }))]
    const { text, stats } = await buildLocalMemoryPrompt({ vaultRoot: t.vault, surfaceStore: storeWith(facts), now: new Date('2026-09-30T08:00:00Z'), timeZone: OSLO })
    expect(stats.chars).toBeLessThanOrEqual(MEMORY_RECALL_CHAR_BUDGET)
    expect(stats.capped).toBe(true)
    expect(stats.sections).not.toContain('week')
    expect(stats.sections).toContain('reminders')
    expect(text).not.toMatch(/theme 1/)
  })

  it('is empty with no notes and no explicit memories', async () => {
    const t = await vault()
    const out = await buildLocalMemoryPrompt({ vaultRoot: t.vault, surfaceStore: storeWith([]), now: new Date('2026-09-30T08:00:00Z'), timeZone: OSLO })
    expect(out).toEqual({ text: '', stats: { chars: 0, sections: [], capped: false } })
  })

  it('keeps only explicit or approved memories as collaborator context', () => {
    const out = explicitMemories([
      { id: '1', content: 'Name is Espen', type: 'identity', source: 'user' },
      { id: '2', content: 'Prefers warm grey', type: 'preference', source: 'turn_processor', status: 'candidate' },
      { id: '3', content: 'Ship the kiln log', type: 'goal', source: 'explicit_tool' },
      { id: '4', content: 'Approved thing', type: 'preference', source: 'turn_processor', status: 'approved' },
      { id: '5', content: 'Kiln 6am', type: 'reminder', source: 'explicit_tool' },
    ])
    expect(out.map((f) => f.content)).toEqual(['Name is Espen', 'Approved thing', 'Ship the kiln log'])
  })
})

// Notes are findable with canvas_bash under /canvases (test/canvas-bash.test.js).

describe('daily JSON shape', () => {
  it('validates and trims; wrong shapes are rejected', () => {
    expect(normalizeDaily({ hello: 1 })).toBeNull()
    expect(normalizeDaily([])).toBeNull()
    const out = normalizeDaily({ worked_on: ['- a', '', 'b', 'c', 'd', 'e', 'f', 'g'], energy: 'none' })
    expect(out.worked_on).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
    expect(out.energy).toBe('')
    expect(out.open_threads).toEqual([])
  })
})
