import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { appendMemory, listMemory, removeMemory } from '../src/vault/memory.js'

describe('memory rows can be removed again', () => {
  let vault
  beforeEach(async () => { vault = await mkdtemp(join(tmpdir(), 'a6-memory-ids-')) })
  afterEach(async () => { await rm(vault, { recursive: true, force: true }) })

  it('gives a row without an id one, so Settings and `a6 memory rm` can remove it', async () => {
    const row = await appendMemory(vault, 'facts', { content: 'Team name is Falcon' })
    expect(row.id).toMatch(/^facts_/)
    expect(await removeMemory(vault, row.id)).toBe(1)
    expect(await listMemory(vault, 'facts')).toEqual([])
  })

  it('keeps an id it was given', async () => {
    const row = await appendMemory(vault, 'facts', { id: 'fact_mine', content: 'x' })
    expect(row.id).toBe('fact_mine')
  })
})
