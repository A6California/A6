import { afterEach, describe, expect, it } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { initVault } from '../src/commands/init.js'
import { withoutSyncConflicts } from '../src/lib/sync-folder.js'
import { boardFiles } from '../src/runtime/workspace-search.js'
import { listAssetFiles } from '../src/vault/assets.js'
import { listVaultBoards, loadCanvas, rebuildIndex, saveAsset, saveCanvas, openIndex } from '../src/storage/store.js'
import { rmTempRoot, sampleDocument, tempCtx } from './helpers.js'

const roots = []
afterEach(async () => {
  while (roots.length) await rmTempRoot(roots.pop())
})

async function vault() {
  const t = await tempCtx()
  roots.push(t.root)
  await initVault(t.vault, t.ctx)
  return t
}

/** An image file dropped straight into the vault, as a sync or a copy would. */
async function looseImage(vaultRoot, label) {
  const bytes = Buffer.from(`loose-image-${label}`)
  const hash = createHash('sha256').update(bytes).digest('hex')
  await writeFile(join(vaultRoot, 'assets', `${hash}.png`), bytes)
  return hash
}

describe('rebuildIndex', () => {
  it('indexes each image once: used by two boards, used by one, used by none', async () => {
    const t = await vault()
    const shared = await saveAsset(t.vault, Buffer.from('shared-image'), 'image/png', t.ctx)
    const single = await saveAsset(t.vault, Buffer.from('single-image'), 'image/png', t.ctx)
    const loose = await looseImage(t.vault, 'none')
    const image = (id, asset) => ({ id, type: 'image', props: { src: asset.href } })
    await saveCanvas(t.vault, {
      kind: 'project',
      id: 'one',
      snapshot: sampleDocument({ shapes: { a: image('a', shared), b: image('b', single) } }),
    }, t.ctx)
    await saveCanvas(t.vault, {
      kind: 'project',
      id: 'two',
      snapshot: sampleDocument({ shapes: { a: image('a', shared) } }),
    }, t.ctx)

    const rebuilt = await rebuildIndex(t.vault, t.ctx)

    expect(rebuilt.errors).toEqual([])
    expect(rebuilt.assets.map((a) => a.hash).sort()).toEqual([shared.hash, single.hash, loose].sort())
    const row = rebuilt.assets.find((a) => a.hash === loose)
    expect(row).toMatchObject({ mime: 'image/png', relpath: `assets/${loose}.png`, bytes: 'loose-image-none'.length })
    expect(rebuilt.canvases.map((c) => c.id)).toEqual(expect.arrayContaining(['project:one', 'project:two']))
  })

  it('leaves sync copies on disk without listing, indexing or reading them as boards or images', async () => {
    const t = await vault()
    const writeBoard = (dir, name, title) => writeFile(
      join(t.vault, 'canvases', dir, name), JSON.stringify(sampleDocument({ title })),
    )
    await writeBoard('projects', 'plan.json', 'Original')
    await writeBoard('projects', 'plan-2.json', 'Second board')
    await writeBoard('projects', 'plan 2.json', 'Numbered copy')
    await writeBoard('projects', "plan (Mac's conflicted copy 2026-12-01).json", 'Dropbox copy')
    await writeBoard('daily', '2026-12-01.json', 'Today')
    await writeBoard('daily', '2026-12-01 2.json', 'Extra day')
    const incomplete = join(t.vault, 'canvases', 'daily', '2026-12-01 (conflicted copy).json')
    await writeFile(incomplete, '{')
    const hash = await looseImage(t.vault, 'original')
    await writeFile(join(t.vault, 'assets', `${hash} 2.png`), 'copy')
    await writeFile(join(t.vault, 'assets', `${hash} (Conflicted Copy).png`), 'copy')

    const rebuilt = await rebuildIndex(t.vault, t.ctx)
    expect(rebuilt.errors).toEqual([])
    expect(rebuilt.assets.map((row) => row.hash)).toEqual([hash])
    const ids = (rows) => rows.filter((row) => row.kind !== 'home').map((row) => row.id).sort()
    const expected = ['2026-12-01', 'plan', 'plan-2']
    expect(ids(await listVaultBoards(t.vault, t.ctx))).toEqual(expected)
    expect(ids(await boardFiles(t.vault))).toEqual(expected)
    expect((await loadCanvas(t.vault, 'project', 'plan', t.ctx)).document.title).toBe('Original')
    expect(await readFile(incomplete, 'utf8')).toBe('{')
  })

  it('keeps a numbered name that has no original beside it, such as a year', async () => {
    const t = await vault()
    const writeBoard = (dir, name) => writeFile(
      join(t.vault, 'canvases', dir, name), JSON.stringify(sampleDocument({ title: name })),
    )
    // "roadmap.json" sits beside "roadmap 2026.json": a year is never a copy number.
    const kept = ['roadmap', 'roadmap 2026', 'sprint 2', 'trip (1)']
    for (const id of kept) await writeBoard('projects', `${id}.json`)
    await writeBoard('daily', '2026-12-02 2.json')
    // "sprint 2" stays above: this "sprint.json" is in another folder.
    await writeBoard('daily', 'sprint.json')
    const hash = 'a'.repeat(64)
    await writeFile(join(t.vault, 'assets', `${hash} 2.png`), 'only copy')

    const rebuilt = await rebuildIndex(t.vault, t.ctx)
    const ids = (rows) => rows.filter((row) => row.kind !== 'home').map((row) => row.id).sort()
    const expected = ['2026-12-02 2', 'sprint', ...kept].sort()
    expect(rebuilt.errors).toEqual([])
    expect(ids(await listVaultBoards(t.vault, t.ctx))).toEqual(expected)
    expect(ids(await boardFiles(t.vault))).toEqual(expected)
    expect(await listAssetFiles(t.vault)).toEqual([`${hash} 2.png`])
  })

  it('leaves out numbered and marked copies of a file, from every sync client', () => {
    const copies = [
      'foo 2.json', 'foo 12.json', 'foo (1).json',
      "bar (Mac's conflicted copy 2026-12-01).json", 'bar (conflicted copy).json',
      'bar conflicted copy.json', 'bar (Case Conflict).json', 'bar (Selective Sync Conflict 1).json',
    ]
    const own = ['foo.json', 'foo-2.json', 'foo 1.json', 'foo 2026.json', 'foo 2.md', 'bar-conflict.json']
    expect(withoutSyncConflicts([...copies, ...own])).toEqual(own)
  })

  it('rebuilds 100 boards with 4,000 distinct images in under 2.5 seconds', async () => {
    const t = await vault()
    // Bound concurrent file creation and exclude it from the launch budget.
    for (let board = 0; board < 100; board++) {
      const hashes = await Promise.all(Array.from({ length: 40 }, (_, i) => looseImage(t.vault, board * 40 + i)))
      const shapes = Object.fromEntries(hashes.map((hash, i) => [
        `img-${i}`, { id: `img-${i}`, type: 'image', props: { src: `a6-asset://${hash}` } },
      ]))
      await writeFile(join(t.vault, 'canvases', 'projects', `board-${board}.json`), JSON.stringify(sampleDocument({ shapes })))
    }

    // The former per-image table scan took about 6 s at this size. Leave room for busy CI.
    const start = performance.now()
    const rebuilt = await rebuildIndex(t.vault, t.ctx)
    const elapsed = performance.now() - start
    expect(rebuilt.errors).toEqual([])
    expect(rebuilt.canvases).toHaveLength(100)
    expect(rebuilt.assets).toHaveLength(4000)
    expect(elapsed).toBeLessThan(2500)
  }, 30_000)

  it('reads the index tables a fixed number of times, however many images there are', async () => {
    // Launch waits for this rebuild. It used to re-read the whole asset table
    // once per image, so the wait grew with the square of the image count.
    const readsFor = async (images) => {
      const t = await vault()
      for (let i = 0; i < images; i++) await looseImage(t.vault, i)
      const db = openIndex(t.vault, t.env, 'linux')
      const prepare = db.prepare.bind(db)
      let reads = 0
      db.prepare = (sql) => {
        if (/^\s*SELECT/i.test(sql)) reads += 1
        return prepare(sql)
      }
      try {
        const rebuilt = await rebuildIndex(t.vault, { ...t.ctx, db })
        expect(rebuilt.assets).toHaveLength(images)
      } finally {
        db.close()
      }
      return reads
    }

    expect(await readsFor(40)).toBe(await readsFor(4))
  })

  it('leaves the previous index in place when the rebuild cannot finish', async () => {
    const t = await vault()
    await saveCanvas(t.vault, {
      kind: 'project',
      id: 'kept',
      snapshot: sampleDocument({ shapes: { n: { id: 'n', type: 'note', props: { text: 'ok' } } } }),
    }, t.ctx)
    await rebuildIndex(t.vault, t.ctx)

    const db = openIndex(t.vault, t.env, 'linux')
    const prepare = db.prepare.bind(db)
    db.prepare = (sql) => {
      if (/INSERT INTO canvases/i.test(sql)) throw new Error('disk is full')
      return prepare(sql)
    }
    try {
      await expect(rebuildIndex(t.vault, { ...t.ctx, db })).rejects.toThrow('disk is full')
      const ids = prepare('SELECT id FROM canvases').all().map((r) => r.id)
      expect(ids).toContain('project:kept')
    } finally {
      db.close()
    }
  })
})
