import { describe, expect, it } from 'vitest'
import {
  CANVAS_ICON_IDS,
  CANVAS_ICONS,
  canvasIconSvgInner,
  normalizeCanvasIconId,
  resolveCanvasIcon,
} from './canvasIconSet.js'

describe('canvas icon set', () => {
  it('ships exactly 36 curated Lucide icons', () => {
    expect(CANVAS_ICONS).toHaveLength(36)
    const ids = CANVAS_ICONS.map((icon) => icon.id)
    expect(new Set(ids).size).toBe(36)
    expect(ids).toEqual(CANVAS_ICON_IDS)
  })

  it('resolves aliases and unknown names to a known icon', () => {
    expect(normalizeCanvasIconId('Idea')).toBe('lightbulb')
    expect(normalizeCanvasIconId('map_pin')).toBe('map-pin')
    expect(normalizeCanvasIconId('not-a-real-icon')).toBe('lightbulb')
    expect(resolveCanvasIcon('heart').id).toBe('heart')
  })

  it('serializes Lucide nodes to SVG paths for export', () => {
    const inner = canvasIconSvgInner('lightbulb')
    expect(inner).toContain('<path')
    expect(inner).toContain('d="')
    expect(inner).not.toContain('key=')
  })
})
