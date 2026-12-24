import { describe, expect, it } from 'vitest'
import { estimateTextAnchors, measureTextAnchors } from './measureTextAnchors.js'

const sampleShape = {
  id: 'text-1',
  type: 'text',
  x: 200,
  y: 100,
  w: 400,
  h: 300,
  props: {
    content: 'The increasing adoption of hybrid work reshaped teams. Our prior study showed missed discussions and limited rationale. GenAI acts as a co-developer.',
    fontSize: 16,
    lineHeight: 1.45,
  },
}

describe('measureTextAnchors', () => {
  it('estimates ordered phrase anchors cleanly when DOM is unavailable', () => {
    const out = estimateTextAnchors(sampleShape, [
      'hybrid work',
      'missed discussions',
      'co-developer',
      'not in paragraph',
    ])
    expect(out.source).toBe('estimated')
    expect(out.anchors).toHaveLength(3)
    expect(out.missing).toEqual(['not in paragraph'])
    expect(out.anchors[0].rect.y).toBeLessThan(out.anchors[1].rect.y)
    expect(out.anchors[1].rect.y).toBeLessThan(out.anchors[2].rect.y)
    expect(out.anchors[0].leftAnchor).toMatchObject({ side: 'w', gap: 10 })
    expect(out.anchors[0].rightAnchor).toMatchObject({ side: 'e', gap: 10 })
    expect(out.anchors[0].leftAnchor.level).toBeUndefined()
    expect(out.anchors[0].rightAnchor.level).toBeUndefined()
    expect(out.anchors[0].interiorAnchor.rx).toBeGreaterThan(0)
    expect(out.anchors[0].interiorAnchor.ry).toBeGreaterThan(0)
  })

  it('uses live DOM Range.getClientRects() and converts screen rects to page coordinates', () => {
    const fakeTextNode = {
      nodeValue: 'Hybrid work can result in missed discussions across teams.',
    }
    const fakeRange = {
      start: 0,
      end: 0,
      setStart(_node, off) { this.start = off },
      setEnd(_node, off) { this.end = off },
      getClientRects() {
        // Screen space scaled at 0.5x zoom with origin (50, 40)
        return [{ left: 50 + 60, top: 40 + 45, width: 80, height: 10 }]
      },
    }
    const fakeDoc = {
      createTreeWalker() {
        let done = false
        return {
          nextNode() {
            if (done) return null
            done = true
            return fakeTextNode
          },
        }
      },
      createRange() { return fakeRange },
    }
    const fakeContent = { ownerDocument: fakeDoc }
    const fakeShapeEl = {
      getBoundingClientRect() {
        // Shape is 400x300 in page space, rendered at 200x150 on screen (0.5x zoom)
        return { left: 50, top: 40, width: 200, height: 150 }
      },
      querySelector(sel) {
        return sel === '.nce-text__content' ? fakeContent : null
      },
    }

    const out = measureTextAnchors(sampleShape, ['missed discussions'], { rootEl: fakeShapeEl })
    expect(out.source).toBe('measured')
    expect(out.anchors).toHaveLength(1)
    const a = out.anchors[0]
    // 60 screen px * 2 = 120 page px from shape.x (200) -> 320
    // 45 screen px * 2 = 90 page px from shape.y (100) -> 190
    expect(a.rect).toEqual({ x: 320, y: 190, w: 160, h: 20 })
    // Midline y = 200 -> (200 - 100) / 300 = 0.333
    expect(a.leftAnchor).toEqual({ side: 'w', t: 0.333, gap: 10 })
    expect(a.rightAnchor).toEqual({ side: 'e', t: 0.333, gap: 10 })
    // Typographic wordAnchors offset outward (12px side, 6px top, 5px bottom) so pointers never obstruct glyphs:
    // left = (320 - 12 - 200)/400 = 0.27, right = (480 + 12 - 200)/400 = 0.73
    // top = (190 - 6 - 100)/300 = 0.28, bottom = (210 + 5 - 100)/300 = 0.383
    expect(a.wordAnchors.left).toEqual({ rx: 0.27, ry: 0.333 })
    expect(a.wordAnchors.right).toEqual({ rx: 0.73, ry: 0.333 })
    expect(a.wordAnchors.top).toEqual({ rx: 0.5, ry: 0.28 })
    expect(a.wordAnchors.bottom).toEqual({ rx: 0.5, ry: 0.383 })
    expect(a.interiorAnchor).toEqual(a.wordAnchors.bottom)
    expect(a.interiorEndAnchor).toEqual(a.wordAnchors.right)
  })
})
