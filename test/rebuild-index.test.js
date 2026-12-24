import { afterEach, describe, expect, it } from 'vitest'
import { writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { initVault } from '../src/commands/init.js'
import { rebuildIndex, saveAsset, saveCanvas, openIndex } from '../src/storage/store.js'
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
