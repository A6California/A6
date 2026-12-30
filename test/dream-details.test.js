import { afterEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { initVault } from '../src/commands/init.js'
import { memoryDraft } from '../src/commands/memory.js'
import { vaultPaths } from '../src/lib/paths.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { renameBoard } from '../src/storage/store.js'
import { appendTurnJournal, readTurnJournal } from '../src/runtime/turn-journal.js'
import { boardLabel } from '../src/runtime/dream-sources.js'
import { cleanDetails, normalizeDaily, normalizeWeekly, renderDailyBody, renderDetail, renderWeeklyBody } from '../src/runtime/dreaming.js'
import { condenseNote } from '../src/runtime/local-memory.js'
import { listDreamNoteKeys, readDreamNote, writeDreamNote } from '../src/vault/dream-notes.js'
import { readJsonl, writeJsonl } from '../src/vault/memory.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const ORIGIN = { origin: 'http://127.0.0.1:7340' }

const clean = []
afterEach(async () => {
  while (clean.length) await clean.pop()()
})

describe('details in dream notes', () => {
  it('keeps up to three details with a valid board, day and web link, and drops junk', () => {
    const out = cleanDetails([
      { text: '"The lid still rocks"', board: 'project-pottery', link: 'https://example.com/glaze.' },
      { text: 'Bad board and link', board: '../etc', link: 'javascript:alert(1)' },
      'A plain string detail',
      { text: '' },
      { text: 'Fourth one is cut' },
    ])
    expect(out).toEqual([
      { text: '"The lid still rocks"', board: 'project-pottery', day: '', link: 'https://example.com/glaze' },
      { text: 'Bad board and link', board: '', day: '', link: '' },
      { text: 'A plain string detail', board: '', day: '', link: '' },
    ])
  })

  it('renders a daily Details section with a board link and a web link', () => {
    const data = normalizeDaily({
      worked_on: ['Threw a lidded jar'],
      open_threads: [],
      decisions: [],
      remember: [],
      details: [{ text: 'You said "the lid still rocks"', board: 'project-pottery', link: 'https://example.com/glaze' }],
      energy: '',
    })
    const body = renderDailyBody('2026-09-24', data, ORIGIN)
    expect(body).toContain('## Details\n- You said "the lid still rocks" · [pottery](http://127.0.0.1:7340/project/pottery) · [example.com](https://example.com/glaze)')
  })

  it('renders a weekly In detail section right after Themes, with the day and the copied link', () => {
    const data = normalizeWeekly({
      themes: ['Ceramics: the lidded jar'],
      details: [{ text: 'Lid fit was still off after the second firing', day: '2026-09-24', link: 'http://127.0.0.1:7340/project/pottery' }],
      progress: ['Sprint deck finished'],
      recurring: [],
      faded: [],
      open_threads: [],
    })
    const body = renderWeeklyBody('2026-W39', data, ORIGIN)
    expect(body).toMatch(/## Themes\n- Ceramics: the lidded jar\n\n## In detail\n- Lid fit was still off after the second firing · Thu, Sep 24 · \[pottery\]\(http:\/\/127\.0\.0\.1:7340\/project\/pottery\)\n\n## Progress/)
  })

  it('labels the home board as Inbox in dream sources and daily/weekly detail links while keeping /home', () => {
    expect(boardLabel('home')).toBe('Inbox')
    expect(boardLabel('home', 'Home')).toBe('Inbox')
    expect(boardLabel('home', 'home')).toBe('Inbox')
    expect(boardLabel('home', 'A6 thinking partner')).toBe('Inbox')
    expect(boardLabel('home', 'Studio')).toBe('Studio')

    const daily = normalizeDaily({
      worked_on: ['Sorted sketches'],
      open_threads: [],
      decisions: [],
      remember: [],
      details: [{ text: 'Saved the layout sketch', board: 'home', link: '' }],
      energy: '',
    })
    const dailyBody = renderDailyBody('2026-09-24', daily, ORIGIN)
    expect(dailyBody).toContain('- Saved the layout sketch · [Inbox](http://127.0.0.1:7340/home)')
    expect(dailyBody).not.toContain('[Home](')
    expect(renderDailyBody('2026-09-24', daily, { ...ORIGIN, homeTitle: 'Studio' }))
      .toContain('- Saved the layout sketch · [Studio](http://127.0.0.1:7340/home)')

    const weekly = normalizeWeekly({
      themes: ['Layout explorations'],
      details: [{ text: 'Saved the layout sketch', day: '2026-09-24', link: 'http://127.0.0.1:7340/home' }],
      progress: [],
      recurring: [],
      faded: [],
      open_threads: [],
    })
    const weeklyBody = renderWeeklyBody('2026-W39', weekly, ORIGIN)
    expect(weeklyBody).toContain('- Saved the layout sketch · Thu, Sep 24 · [Inbox](http://127.0.0.1:7340/home)')
    expect(weeklyBody).not.toContain('[Home](')
    expect(renderWeeklyBody('2026-W39', weekly, { ...ORIGIN, homeTitle: 'Studio' }))
      .toContain('- Saved the layout sketch · Thu, Sep 24 · [Studio](http://127.0.0.1:7340/home)')
  })

  it('keeps external domain labels for external URLs whose path looks like an A6 route', () => {
    expect(renderDetail({ text: 'External landing page', link: 'https://example.org/home' }, ORIGIN))
      .toBe('External landing page · [example.org](https://example.org/home)')
    expect(renderDetail({ text: 'External project page', link: 'https://example.org/project/alpha' }, ORIGIN))
      .toBe('External project page · [example.org](https://example.org/project/alpha)')
    expect(renderDetail({ text: 'Other local port', link: 'http://127.0.0.1:3000/home' }, ORIGIN))
      .toBe('Other local port · [127.0.0.1](http://127.0.0.1:3000/home)')
    expect(renderDetail({ text: 'Relative A6 link', link: '/home' }, ORIGIN))
      .toBe('Relative A6 link · [Inbox](/home)')
    expect(renderDetail({ text: 'Relative custom Inbox link', link: '/home' }, { ...ORIGIN, homeTitle: 'Studio' }))
      .toBe('Relative custom Inbox link · [Studio](/home)')
  })

  it('a weekly reply without details still works (older shape)', () => {
    const data = normalizeWeekly({ themes: ['Pottery'], progress: [], recurring: [], faded: [], open_threads: [] })
    expect(data.details).toEqual([])
    expect(renderWeeklyBody('2026-W39', data, ORIGIN)).not.toContain('In detail')
  })

  it('Em reads details as names, not local URLs; web links stay', () => {
    const body = '# Week 39\n\n## Themes\n- Pottery\n\n## In detail\n- Lid still rocks · Thu, Sep 24 · [pottery](http://127.0.0.1:7340/project/pottery) · [example.com](https://example.com/glaze)'
    const lines = condenseNote(body, [['themes', 'Themes'], ['in detail', 'Detail']])
    expect(lines).toEqual(['Themes: Pottery', 'Detail: Lid still rocks · Thu, Sep 24 · pottery · example.com (https://example.com/glaze)'])
  })
})

describe('a6 memory draft', () => {
  async function vault() {
    const t = await tempCtx()
    t.env.A6_JEV_PREFLIGHT = '0'
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    await saveModelKeys(t.vault, { openrouter: 'sk-test-not-real' }, t.ctx)
    return t
  }

  it('re-dreams a past week to app-data drafts and leaves the vault notes, state and journal alone', async () => {
    const t = await vault()
    const file = join(vaultPaths(t.vault).threads, 'project-pottery.jsonl')
    await writeJsonl(file, [...await readJsonl(file), { role: 'user', content: 'The lid still rocks after the second firing' }, { role: 'assistant', content: 'Noted.' }])
    await appendTurnJournal(t.vault, { surfaceId: 'project-pottery', userMessage: 'The lid still rocks after the second firing', ok: true, now: new Date('2026-09-24T10:00:00Z') }, t.ctx)
    const original = '# Week 39\n\n## Themes\n- Pottery and ceramic studio work'
    await writeDreamNote(t.vault, '2026-W39', { meta: { a6: 'weekly-note', week: '2026-W39' }, body: original })
    const journalBefore = (await readTurnJournal(t.vault, t.ctx)).length

    const prompts = []
    const dreamFetch = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = body.messages[0].content
      const weekly = /weekly note/.test(system)
      prompts.push({ weekly, user: body.messages[1].content })
      const content = JSON.stringify(weekly
        ? { themes: ['Ceramics: the lidded jar'], details: [{ text: 'Lid still rocks after the second firing', day: '2026-09-24', link: '' }], progress: [], recurring: [], faded: [], open_threads: [] }
        : { worked_on: ['Lidded jar at the studio'], open_threads: [], decisions: [], remember: [], details: [{ text: '"The lid still rocks"', board: 'project-pottery', link: '' }], energy: '' })
      return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }), { status: 200 })
    }

    const { result, dir } = await memoryDraft(t.vault, '2026-W39', { ...t.ctx, dreamFetch, timeZone: 'Europe/Oslo' })
    expect(result.days).toEqual([{ day: '2026-09-24', status: 'drafted', body: expect.stringContaining('## Details') }])
    expect(prompts[0].user).toContain('[board: project-pottery]')
    expect(prompts.at(-1).user).toContain('"The lid still rocks"')
    expect(result.body).toContain('## In detail\n- Lid still rocks after the second firing · Thu, Sep 24')
    expect(result.current).toBe(original)

    expect(await readFile(join(dir, '2026-W39.md'), 'utf8')).toContain('## In detail')
    expect(existsSync(join(dir, '2026-09-24.md'))).toBe(true)
    expect(dir.startsWith(t.vault)).toBe(false)
    expect((await readDreamNote(t.vault, '2026-W39')).body).toBe(original)
    expect((await listDreamNoteKeys(t.vault)).days).toEqual([])
    expect((await readTurnJournal(t.vault, t.ctx)).length).toBe(journalBefore)
  })

  it('preserves a custom-renamed Inbox title ("Studio") in dream sources and daily/weekly notes', async () => {
    const t = await vault()
    await renameBoard(t.vault, { kind: 'home', id: 'home', title: 'Studio' }, t.ctx)
    const file = join(vaultPaths(t.vault).threads, 'home.jsonl')
    await writeJsonl(file, [{ role: 'user', content: 'Mapped out the autumn exhibition layout' }, { role: 'assistant', content: 'Noted.' }])
    await appendTurnJournal(t.vault, { surfaceId: 'home', userMessage: 'Mapped out the autumn exhibition layout', ok: true, now: new Date('2026-09-24T10:00:00Z') }, t.ctx)

    const prompts = []
    const dreamFetch = async (_url, init) => {
      const body = JSON.parse(init.body)
      const weekly = /weekly note/.test(body.messages[0].content)
      prompts.push({ weekly, user: body.messages[1].content })
      const content = JSON.stringify(weekly
        ? { themes: ['Autumn exhibition'], details: [{ text: 'Mapped out the exhibition layout', day: '2026-09-24', link: 'http://127.0.0.1:7340/home' }], progress: [], recurring: [], faded: [], open_threads: [] }
        : { worked_on: ['Autumn exhibition layout'], open_threads: [], decisions: [], remember: [], details: [{ text: 'Exhibition layout sketch', board: 'home', link: 'https://example.org/home' }], energy: '' })
      return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }), { status: 200 })
    }

    const { result } = await memoryDraft(t.vault, '2026-W39', { ...t.ctx, dreamFetch, timeZone: 'Europe/Oslo' })
    expect(prompts[0].user).toContain('### Studio [board: home]')
    expect(prompts[0].user).not.toContain('### Inbox [board: home]')
    expect(result.days[0].body).toContain('- Exhibition layout sketch · [Studio](http://127.0.0.1:7340/home) · [example.org](https://example.org/home)')
    expect(result.body).toContain('- Mapped out the exhibition layout · Thu, Sep 24 · [Studio](http://127.0.0.1:7340/home)')
  })
})
