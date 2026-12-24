import { describe, expect, it } from 'vitest'
import { formatViewportPlacementLines } from './placementViewPrompt.js'

describe('formatViewportPlacementLines', () => {
  it('keeps the live camera and adds a zoomed-out working view when the camera is tight', () => {
    const lines = formatViewportPlacementLines(
      { x: 360, y: 200, width: 300, height: 260 },
      2.4,
    )
    expect(lines[0]).toBe('Viewport (visible camera): x 360–660, y 200–460; center (510, 330); zoom 2.4')
    expect(lines[1]).toContain('Placement working view (zoomed-out default): x -190–1210, y -120–780')
    expect(lines[1]).toContain('do not squeeze new work into a tight camera')
    expect(lines.join('\n')).not.toContain('Always place new shapes within the viewport range above')
  })

  it('does not invent a larger working view when the camera is already wide', () => {
    const lines = formatViewportPlacementLines({ x: 0, y: 0, w: 2000, h: 1400 }, 1)
    expect(lines[1]).toContain('x 0–2000, y 0–1400')
  })
})
