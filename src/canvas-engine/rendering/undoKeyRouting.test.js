import { describe, it, expect } from 'vitest'
import { isUndoRedoCombo, isEmptyTypingTarget } from './undoKeyRouting'

const combo = (key, mods = {}) => ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods })

describe('isUndoRedoCombo', () => {
  it('matches Cmd+Z and Ctrl+Z (undo)', () => {
    expect(isUndoRedoCombo(combo('z', { metaKey: true }))).toBe(true)
    expect(isUndoRedoCombo(combo('z', { ctrlKey: true }))).toBe(true)
  })

  it('matches redo combos — Cmd+Shift+Z and Ctrl+Y', () => {
    expect(isUndoRedoCombo(combo('Z', { metaKey: true, shiftKey: true }))).toBe(true)
    expect(isUndoRedoCombo(combo('y', { ctrlKey: true }))).toBe(true)
  })

  it('rejects plain z, Alt combos, and other shortcut keys', () => {
    expect(isUndoRedoCombo(combo('z'))).toBe(false)
    expect(isUndoRedoCombo(combo('z', { metaKey: true, altKey: true }))).toBe(false)
    expect(isUndoRedoCombo(combo('c', { metaKey: true }))).toBe(false)
  })
})

describe('isEmptyTypingTarget', () => {
  it('treats an empty textarea/input as empty (post-send chat box)', () => {
    expect(isEmptyTypingTarget({ tagName: 'TEXTAREA', value: '' })).toBe(true)
    expect(isEmptyTypingTarget({ tagName: 'INPUT', value: '' })).toBe(true)
  })

  it('treats a control with a draft as NOT empty — native text undo wins', () => {
    expect(isEmptyTypingTarget({ tagName: 'TEXTAREA', value: 'draft reply' })).toBe(false)
    expect(isEmptyTypingTarget({ tagName: 'INPUT', value: 'x' })).toBe(false)
  })

  it('handles contentEditable (TipTap-style) targets by text content', () => {
    expect(isEmptyTypingTarget({ tagName: 'DIV', isContentEditable: true, textContent: '' })).toBe(true)
    expect(isEmptyTypingTarget({ tagName: 'DIV', isContentEditable: true, textContent: '  \n ' })).toBe(true)
    expect(isEmptyTypingTarget({ tagName: 'DIV', isContentEditable: true, textContent: 'draft' })).toBe(false)
  })

  it('treats non-text controls (select, null) as empty', () => {
    expect(isEmptyTypingTarget({ tagName: 'SELECT' })).toBe(true)
    expect(isEmptyTypingTarget(null)).toBe(true)
  })
})
