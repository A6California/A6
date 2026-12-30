import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { boardPicture, buildHome, dayNoteSummary, linkableBoards, noteParts, pictureShape } from '../src/runtime/home-http.js'
import { saveCanvas } from '../src/storage/store.js'
import { saveProfile } from '../src/storage/profile.js'
import { emptyDocument } from '../src/vault/documents.js'
import { writeDreamNote } from '../src/vault/dream-notes.js'
import { renderDailyBody } from '../src/runtime/dreaming.js'
import { boardPictureSvg, pictureCrop } from '../src/components/BoardPicture.jsx'
import {
  arrangeBoards, deskState, editedLabel, emRunParts, greeting, hasKey, matchesQuery, nextTip, sentenceParts, startedLine, summarySentence, TIPS, whichDay,
} from '../src/pages/homeDeskText.js'
import { displayInboxTitle } from '../src/lib/home-board.js'
import { canvasFile } from '../src/lib/paths.js'
import { saveModelKeys } from '../src/runtime/keys.js'
import { seedWelcomeBoard, WELCOME_HREF, WELCOME_ID, WELCOME_TITLE } from '../src/vault/welcome-board.js'
import { rmTempRoot, tempCtx } from './helpers.js'

const clean = []
afterEach(async () => { while (clean.length) await clean.pop()() })

async function vault() {
  const t = await tempCtx()
  clean.push(() => rmTempRoot(t.root))
  await initVault(t.vault, t.ctx)
  return t
}

function doc(shapes, extra = {}) {
  return { ...emptyDocument(), ...extra, shapes: Object.fromEntries(shapes.map((s) => [s.id, s])) }
}

const note = (id, x, y, content, color = 'yellow') => ({ id, type: 'note', x, y, w: 200, h: 160, props: { content, color } })

describe('home data', () => {
  it('lists boards newest first with a picture and a few lines', async () => {
    const t = await vault()
    await saveCanvas(t.vault, { kind: 'project', id: 'older', title: 'Older', snapshot: doc([note('a', 0, 0, 'Old idea')]) }, t.ctx)
    await new Promise((resolve) => setTimeout(resolve, 5))
    await saveCanvas(t.vault, {
      kind: 'project', id: 'rams', title: 'Rams principles',
      snapshot: doc([note('b', 300, 0, 'Less, but better'), note('c', 0, 0, '<p>Good design is <b>honest</b></p>', 'pink')]),
    }, t.ctx)

    const home = await buildHome(t.vault, { today: '2026-10-10', ctx: t.ctx })
    const projects = home.boards.filter((b) => b.kind === 'project')
    expect(projects.map((b) => b.title)).toEqual(['Rams principles', 'Older'])
    expect(projects[0]).toMatchObject({ surfaceId: 'project-rams', href: '/project/rams', shapeCount: 2 })
    // Reading order (top-left first), HTML stripped.
    expect(projects[0].lines).toEqual(['Good design is honest', 'Less, but better'])
    expect(projects[0].shapes).toHaveLength(2)
    // A new vault has no Inbox.
    expect(home.boards.find((b) => b.kind === 'home')).toBeUndefined()
  })

  it('shows the Inbox only once something is on it', async () => {
    const t = await vault()
    const empty = await saveCanvas(t.vault, { kind: 'home', id: 'home', title: 'Home', snapshot: doc([]) }, t.ctx)
    let home = await buildHome(t.vault, { today: '2026-10-10', ctx: t.ctx })
    expect(home.boards.find((b) => b.kind === 'home')).toBeUndefined()

    await saveCanvas(t.vault, { kind: 'home', id: 'home', title: 'Home', snapshot: doc([note('r', 0, 0, 'Pricing scan')]), expectedRev: empty.rev }, t.ctx)
    home = await buildHome(t.vault, { today: '2026-10-10', ctx: t.ctx })
    expect(home.boards.find((b) => b.kind === 'home')).toMatchObject({ surfaceId: 'home', href: '/home', title: 'Home' })
  })

  it('gives seven days ending today, with the day board and Em’s note', async () => {
    const t = await vault()
    await saveCanvas(t.vault, { kind: 'daily', id: '2026-10-09', snapshot: doc([note('d', 0, 0, 'Friday sketch')]) }, t.ctx)
    const body = renderDailyBody('2026-10-09', {
      worked_on: ['sorted the Home redesign into three directions', 'read the Rams notes again'],
      open_threads: ['pick a direction for Home'],
      decisions: [],
      remember: [],
      details: [],
    }, { origin: 'http://127.0.0.1:7340' })
    await writeDreamNote(t.vault, '2026-10-09', { meta: { day: '2026-10-09' }, body })

    const home = await buildHome(t.vault, { today: '2026-10-10', ctx: t.ctx })
    expect(home.days.map((d) => d.day)).toEqual([
      '2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10',
    ])
    const friday = home.days[5]
    expect(friday).toMatchObject({ hasBoard: true, href: '/canvas/2026-10-09', lines: ['Friday sketch'] })
    expect(friday.note.workedOn[0]).toBe('sorted the Home redesign into three directions')
    expect(home.days[6]).toMatchObject({ today: true, hasBoard: false, note: null })
    expect(home.summary).toMatchObject({ day: '2026-10-09', openThreads: ['pick a direction for Home'] })
  })

  it('pictures only the newest boards, but gives every board its lines', async () => {
    const t = await vault()
    for (let i = 0; i < 26; i += 1) {
      await saveCanvas(t.vault, { kind: 'project', id: `b${i}`, title: `Board ${i}`, snapshot: doc([note(`n${i}`, 0, 0, `word${i}`)]) }, t.ctx)
    }
    const home = await buildHome(t.vault, { today: '2026-10-10', ctx: t.ctx })
    const projects = home.boards.filter((b) => b.kind === 'project')
    expect(projects.filter((b) => b.shapes).length).toBe(24)
    expect(projects.every((b) => b.lines.length === 1 && b.shapeCount === 1)).toBe(true)
  })

  it('finds a word past the first three lines of a board', async () => {
    const t = await vault()
    const shapes = ['one', 'two', 'three', 'four', 'Tromsø agenda'].map((text, i) => note(`n${i}`, 0, i * 200, text))
    await saveCanvas(t.vault, { kind: 'project', id: 'long', title: 'Long board', snapshot: doc(shapes) }, t.ctx)
    const home = await buildHome(t.vault, { today: '2026-10-10', ctx: t.ctx })
    const board = home.boards.find((b) => b.id === 'long')
    expect(board.lines).toEqual(['one', 'two', 'three'])
    expect(matchesQuery(board, 'AGENDA tromsø')).toBe(true)
    expect(matchesQuery(board, 'five')).toBe(false)
    expect(home.days.every((d) => d.words === undefined)).toBe(true)
  })

  it('has no summary when there are no day notes', async () => {
    const t = await vault()
    const home = await buildHome(t.vault, { today: '2026-10-10', ctx: t.ctx })
    expect(home.summary).toBeNull()
  })

  it('reads a note’s links as plain text', () => {
    const summary = dayNoteSummary({ body: '# Fri\n\n## What you worked on\n- the agenda · [Offsite](http://x/project/offsite)\n' })
    expect(summary.workedOn).toEqual(['the agenda · Offsite'])
    expect(summary.workedOnParts).toBeUndefined()
    expect(dayNoteSummary({ body: '# Fri' })).toBeNull()
  })

  it('links the boards a note names, and keeps A6 links Em wrote', () => {
    const boards = linkableBoards([
      { kind: 'project', title: 'Team offsite', href: '/project/offsite' },
      { kind: 'project', title: 'Untitled board', href: '/project/u' },
      { kind: 'project', title: 'Old', href: '/project/old', archived: true },
      { kind: 'home', title: 'Home', href: '/home' },
    ])
    expect(noteParts('book the cabin for the team offsite before Friday', boards)).toEqual([
      { text: 'book the cabin for the ' },
      { text: 'team offsite', href: '/project/offsite' },
      { text: ' before Friday' },
    ])
    // "Home" in a sentence is a word, not the Inbox; an explicit link still opens it.
    expect(noteParts('sorted the Home redesign', boards)).toEqual([{ text: 'sorted the Home redesign' }])
    expect(noteParts('notes · [Home](http://127.0.0.1:7340/home) · [nrk.no](https://nrk.no/x)', boards)).toEqual([
      { text: 'notes · ' }, { text: 'Home', href: '/home' }, { text: ' · ' }, { text: 'nrk.no' },
    ])
    expect(noteParts('Team offsitewise', boards)).toEqual([{ text: 'Team offsitewise' }])
  })

  it('gives the summary linked parts and the name from Settings', async () => {
    const t = await vault()
    await saveCanvas(t.vault, { kind: 'project', id: 'offsite', title: 'Team offsite', snapshot: doc([note('o', 0, 0, 'Cabin')]) }, t.ctx)
    const body = renderDailyBody('2026-10-09', {
      worked_on: ['planned the Team offsite agenda'],
      open_threads: ['book the cabin for Team offsite', 'call Ida'],
      decisions: [], remember: [], details: [],
    }, { origin: 'http://127.0.0.1:7340' })
    await writeDreamNote(t.vault, '2026-10-09', { meta: { day: '2026-10-09' }, body })

    let home = await buildHome(t.vault, { today: '2026-10-10', ctx: t.ctx })
    expect(home.you).toEqual({ name: '' })
    expect(home.summary.workedOnParts[0]).toContainEqual({ text: 'Team offsite', href: '/project/offsite' })
    expect(home.summary.openThreadParts[1]).toEqual([{ text: 'call Ida' }])
    expect(home.days[5].note.openThreadParts).toBeUndefined()

    await saveProfile(t.vault, { name: 'Espen Haugen' })
    home = await buildHome(t.vault, { today: '2026-10-10', ctx: t.ctx })
    expect(home.you).toEqual({ name: 'Espen Haugen' })
  })

  it('keeps pictures small', () => {
    const long = 'word '.repeat(400)
    const ink = { id: 'i', type: 'draw', x: 0, y: 0, w: 10, h: 10, props: { points: Array.from({ length: 1000 }, (_, n) => ({ x: n, y: n })) } }
    expect(pictureShape({ id: 't', type: 'document', props: { content: `<p>${long}</p>`, htmlContent: '<p>x</p>' } }).props.content.length).toBeLessThanOrEqual(280)
    expect(pictureShape(ink).props.points.length).toBeLessThanOrEqual(121)
    const many = Array.from({ length: 200 }, (_, n) => note(`n${n}`, n * 10, 0, `n${n}`))
    const picture = boardPicture(doc(many))
    expect(picture.shapes).toHaveLength(80)
    expect(picture.shapeCount).toBe(200)
  })

  it('leaves out shapes on other pages', () => {
    const picture = boardPicture(doc([
      { ...note('p1', 0, 0, 'Here'), pageId: 'page-1' },
      { ...note('p2', 0, 0, 'Elsewhere'), pageId: 'page-2' },
    ], { currentPageId: 'page-1' }))
    expect(picture.lines).toEqual(['Here'])
  })
})

describe('board picture', () => {
  it('frames content at the tile’s shape and never blows up one small shape', () => {
    const crop = pictureCrop([note('a', 0, 0, 'x')], 16 / 10)
    expect(crop.w / crop.h).toBeCloseTo(1.6, 5)
    expect(crop.w).toBeGreaterThanOrEqual(1100)
    expect(crop.x + crop.w / 2).toBeCloseTo(100, 5)
  })

  it('draws an SVG that fills its tile, and nothing for an empty board', () => {
    const svg = boardPictureSvg([note('a', 0, 0, 'Tom & Jerry')])
    expect(svg).toMatch(/^<svg[^>]* width="100%" height="100%"/)
    expect(svg).toContain('Tom &amp; Jerry')
    expect(boardPictureSvg([])).toBe('')
  })

  it('only draws plain image sources', () => {
    const image = (src) => ({ id: 'im', type: 'image', x: 0, y: 0, w: 100, h: 100, props: { src } })
    expect(boardPictureSvg([image('a6-asset://abc123.png')])).toContain('/a6-asset/abc123.png')
    expect(boardPictureSvg([image('javascript:alert(1)')])).not.toContain('javascript:')
    expect(boardPictureSvg([image('/a6-asset/x" onload="y')])).not.toContain('onload')
  })
})

describe('desk helpers', () => {
  const now = Date.UTC(2026, 9, 10, 19, 0)
  const b = (surfaceId, updatedAt, extra = {}) => ({ surfaceId, title: surfaceId, updatedAt, ...extra })

  it('picks up the three newest, and a board with a waiting result first', () => {
    const boards = [b('a', 5), b('b', 4), b('c', 3), b('d', 2, { starred: true }), b('e', 1), b('x', 9, { archived: true })]
    expect(arrangeBoards(boards).pickUp.map((x) => x.surfaceId)).toEqual(['a', 'b', 'c'])
    expect(arrangeBoards(boards).rest.map((x) => x.surfaceId)).toEqual(['d', 'e'])
    expect(arrangeBoards(boards, { e: 1 }).pickUp.map((x) => x.surfaceId)).toEqual(['e', 'a', 'b'])
  })

  it('says when a board was edited in plain words', () => {
    expect(editedLabel(now - 30 * 1000, now)).toBe('Edited just now')
    expect(editedLabel(now - 3 * 3600 * 1000, now)).toBe('Edited 3h ago')
    expect(editedLabel(now - 30 * 3600 * 1000, now)).toBe('Edited yesterday')
    expect(editedLabel(null, now)).toBe('')
  })

  it('names the day of the summary', () => {
    expect(whichDay('2026-10-10', '2026-10-10')).toBe('today')
    expect(whichDay('2026-10-09', '2026-10-10')).toBe('yesterday')
    expect(whichDay('2026-10-07', '2026-10-10')).toBe('on Wednesday')
  })

  it('finds boards by name or by what is on them, ignoring case and accents', () => {
    const board = { title: 'Offsite plan', lines: ['Café in Tromsø'] }
    expect(matchesQuery(board, 'OFFSITE')).toBe(true)
    expect(matchesQuery(board, 'cafe offsite')).toBe(true)
    expect(matchesQuery(board, 'agenda')).toBe(false)
  })

  it('turns note items into sentences', () => {
    expect(summarySentence(['sorted the Home redesign;', 'read Rams', 'third'])).toBe('Sorted the Home redesign. Read Rams.')
    expect(summarySentence([])).toBe('')
  })

  it('keeps links when note items become sentences', () => {
    const parts = sentenceParts([
      [{ text: 'team offsite', href: '/project/offsite' }, { text: ' agenda;' }],
      [{ text: 'read ' }, { text: 'Rams', href: '/project/rams' }],
    ])
    expect(parts.map((p) => p.text).join('')).toBe('Team offsite agenda. Read Rams.')
    expect(parts.filter((p) => p.href).map((p) => p.href)).toEqual(['/project/offsite', '/project/rams'])
  })

  it('greets by first name when one is set', () => {
    const afternoon = new Date(2026, 9, 10, 14)
    expect(greeting(afternoon)).toBe('Good afternoon')
    expect(greeting(afternoon, '  Espen Haugen ')).toBe('Good afternoon, Espen')
    expect(greeting(new Date(2026, 9, 10, 8), '')).toBe('Good morning')
  })

  it('says what Em finished in one line, with a link per result', () => {
    const ready = [
      { surfaceId: 'project-offsite', title: 'Team offsite', href: '/project/offsite', count: 1, jobs: [{ jobId: 'j1', title: 'Cabin options near Tromsø' }] },
      { surfaceId: 'home', title: 'Home', href: '/home', count: 2, jobs: [{ jobId: 'j2', title: 'Pricing scan' }, { jobId: 'j3', title: 'Fonts' }] },
    ]
    const name = (board) => (board.surfaceId === 'home' ? 'Inbox' : board.title)
    const text = (parts) => parts.map((p) => p.text).join('')
    expect(text(emRunParts(ready, name))).toBe('Em finished Cabin options near Tromsø on Team offsite, Pricing scan on Inbox and 1 more.')
    expect(text(emRunParts(ready.slice(0, 1), name))).toBe('Em finished Cabin options near Tromsø on Team offsite.')
    expect(emRunParts(ready, name).filter((p) => p.href).map((p) => p.href)).toEqual(['/project/offsite', '/home'])
    expect(emRunParts([], name)).toEqual([])
  })

  it('shows tips one at a time until all are seen', () => {
    expect(nextTip([])).toBe(TIPS[0])
    expect(nextTip([TIPS[0].id])).toBe(TIPS[1])
    expect(nextTip(TIPS.map((tip) => tip.id))).toBeNull()
  })

  it('calls the stored Home board Inbox until it is renamed', () => {
    expect(displayInboxTitle('Home')).toBe('Inbox')
    expect(displayInboxTitle('')).toBe('Inbox')
    expect(displayInboxTitle('Studio')).toBe('Studio')
  })
})

describe('first run', () => {
  it('seeds the Welcome board once, only for a vault made just now', async () => {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    const made = await initVault(t.vault, t.ctx)
    expect(made.created).toBe(true)
    await seedWelcomeBoard(t.vault, t.ctx)
    const file = canvasFile(t.vault, 'project', WELCOME_ID)
    const saved = JSON.parse(await readFile(file, 'utf8'))
    expect(saved.title).toBe(WELCOME_TITLE)
    const words = Object.values(saved.shapes).map((s) => `${s.props.title || ''} ${s.props.content || ''}`).join(' ')
    expect(words).toContain('⌘J')
    expect(words).toContain('⌘/')
    expect(words).toContain('Settings')

    // The person deletes it; the next launch is not a new vault, so it stays gone.
    await rm(file)
    expect((await initVault(t.vault, t.ctx)).created).toBe(false)
    expect(existsSync(file)).toBe(false)
  })

  it('never writes over a Welcome board the person has edited', async () => {
    const t = await vault()
    await seedWelcomeBoard(t.vault, t.ctx)
    await saveCanvas(t.vault, { kind: 'project', id: WELCOME_ID, title: 'Mine now', snapshot: doc([note('m', 0, 0, 'my idea')]), expectedRev: 1 }, t.ctx)
    expect(await seedWelcomeBoard(t.vault, t.ctx)).toBeNull()
    const saved = JSON.parse(await readFile(canvasFile(t.vault, 'project', WELCOME_ID), 'utf8'))
    expect(saved.title).toBe('Mine now')
  })

  it('stays a first run until three boards of your own have something on them', async () => {
    const t = await vault()
    await seedWelcomeBoard(t.vault, t.ctx)
    await saveCanvas(t.vault, { kind: 'project', id: 'empty', title: 'Untitled', snapshot: emptyDocument() }, t.ctx)
    let home = await buildHome(t.vault, { today: '2026-10-10', ctx: t.ctx })
    // The Welcome board and an empty board do not count.
    expect(home).toMatchObject({ started: 0, firstRun: true, firstRunBoards: 3, welcomeHref: WELCOME_HREF, muse: 'needs-key' })

    await saveCanvas(t.vault, { kind: 'project', id: 'one', title: 'One', snapshot: doc([note('a', 0, 0, 'one')]) }, t.ctx)
    await saveCanvas(t.vault, { kind: 'daily', id: '2026-10-10', snapshot: doc([note('b', 0, 0, 'today')]) }, t.ctx)
    home = await buildHome(t.vault, { today: '2026-10-10', ctx: t.ctx })
    expect(home).toMatchObject({ started: 2, firstRun: true })

    // A day board from before the week strip counts too.
    await saveCanvas(t.vault, { kind: 'daily', id: '2026-09-01', snapshot: doc([note('c', 0, 0, 'long ago')]) }, t.ctx)
    home = await buildHome(t.vault, { today: '2026-10-10', ctx: t.ctx })
    expect(home).toMatchObject({ started: 3, firstRun: false })
  })

  it('says a key is set without ever sending it', async () => {
    const t = await vault()
    await saveModelKeys(t.vault, { openrouter: 'sk-or-test-secret' }, t.ctx)
    const home = await buildHome(t.vault, { today: '2026-10-10', ctx: t.ctx })
    expect(home.muse).toBe('ready')
    expect(JSON.stringify(home)).not.toContain('sk-or-test-secret')
  })

  it('picks the Desk state from the runtime and the settled flag', () => {
    expect(deskState(null)).toBe('returning')
    expect(deskState({ firstRun: true })).toBe('first-run')
    expect(deskState({ firstRun: true }, true)).toBe('returning')
    expect(deskState({ firstRun: false })).toBe('returning')
    expect(hasKey({ muse: 'ready' })).toBe(true)
    expect(hasKey({ muse: 'needs-key' })).toBe(false)
    expect(startedLine(1, 3)).toBe('Your Desk fills in as you make boards. 1 of 3 so far.')
    expect(startedLine(7, 3)).toContain('3 of 3')
  })
})
