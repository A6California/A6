import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  RECALL_MAX_CHARS,
  RECALL_MAX_SOURCES,
  TURN_LINE_CHARS,
  WRITER_MAX_SOURCES,
  WRITER_SOURCE_CHARS,
  quotesFromContent,
  readResearchRecord,
  recallFromRecord,
  recordSearchResults,
  researchRecordFile,
  researchRecordLine,
  writerSourcesFromRecord,
} from '../src/vault/research-record.js'
import { applyResearchLineToUserMessage, recallResearch, researchHooks } from '../src/runtime/research-recall.js'

const roots = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})
async function vault() {
  const root = await mkdtemp(join(tmpdir(), 'a6-research-record-'))
  roots.push(root)
  return root
}

const DAY = 24 * 60 * 60 * 1000
const T0 = Date.parse('2026-10-01T12:00:00Z')

const FITBIT = {
  query: 'Fitbit Air launch date and price',
  provider: 'openrouter',
  engine: 'exa',
  results: [
    {
      title: 'Introducing the all-new Fitbit Air',
      url: 'https://blog.google/products/fitbit/fitbit-air/',
      // Exa-shaped: markdown heading, then excerpts separated by `...` lines.
      content: '# Introducing the all-new Fitbit Air\n\nMay 07, 2026\n\n...\n\nFitbit just launched the Fitbit Air, a tiny tracker that monitors your health around the clock.\n\n...\n\nFitbit Air ships May 26 for $99.99 in the US and Canada.',
    },
    {
      title: 'Fitbit Air review',
      url: 'https://mashable.com/review/fitbit-air',
      content: "Mashable's reviewer called Fitbit Air the most comfortable tracker Google has ever made, but said the battery barely lasts four days.",
    },
    { title: 'No text', url: 'https://example.com/bare', content: '' },
  ],
}

/** A row-sized search with one source of ~600 characters. */
function filler(i) {
  return {
    query: `filler search ${i}`,
    results: [{ title: `Filler ${i}`, url: `https://filler.example/${i}`, content: `Filler source ${i} says ${'something long enough to be a quote '.repeat(16)}` }],
  }
}

describe('quotesFromContent', () => {
  it('splits Exa excerpts on their ... separators and drops headings and stubs', () => {
    expect(quotesFromContent(FITBIT.results[0].content)).toEqual([
      'Fitbit just launched the Fitbit Air, a tiny tracker that monitors your health around the clock.',
      'Fitbit Air ships May 26 for $99.99 in the US and Canada.',
    ])
  })

  it('caps each quote at 600 characters on a word boundary, three per source', () => {
    const long = Array.from({ length: 5 }, (_, i) => `Excerpt ${i} ${'word '.repeat(200)}`).join('\n...\n')
    const quotes = quotesFromContent(long)
    expect(quotes).toHaveLength(3)
    expect(quotes.every((q) => q.length <= 601 && q.endsWith('…'))).toBe(true)
  })
})

describe('recordSearchResults — the vault file', () => {
  it('writes research/<board>.jsonl with one row per quote, skipping sources with no text', async () => {
    const root = await vault()
    const out = await recordSearchResults(root, 'project-wearables', FITBIT, { now: T0 })
    expect(out).toEqual({ added: 3, trimmed: 0 })
    const file = researchRecordFile(root, 'project-wearables')
    expect(file).toBe(join(root, 'research', 'project-wearables.jsonl'))
    const rows = (await readFile(file, 'utf8')).trim().split('\n').map((l) => JSON.parse(l))
    expect(rows[0]).toMatchObject({
      v: 1,
      at: '2026-10-01T12:00:00.000Z',
      query: 'Fitbit Air launch date and price',
      provider: 'openrouter',
      engine: 'exa',
      url: 'https://blog.google/products/fitbit/fitbit-air/',
      publisher: 'blog.google',
    })
    expect(rows.map((r) => r.url)).not.toContain('https://example.com/bare')
  })

  it('does not duplicate a quote found again by a later search', async () => {
    const root = await vault()
    await recordSearchResults(root, 'home', FITBIT, { now: T0 })
    const again = await recordSearchResults(root, 'home', { ...FITBIT, query: 'fitbit air' }, { now: T0 + DAY })
    expect(again.added).toBe(0)
    expect(await readResearchRecord(root, 'home')).toHaveLength(3)
  })

  it('ignores board ids that are not boards', async () => {
    const root = await vault()
    expect(await recordSearchResults(root, '../escape', FITBIT)).toEqual({ added: 0, trimmed: 0 })
    expect(existsSync(join(root, 'research'))).toBe(false)
  })
})

describe('trimming — size cap only, oldest uncited first, cited never', () => {
  const CAP = 4 * 1024

  it('keeps everything, however old, while the file is under the cap', async () => {
    const root = await vault()
    await recordSearchResults(root, 'home', FITBIT, { now: T0 - 400 * DAY, capBytes: CAP })
    await recordSearchResults(root, 'home', filler(1), { now: T0, capBytes: CAP })
    const rows = await readResearchRecord(root, 'home')
    expect(rows[0].at).toBe(new Date(T0 - 400 * DAY).toISOString())
    expect(rows).toHaveLength(4)
  })

  it('drops the oldest uncited rows first once over the cap', async () => {
    const root = await vault()
    for (let i = 0; i < 12; i++) await recordSearchResults(root, 'home', filler(i), { now: T0 + i * DAY, capBytes: CAP })
    const rows = await readResearchRecord(root, 'home')
    const size = (await stat(researchRecordFile(root, 'home'))).size
    expect(size).toBeLessThanOrEqual(CAP)
    expect(rows.at(-1).url).toBe('https://filler.example/11')
    expect(rows.map((r) => r.url)).not.toContain('https://filler.example/0')
  })

  it('never trims a source whose url is cited anywhere in the vault, even after its report is gone', async () => {
    const root = await vault()
    // A report on another board cites the oldest filler source…
    await mkdir(join(root, 'canvases', 'projects'), { recursive: true })
    const reportFile = join(root, 'canvases', 'projects', 'project-other.json')
    await writeFile(reportFile, JSON.stringify({ shapes: { r: { props: { content: '<li id="src-1"><a href="https://filler.example/0">Filler 0</a></li>' } } } }))
    // …and a thread still quotes the Fitbit blog after the report that cited it was deleted.
    await mkdir(join(root, 'threads'), { recursive: true })
    await writeFile(join(root, 'threads', 'home.jsonl'), `${JSON.stringify({ role: 'assistant', content: 'See https://blog.google/products/fitbit/fitbit-air/' })}\n`)

    await recordSearchResults(root, 'home', filler(0), { now: T0, capBytes: CAP })
    await recordSearchResults(root, 'home', FITBIT, { now: T0 + DAY, capBytes: CAP })
    for (let i = 1; i < 14; i++) await recordSearchResults(root, 'home', filler(i), { now: T0 + (i + 1) * DAY, capBytes: CAP })

    const urls = new Set((await readResearchRecord(root, 'home')).map((r) => r.url))
    expect(urls.has('https://filler.example/0')).toBe(true)
    expect(urls.has('https://blog.google/products/fitbit/fitbit-air/')).toBe(true)
    expect(urls.has('https://mashable.com/review/fitbit-air')).toBe(false)
    expect(urls.has('https://filler.example/1')).toBe(false)
  })

  it('does not count the record itself as a citation', async () => {
    const root = await vault()
    for (let i = 0; i < 12; i++) await recordSearchResults(root, 'home', filler(i), { now: T0 + i * DAY, capBytes: CAP })
    expect((await readResearchRecord(root, 'home')).map((r) => r.url)).not.toContain('https://filler.example/0')
  })
})

describe('reading the record back', () => {
  async function seeded() {
    const root = await vault()
    await recordSearchResults(root, 'project-wearables', FITBIT, { now: T0 })
    for (let i = 0; i < 10; i++) await recordSearchResults(root, 'project-wearables', filler(i), { now: T0 + (i + 1) * DAY })
    return { root, rows: await readResearchRecord(root, 'project-wearables') }
  }

  it('gives Em one line per turn, at most 300 characters, newest searches first', async () => {
    const { rows } = await seeded()
    const line = researchRecordLine(rows)
    expect(line.length).toBeLessThanOrEqual(TURN_LINE_CHARS)
    expect(line).toMatch(/^\[Earlier web searches on this board — recall_research/)
    expect(line).toContain('"filler search 9" (Oct 11, 1 source)')
    expect(researchRecordLine([])).toBe('')
    expect(applyResearchLineToUserMessage('hi', '')).toBe('hi')
    expect(applyResearchLineToUserMessage('hi', line)).toBe(`${line}\n\nhi`)
  })

  it('recall_research returns the best matches with their quotes, capped', async () => {
    const { root } = await seeded()
    const out = await recallResearch({ vaultRoot: root, surfaceId: 'project-wearables', query: 'Fitbit Air launch date' })
    expect(out.sources[0]).toMatchObject({ url: 'https://blog.google/products/fitbit/fitbit-air/', foundBy: ['Fitbit Air launch date and price'] })
    expect(out.sources[0].says).toContain('Fitbit Air ships May 26 for $99.99 in the US and Canada.')
    const all = recallFromRecord(await readResearchRecord(root, 'project-wearables'))
    expect(all.sources.length).toBeLessThanOrEqual(RECALL_MAX_SOURCES)
    expect(all.sources.flatMap((s) => s.says).join('').length).toBeLessThanOrEqual(RECALL_MAX_CHARS)
    expect(all.totalSources).toBe(12)
  })

  it('says so plainly when there is nothing', async () => {
    const root = await vault()
    expect(await recallResearch({ vaultRoot: root, surfaceId: 'home' })).toMatchObject({ sources: [], note: 'No earlier web searches on this board.' })
  })

  it('hands a report writer at most 8 matching sources of 900 characters, shaped like search results', async () => {
    const { rows } = await seeded()
    const forWriter = writerSourcesFromRecord(rows, 'filler source')
    expect(forWriter.length).toBe(WRITER_MAX_SOURCES)
    expect(forWriter.every((s) => s.url && s.title && s.content.length <= WRITER_SOURCE_CHARS + 1)).toBe(true)
    expect(writerSourcesFromRecord(rows, 'Fitbit Air')[0]).toMatchObject({ url: 'https://blog.google/products/fitbit/fitbit-air/' })
  })

  it('researchHooks write and read the current board only', async () => {
    const root = await vault()
    const hooks = researchHooks(root, 'project-wearables', { now: () => T0 })
    expect(await hooks.recordSearch(FITBIT)).toEqual({ added: 3, trimmed: 0 })
    expect((await hooks.recallResearch('mashable review')).map((s) => s.url)).toContain('https://mashable.com/review/fitbit-air')
    expect(await researchHooks(root, 'home').recallResearch('fitbit')).toEqual([])
  })
})
