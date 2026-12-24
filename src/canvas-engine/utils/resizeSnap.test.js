import { describe, expect, it } from 'vitest'
import { SNAP_SCREEN_PX, snapResizeBox } from './resizeSnap'

const rect = (id, x, y, w, h, type = 'image') => ({ id, type, x, y, w, h })

function snap(opts) {
  return snapResizeBox({ zoom: 1, proportional: false, ...opts })
}

describe('snapResizeBox — edge snap', () => {
  it('snaps a dragged right edge to a nearby left edge and shows a vertical guide', () => {
    const origBbox = { x: 0, y: 0, w: 100, h: 100 }
    const box = { x: 0, y: 0, w: 197, h: 100 }
    const others = [rect('a', 200, 300, 50, 50)]
    const r = snap({ anchor: 'e', origBbox, box, others })
    expect(r.box).toEqual({ x: 0, y: 0, w: 200, h: 100 })
    expect(r.guides).toContainEqual({ type: 'v', x: 200 })
  })

  it('snaps a dragged edge to another shape center', () => {
    const origBbox = { x: 0, y: 0, w: 100, h: 100 }
    const box = { x: 0, y: 0, w: 100, h: 223 }
    const others = [rect('a', 400, 200, 300, 50)]
    const r = snap({ anchor: 's', origBbox, box, others })
    expect(r.box.h).toBe(225)
    expect(r.guides).toContainEqual({ type: 'h', y: 225 })
  })

  it('moves the left edge and keeps the right edge fixed for a west handle', () => {
    const origBbox = { x: 100, y: 0, w: 100, h: 100 }
    const box = { x: 54, y: 0, w: 146, h: 100 }
    const others = [rect('a', 0, 300, 50, 50)]
    const r = snap({ anchor: 'w', origBbox, box, others })
    expect(r.box).toEqual({ x: 50, y: 0, w: 150, h: 100 })
    expect(r.guides).toContainEqual({ type: 'v', x: 50 })
  })

  it('snaps both axes independently on a free corner drag', () => {
    const origBbox = { x: 0, y: 0, w: 100, h: 100 }
    const box = { x: 0, y: 0, w: 296, h: 402 }
    const others = [rect('a', 300, 400, 10, 10, 'note')]
    const r = snap({ anchor: 'se', origBbox, box, others })
    expect(r.box).toEqual({ x: 0, y: 0, w: 300, h: 400 })
    expect(r.guides).toContainEqual({ type: 'v', x: 300 })
    expect(r.guides).toContainEqual({ type: 'h', y: 400 })
  })

  it('leaves the box alone and shows no guides when nothing is near', () => {
    const origBbox = { x: 0, y: 0, w: 100, h: 100 }
    const box = { x: 0, y: 0, w: 150, h: 100 }
    const others = [rect('a', 400, 400, 120, 70)]
    const r = snap({ anchor: 'e', origBbox, box, others })
    expect(r.box).toEqual(box)
    expect(r.guides).toEqual([])
  })
})

describe('snapResizeBox — size match', () => {
  it('snaps the width to equal a nearby shape width and shows an equal-size indicator', () => {
    const origBbox = { x: 0, y: 0, w: 100, h: 100 }
    const box = { x: 0, y: 0, w: 236, h: 100 }
    const other = rect('a', 500, 500, 240, 90)
    const r = snap({ anchor: 'e', origBbox, box, others: [other] })
    expect(r.box.w).toBe(240)
    const size = r.guides.find((g) => g.type === 'size')
    expect(size).toMatchObject({ type: 'size', axis: 'w', value: 240 })
    expect(size.boxes).toEqual([
      { x: 500, y: 500, w: 240, h: 90 },
      { x: 0, y: 0, w: 240, h: 100 },
    ])
  })

  it('snaps the height to equal a nearby shape height', () => {
    const origBbox = { x: 0, y: 0, w: 100, h: 100 }
    const box = { x: 0, y: 0, w: 100, h: 183 }
    const r = snap({ anchor: 's', origBbox, box, others: [rect('a', 500, 500, 30, 180)] })
    expect(r.box.h).toBe(180)
    expect(r.guides).toContainEqual(expect.objectContaining({ type: 'size', axis: 'h', value: 180 }))
  })

  it('ignores connectors and ink as size sources', () => {
    const origBbox = { x: 0, y: 0, w: 100, h: 100 }
    const box = { x: 0, y: 0, w: 236, h: 100 }
    const others = [
      rect('arrow', 500, 500, 240, 90, 'arrow'),
      rect('line', 500, 700, 240, 90, 'line'),
      rect('ink', 500, 900, 240, 90, 'draw'),
    ]
    const r = snap({ anchor: 'e', origBbox, box, others })
    expect(r.box.w).toBe(236)
    expect(r.guides).toEqual([])
  })

  it('only size-matches shapes inside the visible viewport', () => {
    const origBbox = { x: 0, y: 0, w: 100, h: 100 }
    const box = { x: 0, y: 0, w: 236, h: 100 }
    const viewport = { x: -50, y: -50, w: 1000, h: 800 }
    const offscreen = rect('far', 5000, 5000, 240, 90)
    const r = snap({ anchor: 'e', origBbox, box, others: [offscreen], viewport })
    expect(r.box.w).toBe(236)
    const onscreen = rect('near', 500, 500, 240, 90)
    expect(snap({ anchor: 'e', origBbox, box, others: [onscreen], viewport }).box.w).toBe(240)
  })
})

describe('snapResizeBox — aspect-locked corners (images)', () => {
  const origBbox = { x: 0, y: 0, w: 200, h: 100 }

  it('a width match on a corner drag drives the height without distorting the image', () => {
    const box = { x: 0, y: 0, w: 296, h: 148 }
    const other = rect('b', 600, 600, 300, 150)
    const r = snapResizeBox({ anchor: 'se', origBbox, box, others: [other], zoom: 1, proportional: true })
    expect(r.box.w).toBeCloseTo(300, 9)
    expect(r.box.h).toBeCloseTo(150, 9)
    expect(r.box.w / r.box.h).toBeCloseTo(2, 9)
    expect(r.guides).toContainEqual(expect.objectContaining({ type: 'size', axis: 'w', value: 300 }))
  })

  it('a height edge snap on a corner drag drives the width', () => {
    const box = { x: 0, y: 0, w: 394, h: 197 }
    const other = rect('b', 600, 200, 40, 40, 'note')
    const r = snapResizeBox({ anchor: 'se', origBbox, box, others: [other], zoom: 1, proportional: true })
    expect(r.box.h).toBeCloseTo(200, 9)
    expect(r.box.w).toBeCloseTo(400, 9)
    expect(r.guides).toContainEqual({ type: 'h', y: 200 })
  })

  it('keeps the opposite corner fixed for a north-west drag', () => {
    const box = { x: -96, y: -48, w: 296, h: 148 }
    const other = rect('b', 600, 600, 300, 150)
    const r = snapResizeBox({ anchor: 'nw', origBbox, box, others: [other], zoom: 1, proportional: true })
    expect(r.box.x + r.box.w).toBeCloseTo(200, 9)
    expect(r.box.y + r.box.h).toBeCloseTo(100, 9)
    expect(r.box.w).toBeCloseTo(300, 9)
    expect(r.box.h).toBeCloseTo(150, 9)
  })

  it('picks the closest snap across both axes', () => {
    const box = { x: 0, y: 0, w: 296, h: 148 }
    const others = [
      rect('wide', 600, 600, 302, 10, 'note'),
      rect('tall', 900, 900, 10, 149, 'note'),
    ]
    const r = snapResizeBox({ anchor: 'se', origBbox, box, others, zoom: 1, proportional: true })
    expect(r.box.h).toBeCloseTo(149, 9)
    expect(r.box.w).toBeCloseTo(298, 9)
  })

  it('an aspect-locked edge drag keeps the cross axis centered', () => {
    const box = { x: 0, y: -24, w: 296, h: 148 }
    const other = rect('b', 600, 600, 300, 150)
    const r = snapResizeBox({ anchor: 'e', origBbox, box, others: [other], zoom: 1, proportional: true })
    expect(r.box.w).toBeCloseTo(300, 9)
    expect(r.box.h).toBeCloseTo(150, 9)
    expect(r.box.y + r.box.h / 2).toBeCloseTo(50, 9)
  })
})

describe('snapResizeBox — threshold is in screen px at any zoom', () => {
  it('uses the shared 8px threshold', () => {
    expect(SNAP_SCREEN_PX).toBe(8)
  })

  it.each([0.5, 1, 2])('zoom %s: 7 screen px snaps, 9 screen px does not', (zoom) => {
    const origBbox = { x: 0, y: 0, w: 100, h: 100 }
    const others = [rect('a', 300, 600, 200, 20, 'note')]
    const near = { x: 0, y: 0, w: 400 - 7 / zoom, h: 100 }
    const far = { x: 0, y: 0, w: 400 - 9 / zoom, h: 100 }
    expect(snapResizeBox({ anchor: 'e', origBbox, box: near, others, zoom }).box.w).toBe(400)
    expect(snapResizeBox({ anchor: 'e', origBbox, box: far, others, zoom }).box).toEqual(far)
  })

  it.each([0.5, 1, 2])('zoom %s: size match uses the same screen threshold', (zoom) => {
    const origBbox = { x: 0, y: 0, w: 100, h: 100 }
    const others = [rect('a', 600, 600, 240, 30)]
    const near = { x: 0, y: 0, w: 240 - 7 / zoom, h: 100 }
    const far = { x: 0, y: 0, w: 240 - 9 / zoom, h: 100 }
    expect(snapResizeBox({ anchor: 'e', origBbox, box: near, others, zoom }).box.w).toBe(240)
    expect(snapResizeBox({ anchor: 'e', origBbox, box: far, others, zoom }).box.w).toBe(far.w)
  })
})
