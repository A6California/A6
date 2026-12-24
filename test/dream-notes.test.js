import { afterEach, describe, expect, it } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { initVault } from '../src/commands/init.js'
import { memoryExport, memoryLs, memoryRm, memoryShow } from '../src/commands/memory.js'
import { runCli } from '../src/cli.js'
import {
  bodyHash,
  dreamNoteFile,
  listDreamNoteKeys,
  parseNote,
  readDreamNote,
  writeDreamNote,
} from '../src/vault/dream-notes.js'
import { rmTempRoot, tempCtx } from './helpers.js'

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

const BODY = '# Sunday, September 27, 2026\n\n## What you worked on\n- Bisque firing at the studio\n\n## Things to remember\n- Glaze test on Tuesday'

describe('dream note writer', () => {
  it('writes plain markdown with a small front-matter under memory/days', async () => {
    const t = await vault()
    const out = await writeDreamNote(t.vault, '2026-09-27', {
      meta: { a6: 'daily-note', date: '2026-09-27', chats: 14, sources: 15, generated_at: '2026-09-28T02:01:00.000Z' },
      body: BODY,
    })
    expect(out.status).toBe('written')
    expect(dreamNoteFile(t.vault, '2026-09-27')).toMatch(/memory[/\\]days[/\\]2026-09-27\.md$/)
    const text = await readFile(dreamNoteFile(t.vault, '2026-09-27'), 'utf8')
    expect(text.startsWith('---\na6: daily-note\ndate: 2026-09-27\nchats: 14\nsources: 15\ngenerated_at: 2026-09-28T02:01:00.000Z\nhash: ')).toBe(true)
    expect(text).toContain('\n---\n# Sunday, September 27, 2026\n')
    const { meta, body } = parseNote(text)
    expect(meta).toMatchObject({ date: '2026-09-27', chats: 14, sources: 15, hash: bodyHash(BODY) })
    expect(body).toBe(BODY)
    expect((await readDreamNote(t.vault, '2026-09-27')).edited).toBe(false)
  })

  it('never overwrites an edited note, even when asked to replace', async () => {
    const t = await vault()
    await writeDreamNote(t.vault, '2026-09-27', { meta: { date: '2026-09-27' }, body: BODY })
    const file = dreamNoteFile(t.vault, '2026-09-27')
    const edited = (await readFile(file, 'utf8')).replace('Bisque firing', 'Bisque firing (cone 04, went well)')
    await writeFile(file, edited)

    const note = await readDreamNote(t.vault, '2026-09-27')
    expect(note.edited).toBe(true)
    expect(note.body).toContain('cone 04, went well')

    expect(await writeDreamNote(t.vault, '2026-09-27', { meta: {}, body: '# replaced' }, { replace: true })).toEqual({ status: 'kept-edited', chars: 0 })
    expect(await readFile(file, 'utf8')).toBe(edited)
  })

  it('keeps an existing unedited note unless replace is set', async () => {
    const t = await vault()
    await writeDreamNote(t.vault, '2026-W39', { meta: { week: '2026-W39' }, body: '# Week 39\n\n## Themes\n- Pottery' })
    expect((await writeDreamNote(t.vault, '2026-W39', { body: '# other' })).status).toBe('exists')
    expect((await writeDreamNote(t.vault, '2026-W39', { body: '# Week 39\n\n## Themes\n- Pottery and reading' }, { replace: true })).status).toBe('written')
    expect((await readDreamNote(t.vault, '2026-W39')).body).toContain('Pottery and reading')
  })

  it('treats a hand-written note without a hash as the person\'s', async () => {
    const t = await vault()
    const { mkdir } = await import('node:fs/promises')
    const { dirname } = await import('node:path')
    await mkdir(dirname(dreamNoteFile(t.vault, '2026-09-26')), { recursive: true })
    await writeFile(dreamNoteFile(t.vault, '2026-09-26'), 'Quiet day. Read on the porch.\n')
    expect((await readDreamNote(t.vault, '2026-09-26')).edited).toBe(true)
    expect((await writeDreamNote(t.vault, '2026-09-26', { body: '# x' })).status).toBe('kept-edited')
    expect(await listDreamNoteKeys(t.vault)).toEqual({ days: ['2026-09-26'], weeks: [] })
  })
})

describe('a6 memory with notes', () => {
  it('lists, shows, exports and removes daily and weekly notes', async () => {
    const t = await vault()
    await writeDreamNote(t.vault, '2026-09-27', { meta: { a6: 'daily-note', date: '2026-09-27', chats: 3, sources: 4 }, body: BODY })
    await writeDreamNote(t.vault, '2026-W39', { meta: { a6: 'weekly-note', week: '2026-W39', days: 3, sources: 3 }, body: '# Week 39\n\n## Themes\n- Pottery' })

    const days = await memoryLs(t.vault, 'days')
    expect(days).toEqual([expect.objectContaining({ kind: 'days', id: '2026-09-27', path: 'memory/days/2026-09-27.md', chats: 3, sources: 4, edited: false })])
    expect((await memoryLs(t.vault)).map((row) => row.id)).toEqual(expect.arrayContaining(['2026-09-27', '2026-W39']))
    expect(await memoryShow(t.vault, '2026-W39')).toContain('## Themes')
    const exported = await memoryExport(t.vault)
    expect(exported.weeks[0].text).toContain('Pottery')

    const out = []
    const io = { stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => out.push(s) }, env: t.env, cwd: t.root }
    expect(await runCli(['memory', 'show', '2026-09-27', '--vault', t.vault], io)).toBe(0)
    expect(out.join('')).toContain('Bisque firing at the studio')

    expect(await memoryRm(t.vault, '2026-09-27', t.ctx)).toBe(1)
    expect(await memoryLs(t.vault, 'days')).toEqual([])
  })
})
