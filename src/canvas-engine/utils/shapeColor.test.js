import { describe, expect, it } from 'vitest'
import { AGENT_BUILT, AGENT_BUILT_LINE, TLDRAW_COLORS, categoryColor, colorPatchForType, resolveEditColor } from './shapeColor.js'
import { CATEGORY, EMPHASIS, EMPHASIS_TINT, NEUTRALS } from '../layout/boardTokens.js'
import { contrastRatio } from './colorContrast.js'
import { useCanvasStore } from '../core/store.js'

// A6-587: who builds decides the set. Agent-built fills take the soft
// category colours; people keep the bright set and the picker.

describe('colour words by who builds', () => {
  it('an agent fill word resolves to the soft set', () => {
    for (const [word, hex] of Object.entries(CATEGORY)) {
      expect(resolveEditColor(word, AGENT_BUILT)).toBe(hex)
    }
    expect(resolveEditColor('Light Blue', AGENT_BUILT)).toBe(CATEGORY.blue)
    expect(resolveEditColor('grey', AGENT_BUILT)).toBe(CATEGORY.gray)
    expect(resolveEditColor('purple', AGENT_BUILT)).toBe(CATEGORY.violet)
    expect(categoryColor('soft yellow')).toBe(CATEGORY.yellow)
  })

  it('without the agent flag, words keep the bright set', () => {
    expect(resolveEditColor('yellow')).toBe(TLDRAW_COLORS.yellow)
    expect(resolveEditColor('blue')).toBe('#7BB3D6')
    expect(resolveEditColor('teal')).toBeUndefined()
  })

  it('"emphasis" is brick as a line or letter, and a pale brick call-out as a fill (A6-589, A6-593)', () => {
    expect(resolveEditColor('emphasis', AGENT_BUILT)).toBe(EMPHASIS)
    expect(resolveEditColor(' Emphasis ', AGENT_BUILT_LINE)).toBe(EMPHASIS)
    for (const type of ['text', 'arrow', 'line']) {
      expect(Object.values(colorPatchForType(type, { fill: 'emphasis', color: 'emphasis' }, AGENT_BUILT))).toEqual([EMPHASIS])
    }
    for (const type of ['document', 'note', 'mindnode']) {
      expect(Object.values(colorPatchForType(type, { fill: 'emphasis', color: 'emphasis' }, AGENT_BUILT))).toEqual([EMPHASIS_TINT])
    }
    expect(colorPatchForType('frame', { fill: 'emphasis' }, AGENT_BUILT)).toEqual({ background: EMPHASIS_TINT, stroke: EMPHASIS, strokeWidth: 2 })
    expect(colorPatchForType('primitive', { fill: 'emphasis' }, AGENT_BUILT)).toEqual({ fill: EMPHASIS_TINT, stroke: EMPHASIS, strokeWidth: 2 })
    // Ink and muted text read on the tint.
    expect(contrastRatio(NEUTRALS.ink, EMPHASIS_TINT)).toBeGreaterThanOrEqual(7)
    expect(contrastRatio(NEUTRALS.muted, EMPHASIS_TINT)).toBeGreaterThanOrEqual(4.5)
    // A line keeps the bright set for hue words while taking the role.
    expect(resolveEditColor('blue', AGENT_BUILT_LINE)).toBe(TLDRAW_COLORS.blue)
    // People pick from the palette; the role is an agent word.
    expect(resolveEditColor('emphasis')).toBeUndefined()
  })

  it('an explicit hex is never changed, for anyone', () => {
    expect(resolveEditColor('#F5CA49', AGENT_BUILT)).toBe('#F5CA49')
    expect(resolveEditColor('rgb(1, 2, 3)', AGENT_BUILT)).toBe('rgb(1, 2, 3)')
    expect(colorPatchForType('note', { color: '#123456' }, AGENT_BUILT)).toEqual({ color: '#123456' })
  })

  it('agent words soften fills only; lines and letters keep the bright set', () => {
    expect(colorPatchForType('note', { fill: 'red' }, AGENT_BUILT)).toEqual({ color: CATEGORY.red })
    expect(colorPatchForType('frame', { fill: 'red' }, AGENT_BUILT)).toEqual({ background: CATEGORY.red })
    expect(colorPatchForType('text', { color: 'red' }, AGENT_BUILT)).toEqual({ color: TLDRAW_COLORS.red })
    expect(colorPatchForType('arrow', { color: 'red' }, AGENT_BUILT)).toEqual({ color: TLDRAW_COLORS.red })
  })

  it("a person's new sticky still gets the bright yellow, and a new index card is paper white", () => {
    const store = useCanvasStore.getState()
    store.reset()
    expect(store.getToolStyle('sticky').color).toBe('#F5CA49')
    expect(store.getToolStyle('note').color).toBe('#F7F1E6')
  })
})
