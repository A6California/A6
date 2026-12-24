import { readFile, stat, writeFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { canvasFile } from '../src/lib/paths.js'
import { holdOrder } from '../src/lib/sidebar-lists.js'
import { loadCanvas, sameDocument, saveCanvas } from '../src/storage/store.js'
import { rmTempRoot, sampleDocument, tempCtx } from './helpers.js'

const note = (id, content) => ({ [id]: { id, type: 'note', x: 0, y: 0, w: 220, h: 180, props: { content, color: 'yellow' } } })
const mtime = async (vault) => (await stat(canvasFile(vault, 'project', 'ideas'))).mtimeMs
const tick = () => new Promise((resolve) => setTimeout(resolve, 25))

describe('a board edit time is a real edit', () => {
  const clean = []
  afterEach(async () => { await Promise.all(clean.splice(0).map((fn) => fn())) })

  async function vaultWithBoard() {
    const t = await tempCtx()
    clean.push(() => rmTempRoot(t.root))
    await initVault(t.vault, t.ctx)
    const first = await saveCanvas(t.vault, {
      kind: 'project', id: 'ideas', title: 'Ideas', snapshot: sampleDocument({ shapes: note('n1', 'hello') }),
    }, t.ctx)
    return { ...t, first }
  }

  it('re-saving an unchanged board (open, leave) keeps its file, time and rev', async () => {
    const { vault, ctx, first } = await vaultWithBoard()
    const before = await mtime(vault)
    await tick()
    // The canvas sends keys in its own order; same board all the same.
    const reordered = { currentPageId: 'page-1', pages: sampleDocument().pages, shapes: note('n1', 'hello'), version: 2, title: 'Ideas' }
    const again = await saveCanvas(vault, { kind: 'project', id: 'ideas', snapshot: reordered, expectedRev: first.contentRev }, ctx)
    expect(again.unchanged).toBe(true)
    expect(again.contentRev).toBe(first.contentRev)
    expect(await mtime(vault)).toBe(before)
    expect((await loadCanvas(vault, 'project', 'ideas', ctx)).rev).toBe(first.rev)
  })

  it('a changed card is an edit: new rev, new file time', async () => {
    const { vault, ctx, first } = await vaultWithBoard()
    const before = await mtime(vault)
    await tick()
    const edited = await saveCanvas(vault, {
      kind: 'project', id: 'ideas', snapshot: sampleDocument({ title: 'Ideas', shapes: note('n1', 'hello, edited') }), expectedRev: first.contentRev,
    }, ctx)
    expect(edited.unchanged).toBeUndefined()
    expect(edited.contentRev).toBe(first.contentRev + 1)
    expect(await mtime(vault)).toBeGreaterThan(before)
  })

  it('does not replace a board file that cannot be read', async () => {
    const { vault, ctx, first } = await vaultWithBoard()
    const broken = '{not json'
    await writeFile(first.path, broken)
    await expect(saveCanvas(vault, {
      kind: 'project', id: 'ideas', snapshot: sampleDocument({ title: 'Ideas', shapes: note('n1', 'replaced') }),
    }, ctx)).rejects.toMatchObject({ code: 'CANVAS_UNREADABLE' })
    expect(await readFile(first.path, 'utf8')).toBe(broken)
    const loaded = await loadCanvas(vault, 'project', 'ideas', ctx)
    expect(loaded?.document?.shapes?.n1?.props?.content).not.toBe('replaced')
  })

  it('a stale unchanged save still 409s', async () => {
    const { vault, ctx, first } = await vaultWithBoard()
    await expect(saveCanvas(vault, {
      kind: 'project', id: 'ideas', snapshot: sampleDocument({ title: 'Ideas', shapes: note('n1', 'hello') }), expectedRev: first.contentRev - 1,
    }, ctx)).rejects.toThrow()
  })

  it('compares documents by value, not key order, and ignores revision counters', () => {
    expect(sameDocument({ a: 1, b: { c: 2, d: 3 }, rev: 1 }, { b: { d: 3, c: 2 }, a: 1, rev: 9, contentRev: 4 })).toBe(true)
    expect(sameDocument({ a: 1 }, { a: 2 })).toBe(false)
  })
})

describe('holdOrder', () => {
  const rows = (...ids) => ids.map((id) => ({ id }))

  it('keeps the held order and puts new rows below', () => {
    expect(holdOrder(rows('c', 'a', 'b', 'd'), ['a', 'b', 'c']).map((row) => row.id)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('drops rows that left and passes the fresh sort through with no hold', () => {
    expect(holdOrder(rows('b', 'a'), ['a', 'x', 'b']).map((row) => row.id)).toEqual(['a', 'b'])
    expect(holdOrder(rows('b', 'a'), null).map((row) => row.id)).toEqual(['b', 'a'])
  })
})
