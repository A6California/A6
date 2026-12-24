import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_NATIVE_COLOR_PALETTE,
  buildNativeSlotsFromSettingsPalette,
  syncNativePaletteFromSettings,
} from './nativeColorPalette'

describe('nativeColorPalette Settings sync', () => {
  beforeEach(() => {
    globalThis.localStorage = {
      store: new Map(),
      getItem(key) {
        return this.store.has(key) ? this.store.get(key) : null
      },
      setItem(key, value) {
        this.store.set(key, String(value))
      },
      removeItem(key) {
        this.store.delete(key)
      },
    }
    globalThis.window = {
      localStorage: globalThis.localStorage,
      dispatchEvent: vi.fn(),
    }
  })

  it('maps Settings Cool Slate swatches into native picker slots', () => {
    const slots = buildNativeSlotsFromSettingsPalette({
      id: 'cool-slate',
      colors: [
        { value: 'black', hex: '#1f2937' },
        { value: 'blue', hex: '#3b82f6' },
        { value: 'yellow', hex: '#f6d365' },
      ],
    })
    expect(slots[0]).toBe('#FFFFFF')
    expect(slots).toContain('#1F2937')
    expect(slots).toContain('#3B82F6')
    expect(slots).toHaveLength(DEFAULT_NATIVE_COLOR_PALETTE.length)
  })

  it('syncNativePaletteFromSettings writes Cool Slate blue into storage', () => {
    const written = syncNativePaletteFromSettings({
      defaultPaletteId: 'cool-slate',
      paletteLibrary: {
        'cool-slate': {
          id: 'cool-slate',
          colors: [
            { value: 'black', hex: '#1f2937' },
            { value: 'blue', hex: '#3b82f6' },
          ],
        },
      },
    })
    expect(written.map((h) => h.toUpperCase())).toContain('#3B82F6')
  })
})
