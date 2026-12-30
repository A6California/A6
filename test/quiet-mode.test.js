import { describe, expect, it } from 'vitest'
import { isBackslashShortcut, isQuietMode, planQuietModeToggle } from '../src/lib/quiet-mode.js'

describe('quiet mode', () => {
  it('detects quiet mode only when all panes are hidden', () => {
    expect(isQuietMode({ sidebar: false, em: false, notes: false })).toBe(true)
    expect(isQuietMode({})).toBe(true)
    expect(isQuietMode({ sidebar: true, em: false, notes: false })).toBe(false)
    expect(isQuietMode({ sidebar: false, em: true, notes: false })).toBe(false)
    expect(isQuietMode({ sidebar: false, em: false, notes: true })).toBe(false)
    expect(isQuietMode({ sidebar: true, em: true, notes: true })).toBe(false)
  })

  it('hides sidebar and Em together and restores them on the second toggle', () => {
    const first = planQuietModeToggle({ sidebar: true, em: true, notes: false }, null)
    expect(first).toEqual({
      next: { sidebar: false, em: false, notes: false, notesTarget: null },
      saved: { sidebar: true, em: true, notes: false, notesTarget: null },
    })

    const second = planQuietModeToggle(first.next, first.saved)
    expect(second).toEqual({
      next: { sidebar: true, em: true, notes: false, notesTarget: null },
      saved: null,
    })
  })

  it('preserves the active Notes target across Quiet mode', () => {
    const withDoc = planQuietModeToggle({ sidebar: false, em: false, notes: true, notesTarget: 'doc-42' }, null)
    expect(withDoc.saved).toEqual({ sidebar: false, em: false, notes: true, notesTarget: 'doc-42' })
    expect(planQuietModeToggle(withDoc.next, withDoc.saved)).toEqual({
      next: { sidebar: false, em: false, notes: true, notesTarget: 'doc-42' },
      saved: null,
    })

    const withList = planQuietModeToggle({ sidebar: true, em: true, notes: true, notesTarget: 'list' }, null)
    expect(planQuietModeToggle(withList.next, withList.saved)).toEqual({
      next: { sidebar: true, em: true, notes: true, notesTarget: 'list' },
      saved: null,
    })

    const withDefaultJournal = planQuietModeToggle({ sidebar: false, em: true, notes: true }, null)
    expect(withDefaultJournal.saved.notesTarget).toBe('journal')
    expect(planQuietModeToggle(withDefaultJournal.next, withDefaultJournal.saved).next.notesTarget).toBe('journal')
  })

  it('opens Em by default when leaving quiet mode with no open saved snapshot', () => {
    const expected = {
      next: { sidebar: false, em: true, notes: false, notesTarget: null },
      saved: null,
    }
    expect(planQuietModeToggle({ sidebar: false, em: false, notes: false }, null)).toEqual(expected)
    expect(planQuietModeToggle({ sidebar: false, em: false, notes: false }, { sidebar: false, em: false, notes: false })).toEqual(expected)
  })

  it('matches Mac and Windows backslash shortcuts, including Shift, and excludes Alt', () => {
    expect(isBackslashShortcut({ metaKey: true, code: 'Backslash', key: '\\' })).toBe(true)
    expect(isBackslashShortcut({ ctrlKey: true, code: 'Backslash', key: '\\' })).toBe(true)
    expect(isBackslashShortcut({ metaKey: true, key: '\\' })).toBe(true)
    expect(isBackslashShortcut({ ctrlKey: true, key: '\\' })).toBe(true)
    expect(isBackslashShortcut({ metaKey: true, shiftKey: true, code: 'Backslash', key: '|' })).toBe(true)
    expect(isBackslashShortcut({ ctrlKey: true, shiftKey: true, key: '|' })).toBe(true)
    expect(isBackslashShortcut({ metaKey: true, shiftKey: true, code: 'Backslash', key: '\\' })).toBe(true)

    expect(isBackslashShortcut({ metaKey: true, altKey: true, code: 'Backslash', key: '\\' })).toBe(false)
    expect(isBackslashShortcut({ ctrlKey: true, altKey: true, code: 'Backslash', key: '\\' })).toBe(false)
    expect(isBackslashShortcut({ code: 'Backslash', key: '\\' })).toBe(false)
    expect(isBackslashShortcut({ shiftKey: true, key: '|' })).toBe(false)
    expect(isBackslashShortcut({ metaKey: true, code: 'Slash', key: '/' })).toBe(false)
    expect(isBackslashShortcut(null)).toBe(false)
    expect(isBackslashShortcut(undefined)).toBe(false)
  })
})
