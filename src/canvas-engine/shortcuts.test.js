import { describe, it, expect } from 'vitest'
import { TOOL_KEYS, shortcutGroups, modifierLabel, shiftLabel, altLabel } from './shortcuts.js'

describe('shortcut help', () => {
  it('lists every tool key the canvas answers to', () => {
    const tools = shortcutGroups('⌘').find((group) => group.title === 'Tools')
    const listed = tools.rows.map((row) => row.keys).sort()
    expect(listed).toEqual(Object.keys(TOOL_KEYS).map((key) => key.toUpperCase()).sort())
    const noteRow = tools.rows.find((row) => row.keys === 'N')
    expect(noteRow.label).toContain('text')
  })

  it('names the modifier keys for the platform', () => {
    expect(modifierLabel('MacIntel')).toBe('⌘')
    expect(modifierLabel('Win32')).toBe('Ctrl+')
    expect(shiftLabel('MacIntel')).toBe('⇧')
    expect(shiftLabel('Win32')).toBe('Shift+')
    expect(altLabel('MacIntel')).toBe('⌥')
    expect(altLabel('Win32')).toBe('Alt+')
    const winKeys = shortcutGroups('Ctrl+').flatMap((group) => group.rows).map((row) => row.keys)
    expect(winKeys).toContain('Ctrl+Z')
    expect(winKeys).toContain('Shift+Ctrl+Z')
    expect(winKeys).toContain('Ctrl+G / Shift+Ctrl+G')
    expect(winKeys).toContain('Shift+Ctrl+C')
    expect(winKeys).toContain('Shift+Ctrl+T')
    expect(winKeys).toContain('Shift+Ctrl+0')
    expect(winKeys).toContain('Shift+Tab')
    expect(winKeys).toContain('Alt+Ctrl+J')
    expect(winKeys).toContain('Shift+Ctrl+J')
    expect(winKeys).toContain('Ctrl+\\')
    expect(winKeys).toContain('Shift+Ctrl+\\')
    expect(winKeys.some((k) => k.includes('⇧') || k.includes('⌥') || k.includes('⌘'))).toBe(false)
  })

  it('includes Quiet mode and sidebar toggle labels for Mac and Windows', () => {
    const macApp = shortcutGroups('⌘').find((group) => group.title === 'App').rows
    const winApp = shortcutGroups('Ctrl+').find((group) => group.title === 'App').rows
    expect(macApp).toContainEqual({ keys: '⌘\\', label: 'Quiet mode (hide or show both sidebars)' })
    expect(macApp).toContainEqual({ keys: '⇧⌘\\', label: 'Show or hide sidebar' })
    expect(winApp).toContainEqual({ keys: 'Ctrl+\\', label: 'Quiet mode (hide or show both sidebars)' })
    expect(winApp).toContainEqual({ keys: 'Shift+Ctrl+\\', label: 'Show or hide sidebar' })
  })

  it('includes all shipped Mac shortcuts including group, copy, reset view, prev frame, and notes modes', () => {
    const rows = shortcutGroups('⌘').flatMap((group) => group.rows)
    const keys = rows.map((row) => row.keys)
    expect(keys).toContain('⌘G / ⇧⌘G')
    expect(keys).toContain('⇧⌘C')
    expect(keys).toContain('⇧⌘T')
    expect(keys).toContain('⇧⌘0')
    expect(keys).toContain('⇧Tab')
    expect(keys).toContain('⌥⌘J')
    expect(keys).toContain('⇧⌘J')
    expect(rows.some((row) => row.label === 'Previous frame' && row.keys === '⇧Tab')).toBe(true)
  })

  it('has a row for the list itself', () => {
    expect(shortcutGroups().flatMap((group) => group.rows).some((row) => row.keys === '?')).toBe(true)
  })
})
