/**
 * @vitest-environment node
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { putAsset } from '../../../src/vault/assets.js'
import { listStyleCards, readStyleCard } from '../../../src/vault/styles.js'
import { executeToolCall } from './index.js'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

describe('read_style / list_styles', () => {
  let vaultRoot
  beforeEach(async () => {
    vaultRoot = await mkdtemp(join(tmpdir(), 'a6-styles-'))
    vi.stubEnv('A6_OPENROUTER_API_KEY', 'test-key')
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(vaultRoot, { recursive: true, force: true })
  })

  async function ctxWithImages() {
    const asset = await putAsset(vaultRoot, PNG, 'image/png')
    const shapes = {
      'img-1': { id: 'img-1', type: 'image', props: { src: asset.href } },
      'img-2': { id: 'img-2', type: 'image', props: { src: `data:image/png;base64,${PNG.toString('base64')}` } },
      'note-1': { id: 'note-1', type: 'note', props: {} },
    }
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ name: 'Quiet Editorial', palette: { paper: '#EEE8E3', ink: '#111111' } }) } }],
      }),
    }))
    return { vaultRoot, fetchImpl, getStoreState: () => ({ shapes }) }
  }

  it('reads images from the board, saves the card in the vault and lists it', async () => {
    const ctx = await ctxWithImages()
    const result = await executeToolCall({ name: 'read_style', arguments: { shapeIds: ['img-1', 'img-2', 'note-1', 'gone'] } }, ctx)

    expect(result.status).toBe('ok')
    expect(result.styleId).toBe('quiet-editorial')
    expect(result.references).toBe(2)
    expect(result.savedTo).toBe('styles/quiet-editorial.json')
    expect(result.skipped).toHaveLength(2)
    expect(result.description).toContain('#111111 on #EEE8E3')

    const sent = JSON.parse(ctx.fetchImpl.mock.calls[0][1].body)
    const images = sent.messages[1].content.filter(part => part.type === 'image_url')
    expect(images.every(part => part.image_url.url.startsWith('data:image/png;base64,'))).toBe(true)

    const onDisk = JSON.parse(await readFile(join(vaultRoot, 'styles', 'quiet-editorial.json'), 'utf8'))
    expect(onDisk.palette.ink).toBe('#111111')
    expect(onDisk.sources).toEqual([
      { shapeId: 'img-1', asset: expect.stringMatching(/^a6-asset:\/\//) },
      { shapeId: 'img-2' },
    ])

    const listed = await executeToolCall({ name: 'list_styles', arguments: {} }, ctx)
    expect(listed.styles).toEqual([expect.objectContaining({ styleId: 'quiet-editorial', name: 'Quiet Editorial' })])
  })

  it('takes the page shape from the reference\'s measured size and suggests the format', async () => {
    const ctx = await ctxWithImages()
    const shapes = { poster: { id: 'poster', type: 'image', props: { src: `data:image/png;base64,${PNG.toString('base64')}`, w: 650, h: 937 } } }
    const result = await executeToolCall({ name: 'read_style', arguments: { shapeIds: ['poster'] } }, { ...ctx, getStoreState: () => ({ shapes }) })
    expect(result.suggestedFormat).toBe('poster')
    expect(result.next).toMatch(/composeStyledPages/)
    const onDisk = JSON.parse(await readFile(join(vaultRoot, 'styles', 'quiet-editorial.json'), 'utf8'))
    expect(onDisk.page).toMatchObject({ orientation: 'portrait', aspect: '1:1.44' })
  })

  it('survives a hand-edited card with a typo', async () => {
    const ctx = await ctxWithImages()
    await executeToolCall({ name: 'read_style', arguments: { shapeIds: ['img-1'] } }, ctx)
    const file = join(vaultRoot, 'styles', 'quiet-editorial.json')
    const card = JSON.parse(await readFile(file, 'utf8'))
    card.palette.ink = 'black'
    card.grid.columns = 'two'
    await writeFile(file, JSON.stringify(card))

    const read = await readStyleCard(vaultRoot, 'quiet-editorial')
    expect(read.palette.ink).toBe('#1A1917')
    expect(read.grid.columns).toBe(1)
    expect(await listStyleCards(vaultRoot)).toHaveLength(1)
  })

  it('validates before spending a vision call', async () => {
    const ctx = await ctxWithImages()
    const empty = await executeToolCall({ name: 'read_style', arguments: { shapeIds: [] } }, ctx)
    const tooMany = await executeToolCall({ name: 'read_style', arguments: { shapeIds: Array(9).fill('img-1') } }, ctx)
    expect(empty.status).toBe('error')
    expect(tooMany.status).toBe('error')
    expect(ctx.fetchImpl).not.toHaveBeenCalled()
  })

  it('says so when none of the shapes are images', async () => {
    const ctx = await ctxWithImages()
    const result = await executeToolCall({ name: 'read_style', arguments: { shapeIds: ['note-1'] } }, ctx)
    expect(result.status).toBe('error')
    expect(result.skipped[0]).toMatch(/not an image/)
    expect(ctx.fetchImpl).not.toHaveBeenCalled()
  })
})
