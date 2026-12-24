import { beforeEach, describe, expect, it } from 'vitest'
import {
  DRAFT_STORAGE_PREFIX,
  MAX_DRAFTS,
  readComposerDraft,
  writeComposerDraft,
} from '../src/services/emComposerDraft.js'

function memoryStorage() {
  const map = new Map()
  return {
    get length() { return map.size },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: (k) => { map.delete(k) },
    clear: () => map.clear(),
  }
}

describe('Em composer drafts', () => {
  beforeEach(() => {
    globalThis.localStorage = memoryStorage()
  })

  it('keeps a draft with its own board and nowhere else', () => {
    writeComposerDraft('project-a', 'half a thought')
    expect(readComposerDraft('project-a')).toBe('half a thought')
    expect(readComposerDraft('project-b')).toBe('')
  })

  it('drops the draft when the box is cleared or sent', () => {
    writeComposerDraft('project-a', 'hello')
    writeComposerDraft('project-a', '   ')
    expect(readComposerDraft('project-a')).toBe('')
    expect(localStorage.length).toBe(0)
  })

  it('keeps only the most recent drafts', () => {
    for (let i = 0; i < MAX_DRAFTS + 5; i += 1) {
      localStorage.setItem(`${DRAFT_STORAGE_PREFIX}old-${i}`, JSON.stringify({ text: 'x', at: i }))
    }
    writeComposerDraft('fresh', 'newest')
    let drafts = 0
    for (let i = 0; i < localStorage.length; i += 1) {
      if (localStorage.key(i).startsWith(DRAFT_STORAGE_PREFIX)) drafts += 1
    }
    expect(drafts).toBe(MAX_DRAFTS)
    expect(readComposerDraft('fresh')).toBe('newest')
    expect(readComposerDraft('old-0')).toBe('')
  })

  it('reads nothing from a broken entry', () => {
    localStorage.setItem(`${DRAFT_STORAGE_PREFIX}bad`, '{nope')
    expect(readComposerDraft('bad')).toBe('')
  })
})
