import { describe, it, expect, beforeEach } from 'vitest'
import { useCanvasStore } from './store.js'

const s = () => useCanvasStore.getState()

function seedFrameNoteCircle() {
  // Frame (lowest z), then a top-level note painted in front of the frame,
  // then a circle created last (highest z) — the scenario from the bug report.
  s().addShape({ id: 'frame-1', type: 'frame', x: 0, y: 0, w: 500, h: 500, props: { label: 'F' } })
  s().addShape({ id: 'note-1', type: 'note', x: 80, y: 80, w: 280, h: 200, props: { content: 'Note' } })
  s().addShape({
    id: 'circle-1',
    type: 'primitive',
    x: 300,
    y: 120,
    w: 56,
    h: 56,
    props: { geo: 'ellipse', fill: '#333' },
  })
}

describe('frame z-order store (flat model)', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
  })

  it('a freshly created shape sits above an existing note', () => {
    seedFrameNoteCircle()
    expect(s().shapes['circle-1'].zIndex).toBeGreaterThan(s().shapes['note-1'].zIndex)
  })

  it('adopting a shape into a frame does NOT change its zIndex', () => {
    seedFrameNoteCircle()
    const before = s().shapes['circle-1'].zIndex
    s().setParent('circle-1', 'frame-1')
    expect(s().shapes['circle-1'].parentId).toBe('frame-1')
    // Still above the note — the whole point of the flat model.
    expect(s().shapes['circle-1'].zIndex).toBe(before)
    expect(s().shapes['circle-1'].zIndex).toBeGreaterThan(s().shapes['note-1'].zIndex)
  })

  it('ejecting a frame child does NOT change its zIndex', () => {
    seedFrameNoteCircle()
    s().setParent('circle-1', 'frame-1')
    const before = s().shapes['circle-1'].zIndex
    s().setParent('circle-1', null)
    expect(s().shapes['circle-1'].parentId).toBeNull()
    expect(s().shapes['circle-1'].zIndex).toBe(before)
  })

  it('bringToFront on a frame child lifts only the child, not the frame', () => {
    seedFrameNoteCircle()
    s().setParent('circle-1', 'frame-1')
    const frameZBefore = s().shapes['frame-1'].zIndex
    s().bringToFront(['circle-1'])
    expect(s().shapes['circle-1'].zIndex).toBeGreaterThan(s().shapes['note-1'].zIndex)
    // The frame must NOT jump to the front — that was the regression.
    expect(s().shapes['frame-1'].zIndex).toBe(frameZBefore)
  })

  it('a frame drawn around existing shapes lands behind every one of them', () => {
    s().addShape({ id: 'note-1', type: 'note', x: 80, y: 80, w: 280, h: 200, props: { content: 'Note' } })
    s().addShape({ id: 'note-2', type: 'note', x: 400, y: 80, w: 280, h: 200, props: { content: 'Note 2' } })
    s().addShape({ id: 'frame-1', type: 'frame', x: 0, y: 0, w: 800, h: 500, props: { label: 'Tray' } })

    // Ties are as bad as being in front: the renderer falls back to insertion
    // order, so an equal z-index hid the oldest shape under the frame.
    expect(s().shapes['frame-1'].zIndex).toBeLessThan(s().shapes['note-1'].zIndex)
    expect(s().shapes['frame-1'].zIndex).toBeLessThan(s().shapes['note-2'].zIndex)
  })

  it('keeps adopted children above the frame that adopted them', () => {
    s().addShape({ id: 'note-1', type: 'note', x: 80, y: 80, w: 280, h: 200, props: { content: 'Note' } })
    s().addShape({ id: 'frame-1', type: 'frame', x: 0, y: 0, w: 800, h: 500, props: { label: 'Tray' } })
    s().setParent('note-1', 'frame-1')

    expect(s().shapes['note-1'].zIndex).toBeGreaterThan(s().shapes['frame-1'].zIndex)
  })

  it('stacks each new frame behind the one before it', () => {
    s().addShape({ id: 'frame-1', type: 'frame', x: 0, y: 0, w: 500, h: 500, props: { label: 'A' } })
    s().addShape({ id: 'frame-2', type: 'frame', x: 0, y: 0, w: 500, h: 500, props: { label: 'B' } })
    expect(s().shapes['frame-2'].zIndex).toBeLessThan(s().shapes['frame-1'].zIndex)
  })

  it('addShape parents an arrow whose both ends sit in the same frame', () => {
    s().addShape({ id: 'frame-1', type: 'frame', x: 0, y: 0, w: 500, h: 500, props: { label: 'F' } })
    s().addShape({ id: 'note-a', type: 'note', parentId: 'frame-1', x: 40, y: 40, w: 80, h: 60, props: { content: 'A' } })
    s().addShape({ id: 'note-b', type: 'note', parentId: 'frame-1', x: 240, y: 40, w: 80, h: 60, props: { content: 'B' } })
    s().addShape({
      id: 'arrow-1',
      type: 'arrow',
      x: 40,
      y: 60,
      w: 280,
      h: 20,
      props: {
        startBinding: { shapeId: 'note-a' },
        endBinding: { shapeId: 'note-b' },
      },
    })
    expect(s().shapes['arrow-1'].parentId).toBe('frame-1')
  })

  it('bringToFront on a frame carries its children above the frame', () => {
    seedFrameNoteCircle()
    s().setParent('circle-1', 'frame-1')
    s().bringToFront(['frame-1'])
    // Frame ends up in front of the note, and its child stays above the frame.
    expect(s().shapes['frame-1'].zIndex).toBeGreaterThan(s().shapes['note-1'].zIndex)
    expect(s().shapes['circle-1'].zIndex).toBeGreaterThan(s().shapes['frame-1'].zIndex)
  })
})
