import { describe, expect, it } from 'vitest'
import { buildBoardIndex } from '../../../shared/boardIndex.js'
import { planGlance, GLANCE_ACCENT } from '../../../shared/boardGlance.js'
import { buildStoreState } from '../../runtime/store-state.js'
import { buildGlanceSvg, LIVE_CAPTURE_BUDGET_MS, wrapText } from './glanceRenderer.js'
import { GLANCE_RENDER_TIMEOUT_MS } from '../../runtime/glance.js'

const note = (id, content, x, y) => ({ id, type: 'note', x, y, w: 200, h: 120, props: { content, color: 'yellow' } })
const circle = { id: 'd1', type: 'draw', x: -20, y: -20, w: 240, h: 160, props: { points: [{ x: 0, y: 80 }, { x: 120, y: 0 }, { x: 240, y: 80 }, { x: 120, y: 160 }, { x: 0, y: 80 }], color: '#1a1a1a', size: 'm' } }
const board = (shapes) => buildBoardIndex(buildStoreState({ shapes }))
const byId = (shapes) => Object.fromEntries(shapes.map((s) => [s.id, s]))

describe('glance svg', () => {
  const before = [note('n1', 'Budget', 0, 0), note('n2', 'Old idea', 300, 0)]
  const after = [before[0], circle]
  const { plan } = planGlance({ target: 'changes', previous: board(before), current: board(after) })
  const svg = buildGlanceSvg(plan, byId(after))

  it('is plain SVG over the crop, flat white, no foreignObject', () => {
    expect(svg).toMatch(new RegExp(`^<svg [^>]*width="${plan.width}" height="${plan.height}" viewBox="${plan.crop.x} ${plan.crop.y} ${plan.crop.w} ${plan.crop.h}"`))
    expect(svg).toContain('fill="#FFFFFF"')
    expect(svg).not.toContain('foreignObject')
    expect(svg).not.toMatch(/filter|shadow/i)
  })

  it('draws the note text, outlines the change, ghosts the removal and tags all three', () => {
    expect(svg).toContain('>Budget</text>')
    expect(svg).toContain(`stroke="${GLANCE_ACCENT}"`)
    expect(svg).toMatch(/<rect x="300" y="0" width="200" height="120"[^>]*stroke-dasharray/)
    const tagNumbers = [...svg.matchAll(/font-weight="700" fill="#FFFFFF">(\d+)<\/text>/g)].map((m) => m[1])
    expect(tagNumbers).toEqual(['1', '2', '3'])
    expect(plan.key.split('\n').slice(1)).toEqual([
      '1 = drawing (added) — id d1',
      '2 = note "Old idea" (removed) — id n2',
      '3 = note "Budget" — id n1',
    ])
  })

  it('keeps tags the same size in the image at any scale', () => {
    const r = Number(svg.match(/<circle [^>]*r="([\d.]+)"/)[1])
    expect(r * plan.scale).toBeCloseTo(11, 5)
  })
})

describe('wrapText', () => {
  it('wraps by width and ellipsises what does not fit', () => {
    expect(wrapText('one two three four five six', 10, 60, 5)).toEqual(['one two', 'three four', 'five six'])
    const lines = wrapText('alpha beta gamma delta epsilon zeta eta theta', 10, 60, 2)
    expect(lines).toHaveLength(2)
    expect(lines[1].endsWith('…')).toBe(true)
  })
})

// A handwritten plan is hundreds of separate pen strokes, not 80 artifacts.
describe('dense handwriting', () => {
  it('renders every stroke for changes, view, selection and a single-stroke lookup without covering the letters', () => {
    const strokes = Array.from({ length: 320 }, (_, i) => ({
      ...circle, id: `ink-${i}`, x: (i % 40) * 12, y: Math.floor(i / 40) * 30,
      w: 8, h: 20,
      props: { ...circle.props, points: [{ x: 0, y: 0 }, { x: 4, y: 20 }, { x: 8, y: 0 }] },
    }))
    const current = buildBoardIndex(buildStoreState({ shapes: strokes, selectedIds: strokes.map(s => s.id) }))
    for (const target of ['changes', 'view', 'selection', 'shapeIds']) {
      const { plan } = planGlance({
        target, previous: board([]), current, shapeIds: ['ink-160'],
        viewport: { x: -120, y: -120, width: 800, height: 600 },
      })
      if (target === 'changes') expect(plan.shapeIds).toHaveLength(320)
      const expected = strokes.filter(s => s.x < plan.crop.x + plan.crop.w && s.x + s.w > plan.crop.x
        && s.y < plan.crop.y + plan.crop.h && s.y + s.h > plan.crop.y)
      expect(plan.shapeIds).toHaveLength(expected.length)
      const svg = buildGlanceSvg(plan, byId(strokes))
      expect([...svg.matchAll(/<path /g)]).toHaveLength(expected.length)
      expect(plan.tags).toHaveLength(0)
      expect(plan.outlined).toHaveLength(0)
    }
  })
})

describe('glance timing', () => {
  it('gives up on the live capture early enough for the schematic to reach Em in time', () => {
    // Em waits GLANCE_RENDER_TIMEOUT_MS for the picture; leave a second for the fallback.
    expect(LIVE_CAPTURE_BUDGET_MS + 1000).toBeLessThan(GLANCE_RENDER_TIMEOUT_MS)
  })
})
