import { describe, expect, it } from 'vitest'
import {
  ALL_EXCLUSIVE_BLOCKS,
  INLINE_LIST_BLOCKS,
  toggleExclusiveBlock,
} from '../src/canvas-engine/utils/tiptapBlockToggle.js'

function createFakeEditor(activeSet = []) {
  const active = new Set(activeSet)
  const calls = []
  const chain = {
    focus() { calls.push('focus'); return chain },
    toggleBulletList() { calls.push('toggleBulletList'); return chain },
    toggleOrderedList() { calls.push('toggleOrderedList'); return chain },
    toggleTaskList() { calls.push('toggleTaskList'); return chain },
    toggleBlockquote() { calls.push('toggleBlockquote'); return chain },
    run() { calls.push('run'); return true },
  }
  return {
    calls,
    isActive: (name) => active.has(name),
    chain: () => chain,
  }
}

describe('toggleExclusiveBlock', () => {
  it('clears competing active blocks before toggling the requested block on', () => {
    const editor = createFakeEditor(['orderedList', 'blockquote'])
    toggleExclusiveBlock(editor, 'bulletList', ALL_EXCLUSIVE_BLOCKS)
    expect(editor.calls).toEqual([
      'focus',
      'toggleOrderedList',
      'toggleBlockquote',
      'toggleBulletList',
      'run',
    ])
  })

  it('toggles off without touching other blocks when the requested block is already active', () => {
    const editor = createFakeEditor(['taskList'])
    toggleExclusiveBlock(editor, 'taskList', ALL_EXCLUSIVE_BLOCKS)
    expect(editor.calls).toEqual(['focus', 'toggleTaskList', 'run'])
  })

  it('respects a restricted block list for inline card/text shapes', () => {
    const editor = createFakeEditor(['orderedList', 'blockquote'])
    toggleExclusiveBlock(editor, 'bulletList', INLINE_LIST_BLOCKS)
    expect(editor.calls).toEqual(['focus', 'toggleOrderedList', 'toggleBulletList', 'run'])
  })

  it('is a safe no-op for missing editor or unknown block name', () => {
    const editor = createFakeEditor(['bulletList'])
    toggleExclusiveBlock(null, 'bulletList')
    toggleExclusiveBlock(editor, 'unknownBlock')
    expect(editor.calls).toEqual([])
  })
})
