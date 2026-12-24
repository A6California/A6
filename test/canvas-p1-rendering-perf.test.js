import { describe, expect, it, vi } from 'vitest'
import { arrowRouteAvoid, buildConnectorRoute, resolveArrowEndpoints } from '../src/canvas-engine/utils/connectorGeometry.js'
import { offsetSurroundings } from '../src/canvas-engine/utils/elbowAvoid.js'
import { normalizeDocumentStaticHtml } from '../src/canvas-engine/shapes/DocumentShape.jsx'
import { hasAnyShape, syncDailyContentFlag } from '../src/canvas-engine/NativeCanvasView.jsx'

describe('arrowRouteAvoid zoom-independent board cache', () => {
  it('returns identical settled points across zoom levels and offsets cleanly for SVG export', () => {
    const shapes = {
      b1: { id: 'b1', type: 'primitive', x: 0, y: 0, w: 200, h: 100, props: { geo: 'rectangle' } },
      b2: { id: 'b2', type: 'primitive', x: 300, y: 0, w: 200, h: 100, props: { geo: 'rectangle' } },
      b3: { id: 'b3', type: 'primitive', x: 600, y: 0, w: 200, h: 100, props: { geo: 'rectangle' } },
      a1: {
        id: 'a1',
        type: 'arrow',
        x: 0,
        y: 0,
        props: {
          startX: 0,
          startY: 0,
          endX: 0,
          endY: 0,
          startBinding: { shapeId: 'b1' },
          endBinding: { shapeId: 'b3' },
          routing: 'elbow',
        },
      },
    }

    const r1 = arrowRouteAvoid(shapes.a1, shapes, {
      ...resolveArrowEndpoints(shapes.a1, shapes, 1),
      zoom: 1,
    })
    const rZoomedOut = arrowRouteAvoid(shapes.a1, shapes, {
      ...resolveArrowEndpoints(shapes.a1, shapes, 0.25),
      zoom: 0.25,
    })
    const rZoomedIn = arrowRouteAvoid(shapes.a1, shapes, {
      ...resolveArrowEndpoints(shapes.a1, shapes, 2),
      zoom: 2,
    })

    expect(r1?.settled?.().length).toBeGreaterThanOrEqual(2)
    expect(rZoomedOut?.settled?.()).toEqual(r1?.settled?.())
    expect(rZoomedIn?.settled?.()).toEqual(r1?.settled?.())
    // Reuses the settled route reference without re-running full surroundings per zoom.
    expect(rZoomedOut?.settled?.()).toBe(r1?.settled?.())

    const shifted = offsetSurroundings(r1, 100, 50)
    const origPts = r1.settled()
    const shiftedPts = shifted.settled()
    expect(shiftedPts).toEqual(origPts.map((p) => ({ x: p.x - 100, y: p.y - 50 })))

    const end1 = resolveArrowEndpoints(shapes.a1, shapes, 1)
    const route = buildConnectorRoute(end1.startTerm, end1.endTerm, {
      routing: 'elbow',
      strokeWidth: 2,
      avoid: r1,
    })
    expect(route.points).toEqual(origPts)
  })
})

describe('normalizeDocumentStaticHtml', () => {
  it('renders empty placeholder and escapes plain text lines safely', () => {
    expect(normalizeDocumentStaticHtml('')).toContain('data-placeholder="Start writing..."')
    expect(normalizeDocumentStaticHtml('   \n  ')).toContain('is-empty')

    const plain = normalizeDocumentStaticHtml('First <tag> line\nSecond & line')
    expect(plain).toBe('<p>First &lt;tag&gt; line</p><p>Second &amp; line</p>')
  })

  it('sanitizes unsafe markup while normalizing highlights and task lists', () => {
    const dirty = [
      '<h2>Title</h2>',
      '<script>alert(1)</script>',
      '<p onclick="evil()">Keep <mark data-color="#F6D45A">gold</mark> and <mark data-color="#ffffff">white</mark> <a href="javascript:alert(1)">bad</a></p>',
      '<ul data-type="taskList"><li data-type="taskItem"><input type="checkbox" checked />Done</li></ul>',
    ].join('')

    const out = normalizeDocumentStaticHtml(dirty)
    expect(out).not.toContain('<script')
    expect(out).not.toContain('onclick')
    expect(out).not.toContain('javascript:')
    expect(out).toContain('<mark data-color="#F6D45A" style="background-color: #F6D45A;')
    expect(out).toContain('<mark>white</mark>')
    expect(out).not.toContain('#ffffff')
    expect(out).toContain('class="task-list"')
    expect(out).toContain('class="task-item"')
    expect(out).toContain('data-checked="true"')
    expect(out).toContain('<label contenteditable="false"><input type="checkbox" checked="checked"><span></span></label><div><p>Done</p></div>')
  })

  it('matches TipTap markup for compact task items, empty paragraphs, tables, lists, and research citations', () => {
    const tiptapTask = '<ul data-type="taskList"><li data-checked="true" data-type="taskItem"><label><input type="checkbox" checked="checked"><span></span></label><div><p>Already expanded</p></div></li></ul>'
    const compact = [
      '<p></p>',
      '<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>Done</p></li><li data-type="taskItem" data-checked="false"><p>Open</p></li></ul>',
      '<table><thead><tr><th>A</th></tr></thead><tbody><tr><td>B</td></tr></tbody></table>',
      '<p>Claim<sup class="a6-cite"><a href="#src-1" title="Paper">1</a></sup>.</p>',
      '<ol class="a6-sources"><li id="src-1">Source One</li></ol>',
      tiptapTask,
    ].join('')

    const out = normalizeDocumentStaticHtml(compact)
    expect(out).toContain('<p><br class="ProseMirror-trailingBreak"></p>')
    expect(out).toContain('<label contenteditable="false"><input type="checkbox" checked="checked"><span></span></label><div><p>Done</p></div>')
    expect(out).toContain('<label contenteditable="false"><input type="checkbox"><span></span></label><div><p>Open</p></div>')
    expect(out).toContain('<table class="a6-table">')
    expect(out).toContain('<a href="#src-1" title="Paper"><sup class="a6-cite">1</sup></a>')
    expect(out).toContain('<li id="src-1"><p>Source One</p></li>')
    expect(out).toContain('<label><input type="checkbox" checked="checked"><span></span></label><div><p>Already expanded</p></div>')
  })
})

describe('daily content localStorage transition guard', () => {
  it('writes to storage only when board emptiness transitions', () => {
    const setItem = vi.fn()
    const removeItem = vi.fn()
    const storage = { setItem, removeItem }

    let prev = null
    prev = syncDailyContentFlag({ userId: 'u1', dateKey: '2026-12-11', shapes: {}, prevHasContent: prev, storage })
    expect(prev).toBe(false)
    expect(removeItem).toHaveBeenCalledTimes(1)
    expect(setItem).not.toHaveBeenCalled()

    // Repeated empty snapshots skip storage writes.
    prev = syncDailyContentFlag({ userId: 'u1', dateKey: '2026-12-11', shapes: {}, prevHasContent: prev, storage })
    expect(removeItem).toHaveBeenCalledTimes(1)

    // Adding first shape transitions to true -> setItem once.
    prev = syncDailyContentFlag({ userId: 'u1', dateKey: '2026-12-11', shapes: { a: { id: 'a' } }, prevHasContent: prev, storage })
    expect(prev).toBe(true)
    expect(setItem).toHaveBeenCalledTimes(1)
    expect(setItem).toHaveBeenCalledWith('a6:has-content:u1:2026-12-11', 'true')

    // Dragging/updating shapes while still non-empty writes 0 times.
    for (let i = 0; i < 20; i += 1) {
      prev = syncDailyContentFlag({ userId: 'u1', dateKey: '2026-12-11', shapes: { a: { id: 'a', x: i } }, prevHasContent: prev, storage })
    }
    expect(setItem).toHaveBeenCalledTimes(1)
    expect(removeItem).toHaveBeenCalledTimes(1)
    expect(hasAnyShape({})).toBe(false)
    expect(hasAnyShape({ a: { id: 'a' } })).toBe(true)
  })
})
