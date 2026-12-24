import { describe, expect, it } from 'vitest'
import { buildSystemPrompt } from '../../../src/runtime/localPrompt.js'

describe('buildSystemPrompt viewport membership (A6-219)', () => {
  it('lists VP stickies as on-screen and far-left stickies as off-screen', () => {
    const prompt = buildSystemPrompt({
      soul: 'You are Em.',
      soulVersion: 'test',
      scene: {
        shapeCount: 5,
        page: { name: 'Home' },
        shapes: [
          { id: 's1', type: 'note', x: 120, y: 200, w: 160, h: 120, content: 'RL-VP1' },
          { id: 's2', type: 'note', x: 300, y: 200, w: 160, h: 120, content: 'RL-VP2' },
          { id: 's3', type: 'note', x: 288, y: 400, w: 160, h: 120, content: 'RL-VP3' },
          { id: 's4', type: 'note', x: -2200, y: 100, w: 160, h: 120, content: 'RL-OFF-1' },
          { id: 's5', type: 'note', x: -2100, y: 400, w: 160, h: 120, content: 'RL-GOV-1' },
        ],
        selectedShapes: [],
      },
      viewport: { x: 0, y: 0, width: 1400, height: 900 },
      zoomLevel: 1,
    })

    expect(prompt).toContain('Viewport membership (authoritative')
    expect(prompt).toContain('On-screen now (3): RL-VP1; RL-VP2; RL-VP3')
    expect(prompt).toContain('Off-screen now (2): RL-OFF-1; RL-GOV-1')
    expect(prompt).toContain('[on-screen]')
    expect(prompt).toContain('[off-screen]')
  })

  it('tells Em not to use memory for board inventory (A1)', () => {
    const prompt = buildSystemPrompt({
      soul: 'You are Em.',
      soulVersion: 'test',
      scene: { shapeCount: 0, page: { name: 'Home' }, shapes: [], selectedShapes: [] },
    })
    // The one prompt file: the board is the truth, memory is history.
    expect(prompt).toContain('The live board is the truth now. Chat, memory, and your own plan are history')
  })
})
