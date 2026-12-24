import { useState, useEffect } from 'react'
import {
  readStoredNativeColorPalette,
  NATIVE_COLOR_PALETTE_CHANGED_EVENT,
} from '../utils/nativeColorPalette'

/** Subscribe to the persisted 8-slot native canvas color palette. */
export function useNativeColorPalette() {
  const [paletteColors, setPaletteColors] = useState(() => readStoredNativeColorPalette())

  useEffect(() => {
    const onPaletteChanged = (e) => {
      const colors = Array.isArray(e?.detail?.colors)
        ? e.detail.colors
        : readStoredNativeColorPalette()
      setPaletteColors(colors)
    }
    window.addEventListener(NATIVE_COLOR_PALETTE_CHANGED_EVENT, onPaletteChanged)
    return () => window.removeEventListener(NATIVE_COLOR_PALETTE_CHANGED_EVENT, onPaletteChanged)
  }, [])

  return paletteColors
}
