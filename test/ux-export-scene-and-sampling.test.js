// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import {
  appendArrowOverlay,
  appendLineClone,
  buildExportBoard,
  insertMindEdgeOverlay,
} from '../src/canvas-engine/export/exportScene.js'
import { buildGlanceSvg, inlineImages } from '../src/canvas-engine/export/glanceRenderer.js'
import { preserveRichCardHtml, rewriteKeepingBlocks } from '../src/canvas-engine/utils/richRewrite.js'
import { measureTextAnchors } from '../src/canvas-engine/utils/measureTextAnchors.js'
import { regionToImagePixelBox, sampleColorsInBrowser } from '../src/canvas-engine/utils/sampleShapeColors.js'

const SVG_NS = 'http://www.w3.org/2000/svg'

function appendLiveNode(tag, className, id, parent = document.body) {
  const el = document.createElementNS(tag === 'g' || tag === 'svg' || tag === 'path' ? SVG_NS : 'http://www.w3.org/1999/xhtml', tag)
  if (className) el.setAttribute('class', className)
  if (id != null) el.setAttribute('data-id', id)
  parent.appendChild(el)
  return el
}

function makeSolidCanvasData(w, h, [r, g, b, a = 255]) {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r
    data[i + 1] = g
    data[i + 2] = b
    data[i + 3] = a
  }
  return data
}

describe('UX-136: exportScene overlay z-order', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    useCanvasStore.getState().reset()
  })

  it('sets arrow overlay zIndex to max exported zIndex + 1', () => {
    const arrowLayer = appendLiveNode('svg', 'nce-arrow-layer')
    appendLiveNode('g', 'nce-arrow', 'a1', arrowLayer)

    const cases = [
      {
        shapes: {
          s1: { id: 's1', type: 'note', zIndex: 5 },
          s2: { id: 's2', type: 'note', zIndex: 12 },
          a1: { id: 'a1', type: 'arrow', zIndex: 1 },
        },
        expected: '13',
      },
      {
        shapes: {
          s1: { id: 's1', type: 'note', zIndex: -5 },
          s2: { id: 's2', type: 'note' },
          a1: { id: 'a1', type: 'arrow', zIndex: -2 },
        },
        expected: '1',
      },
      {
        shapes: {
          s1: { id: 's1', type: 'note', zIndex: 5.5 },
          a1: { id: 'a1', type: 'arrow', zIndex: 0 },
        },
        expected: '7',
      },
    ]

    for (const c of cases) {
      const container = document.createElement('div')
      appendArrowOverlay(container, Object.keys(c.shapes), c.shapes, { x: 0, y: 0, w: 200, h: 200 }, 0, 200, 200)
      expect(container.lastElementChild.style.zIndex).toBe(c.expected)
    }
  })

  it('places mind-edge overlay immediately above exported frames and sets zIndex', () => {
    const makeContainer = (ids) => {
      const container = document.createElement('div')
      for (const id of ids) {
        const el = document.createElement('div')
        el.setAttribute('data-id', id)
        container.appendChild(el)
      }
      return container
    }

    const baseNode = (id, x, y, zIndex, parentId = null) => ({
      id,
      type: 'mindnode',
      x,
      y,
      w: 100,
      h: 40,
      zIndex,
      meta: { mindmap: { mapId: 'm1', parentId } },
    })

    // Frame zIndex 5, mindnodes 6 & 7 -> after frame, zIndex '6'
    {
      const shapes = {
        f1: { id: 'f1', type: 'frame', x: 0, y: 0, w: 500, h: 300, zIndex: 5 },
        r: baseNode('r', 20, 20, 6, null),
        c: baseNode('c', 200, 20, 7, 'r'),
      }
      const container = makeContainer(['f1', 'r', 'c'])
      insertMindEdgeOverlay(container, ['f1', 'r', 'c'], shapes, { x: 0, y: 0, w: 500, h: 300 }, 0, 500, 300)
      const order = [...container.children].map((el) => el.hasAttribute('data-export-mindedges') ? 'EDGES' : el.getAttribute('data-id'))
      expect(order).toEqual(['f1', 'EDGES', 'r', 'c'])
      expect(container.querySelector('[data-export-mindedges]').style.zIndex).toBe('6')
    }

    // Frame zIndex 5, mindnode tied at zIndex 5 -> after frame, zIndex '5'
    {
      const shapes = {
        f1: { id: 'f1', type: 'frame', x: 0, y: 0, w: 500, h: 300, zIndex: 5 },
        r: baseNode('r', 20, 20, 5, null),
        c: baseNode('c', 200, 20, 6, 'r'),
      }
      const container = makeContainer(['f1', 'r', 'c'])
      insertMindEdgeOverlay(container, ['f1', 'r', 'c'], shapes, { x: 0, y: 0, w: 500, h: 300 }, 0, 500, 300)
      const order = [...container.children].map((el) => el.hasAttribute('data-export-mindedges') ? 'EDGES' : el.getAttribute('data-id'))
      expect(order).toEqual(['f1', 'EDGES', 'r', 'c'])
      expect(container.querySelector('[data-export-mindedges]').style.zIndex).toBe('5')
    }

    // Lower-z note (1), frame (5), mindnodes (6, 7) -> after last frame, NOT before note
    {
      const shapes = {
        n1: { id: 'n1', type: 'note', x: 0, y: 0, w: 100, h: 100, zIndex: 1 },
        f1: { id: 'f1', type: 'frame', x: 0, y: 0, w: 500, h: 300, zIndex: 5 },
        r: baseNode('r', 20, 20, 6, null),
        c: baseNode('c', 200, 20, 7, 'r'),
      }
      const container = makeContainer(['n1', 'f1', 'r', 'c'])
      insertMindEdgeOverlay(container, ['n1', 'f1', 'r', 'c'], shapes, { x: 0, y: 0, w: 500, h: 300 }, 0, 500, 300)
      const order = [...container.children].map((el) => el.hasAttribute('data-export-mindedges') ? 'EDGES' : el.getAttribute('data-id'))
      expect(order).toEqual(['n1', 'f1', 'EDGES', 'r', 'c'])
      expect(container.querySelector('[data-export-mindedges]').style.zIndex).toBe('6')
    }

    // No frames, mindnodes zIndex 1, 2 -> inserted before first child, zIndex '0'
    {
      const shapes = {
        r: baseNode('r', 20, 20, 1, null),
        c: baseNode('c', 200, 20, 2, 'r'),
      }
      const container = makeContainer(['r', 'c'])
      insertMindEdgeOverlay(container, ['r', 'c'], shapes, { x: 0, y: 0, w: 500, h: 300 }, 0, 500, 300)
      const order = [...container.children].map((el) => el.hasAttribute('data-export-mindedges') ? 'EDGES' : el.getAttribute('data-id'))
      expect(order).toEqual(['EDGES', 'r', 'c'])
      expect(container.querySelector('[data-export-mindedges]').style.zIndex).toBe('0')
    }
  })
})

describe('UX-137: exportScene off-screen lines, missing tracking, cleanup, and CSS.escape', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    useCanvasStore.getState().reset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('keeps off-screen lines mounted during buildExportBoard without hanging', async () => {
    const store = useCanvasStore.getState()
    const origSetKeep = store.setCaptureKeepIds
    const seenKeep = []
    useCanvasStore.setState({
      setCaptureKeepIds: (ids) => {
        seenKeep.push([...ids])
        origSetKeep(ids)
        if (ids.includes('l-off') && !document.querySelector('.nce-line[data-id="l-off"]')) {
          const svg = appendLiveNode('svg', 'nce-line-slot')
          const g = appendLiveNode('g', 'nce-line', 'l-off', svg)
          appendLiveNode('path', '', null, g).setAttribute('d', 'M 0 0 L 100 20')
        }
      },
    })
    store.addShape({
      id: 'l-off',
      type: 'line',
      x: 5000,
      y: 5000,
      w: 100,
      h: 20,
      props: { points: [{ x: 0, y: 0 }, { x: 100, y: 20 }] },
    })

    const started = Date.now()
    const built = await buildExportBoard(['l-off'])
    const elapsed = Date.now() - started

    expect(seenKeep.some((ids) => ids.includes('l-off'))).toBe(true)
    expect(elapsed).toBeLessThan(500)
    expect(built.missing).toEqual([])
    expect(built.board.querySelector('.nce-line[data-id="l-off"]')).not.toBeNull()
    expect(useCanvasStore.getState().captureKeepIds).toEqual([])
    built.dispose()
  })

  it('records missing lines and arrows in missing', async () => {
    const store = useCanvasStore.getState()
    store.addShape({ id: 'n1', type: 'note', x: 0, y: 0, w: 100, h: 100, props: { content: 'hi' } })
    store.addShape({ id: 'l-miss', type: 'line', x: 0, y: 0, w: 100, h: 20, props: { points: [{ x: 0, y: 0 }, { x: 100, y: 20 }] } })
    store.addShape({ id: 'a-miss', type: 'arrow', x: 0, y: 0, w: 100, h: 20, props: { startX: 0, startY: 0, endX: 100, endY: 20 } })
    appendLiveNode('div', 'nce-shape', 'n1')

    const built = await buildExportBoard(['n1', 'l-miss', 'a-miss'])
    expect(built.missing).toContain('l-miss')
    expect(built.missing).toContain('a-miss')
    expect(built.missing).not.toContain('n1')
    built.dispose()
  })

  it('releases captureKeepIds and removes stage if buildExportBoard throws', async () => {
    const store = useCanvasStore.getState()
    store.addShape({ id: 'n-boom', type: 'note', x: 0, y: 0, w: 100, h: 100, props: { content: 'boom' } })
    const live = appendLiveNode('div', 'nce-shape', 'n-boom')
    live.cloneNode = () => { throw new Error('clone failed') }

    await expect(buildExportBoard(['n-boom'])).rejects.toThrow('clone failed')
    expect(document.querySelector('[data-a6-export-stage]')).toBeNull()
    expect(useCanvasStore.getState().captureKeepIds).toEqual([])
  })

  it('escapes special characters in shape, line, and arrow IDs with and without CSS.escape', async () => {
    const specialId = 'a"b:c[1]'
    const store = useCanvasStore.getState()
    store.addShape({ id: `s-${specialId}`, type: 'note', x: 0, y: 0, w: 100, h: 100, zIndex: 1, props: { content: 'ok' } })
    store.addShape({ id: `l-${specialId}`, type: 'line', x: 0, y: 0, w: 50, h: 50, zIndex: 2, props: { points: [{ x: 0, y: 0 }, { x: 50, y: 50 }] } })
    store.addShape({ id: `a-${specialId}`, type: 'arrow', x: 0, y: 0, w: 50, h: 50, zIndex: 3, props: { startX: 0, startY: 0, endX: 50, endY: 50 } })

    appendLiveNode('div', 'nce-shape', `s-${specialId}`)
    const lineSvg = appendLiveNode('svg', 'nce-line-slot')
    appendLiveNode('g', 'nce-line', `l-${specialId}`, lineSvg)
    const arrowLayer = appendLiveNode('svg', 'nce-arrow-layer')
    appendLiveNode('g', 'nce-arrow', `a-${specialId}`, arrowLayer)

    for (const hasEscape of [true, false]) {
      vi.stubGlobal('CSS', hasEscape ? { escape: (v) => String(v).replace(/([":[\]])/g, '\\$1') } : undefined)
      const built = await buildExportBoard([`s-${specialId}`, `l-${specialId}`, `a-${specialId}`])
      expect(built.missing).toEqual([])
      const liveShapes = useCanvasStore.getState().shapes
      const container = document.createElement('div')
      expect(appendLineClone(container, liveShapes[`l-${specialId}`], { x: 0, y: 0, w: 100, h: 100 }, 0, 100, 100)).toBe(true)
      expect(appendArrowOverlay(container, [`a-${specialId}`], liveShapes, { x: 0, y: 0, w: 100, h: 100 }, 0, 100, 100)).toEqual([])
      built.dispose()
    }
  })
})

describe('UX-138: glanceRenderer error caching and HTML entity decoding', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('does not cache failed image fetches and caches successful fetches', async () => {
    let calls = 0
    let shouldFail = true
    vi.stubGlobal('fetch', async () => {
      calls += 1
      if (shouldFail) return { ok: false, blob: async () => null }
      return { ok: true, blob: async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }) }
    })

    const shapes = {
      img: { id: 'img', type: 'image', props: { src: 'a6-asset://ux138-transient' } },
    }

    const first = await inlineImages(shapes, ['img'])
    expect(first.img.props.src).toBe('')
    expect(calls).toBe(1)

    shouldFail = false
    const second = await inlineImages(shapes, ['img'])
    expect(second.img.props.src).toMatch(/^data:image\/png;base64,/)
    expect(calls).toBe(2)

    const third = await inlineImages(shapes, ['img'])
    expect(third.img.props.src).toBe(second.img.props.src)
    expect(calls).toBe(2)
  })

  it('decodes &quot;, &#39;, and &#x27; before &amp; in schematic text', () => {
    const shapes = {
      n1: {
        id: 'n1',
        type: 'note',
        x: 0,
        y: 0,
        w: 400,
        h: 200,
        props: {
          color: 'yellow',
          content: '<p>It&#39;s &quot;A&quot; &amp; &#x27;B&#x27; &amp;quot;</p>',
        },
      },
    }
    const plan = {
      crop: { x: 0, y: 0, w: 400, h: 200 },
      width: 400,
      height: 200,
      scale: 1,
      shapeIds: ['n1'],
      ghosts: [],
      movedFrom: [],
      outlined: [],
      tags: [],
    }
    const svg = buildGlanceSvg(plan, shapes)
    expect(svg).toContain('It\'s &quot;A&quot; &amp; \'B\' &amp;quot;')
    expect(svg).not.toContain('&#39;')
    expect(svg).not.toContain('&#x27;')
    expect(svg).not.toContain('&amp;amp;quot;')
  })
})

describe('UX-139: richRewrite task lists, nested lists, and mixed list tags', () => {
  it('returns null on taskList HTML', () => {
    const taskHtml = '<ul data-type="taskList" class="task-list"><li data-type="taskItem" data-checked="false"><p>Buy milk</p></li></ul>'
    expect(rewriteKeepingBlocks(taskHtml, 'Buy milk')).toBeNull()
    expect(preserveRichCardHtml(taskHtml, 'Buy milk')).toBeNull()
  })

  it('returns null on nested lists inside list items', () => {
    const nestedUl = '<ul><li>Parent<ul><li>Child</li></ul></li></ul>'
    const nestedOl = '<ul><li><p>Parent</p><ol><li>Child</li></ol></li></ul>'
    expect(rewriteKeepingBlocks(nestedUl, 'Parent\nChild')).toBeNull()
    expect(rewriteKeepingBlocks(nestedUl, 'Parent Child')).toBeNull()
    expect(rewriteKeepingBlocks(nestedOl, 'Parent\nChild')).toBeNull()
    expect(rewriteKeepingBlocks(nestedOl, 'Parent Child')).toBeNull()
  })

  it('preserves each list item owning tag on mixed lists', () => {
    const separated = '<ol><li>Step 1</li><li>Step 2</li></ol><p>Note</p><ul><li>Bullet A</li><li>Bullet B</li></ul>'
    expect(rewriteKeepingBlocks(separated, 'Step 1!\nStep 2!\nNote!\nBullet A!\nBullet B!')).toBe(
      '<ol><li>Step 1!</li><li>Step 2!</li></ol><p>Note!</p><ul><li>Bullet A!</li><li>Bullet B!</li></ul>',
    )

    const adjacent = '<ol><li>First</li><li>Second</li></ol><ul><li>Bullet A</li><li>Bullet B</li></ul>'
    expect(rewriteKeepingBlocks(adjacent, 'First 1\nSecond 2\nBullet A 3\nBullet B 4')).toBe(
      '<ol><li>First 1</li><li>Second 2</li></ol><ul><li>Bullet A 3</li><li>Bullet B 4</li></ul>',
    )
  })
})

describe('UX-140: measureTextAnchors separators, rotation, and scroll clipping', () => {
  it('inserts block and <br> separators without shifting DOM text offsets', () => {
    const root = document.createElement('div')
    root.className = 'nce-shape'
    const content = document.createElement('div')
    content.className = 'nce-text__content'
    content.innerHTML = '<p>Alpha</p><p>Beta</p><p>Line one<br>Line two</p><p>Hello <strong>world</strong></p>'
    root.appendChild(content)
    root.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300 })

    const recordedRanges = []
    const origCreateRange = document.createRange.bind(document)
    vi.spyOn(document, 'createRange').mockImplementation(() => {
      const range = origCreateRange()
      const origSetStart = range.setStart.bind(range)
      const origSetEnd = range.setEnd.bind(range)
      range.setStart = (node, off) => {
        range._rec = { startNode: node, startOffset: off }
        return origSetStart(node, off)
      }
      range.setEnd = (node, off) => {
        range._rec = { ...range._rec, endNode: node, endOffset: off }
        recordedRanges.push(range._rec)
        return origSetEnd(node, off)
      }
      range.getClientRects = () => [{ left: 20, top: 40, width: 80, height: 18 }]
      return range
    })

    const shape = { id: 'doc-1', type: 'text', x: 0, y: 0, w: 400, h: 300, props: { content: 'x' } }
    const out = measureTextAnchors(shape, ['Alpha Beta', 'AlphaBeta', 'Line one Line two', 'Hello world', 'Beta', 'Line two'], { rootEl: root })

    expect(out.anchors.map((a) => a.phrase)).toEqual(['Alpha Beta', 'Line one Line two', 'Hello world', 'Beta', 'Line two'])
    expect(out.missing).toEqual(['AlphaBeta'])

    const betaRange = recordedRanges[3]
    expect(betaRange.startNode.nodeValue).toBe('Beta')
    expect(betaRange.startOffset).toBe(0)
    expect(betaRange.endNode.nodeValue).toBe('Beta')
    expect(betaRange.endOffset).toBe(4)

    const lineTwoRange = recordedRanges[4]
    expect(lineTwoRange.startNode.nodeValue).toBe('Line two')
    expect(lineTwoRange.startOffset).toBe(0)
    expect(lineTwoRange.endNode.nodeValue).toBe('Line two')
    expect(lineTwoRange.endOffset).toBe(8)
    vi.restoreAllMocks()
  })

  it('maps rects accurately for rotated shapes at non-1x zoom', () => {
    const makeRotatedCase = (rotation, shapeW, shapeH, rangeScreenRect) => {
      const rad = (rotation * Math.PI) / 180
      const rotW = shapeW * Math.abs(Math.cos(rad)) + shapeH * Math.abs(Math.sin(rad))
      const rotH = shapeW * Math.abs(Math.sin(rad)) + shapeH * Math.abs(Math.cos(rad))
      const zoom = 0.5
      const hostRect = { left: 100, top: 50, width: rotW * zoom, height: rotH * zoom }

      const textNode = { nodeValue: 'target phrase' }
      const fakeDoc = {
        createTreeWalker() {
          let done = false
          return {
            nextNode() {
              if (done) return null
              done = true
              return textNode
            },
          }
        },
        createRange() {
          return {
            setStart() {},
            setEnd() {},
            getClientRects() { return [rangeScreenRect] },
          }
        },
      }
      const contentEl = { ownerDocument: fakeDoc }
      const rootEl = {
        getBoundingClientRect: () => hostRect,
        querySelector: (sel) => (sel === '.nce-text__content' ? contentEl : null),
      }
      const shape = { id: 'rot', type: 'text', x: 200, y: 100, w: shapeW, h: shapeH, rotation, props: { content: 'target phrase' } }
      return measureTextAnchors(shape, ['target phrase'], { rootEl }).anchors[0].rect
    }

    // 90° rotated 400x200 shape -> rotated host dims 200x400; at 0.5x zoom hostRect is 100x200 centered at (150, 150)
    // Shape center is (400, 200). Screen rect centered on hostRect (140..160, 140..160) -> page rect (380..420, 180..220).
    expect(makeRotatedCase(90, 400, 200, { left: 140, top: 140, width: 20, height: 20 })).toEqual({
      x: 380,
      y: 180,
      w: 40,
      h: 40,
    })

    // 45° rotated 200x200 shape -> rotated host dims ~282.843x282.843; at 0.5x zoom offset 10px right/down -> +20 page px from center
    const r45 = makeRotatedCase(45, 200, 200, {
      left: 100 + (200 * Math.SQRT2 * 0.5) / 2,
      top: 50 + (200 * Math.SQRT2 * 0.5) / 2,
      width: 20,
      height: 10,
    })
    expect(r45.x).toBe(300)
    expect(r45.y).toBe(200)
    expect(r45.w).toBe(40)
    expect(r45.h).toBe(20)
  })

  it('clips partial rects, drops scrolled-off lines, and marks fully scrolled-off phrases missing', () => {
    const rectsByQuery = {
      partial: [{ left: 20, top: 110, width: 60, height: 20 }],
      multiline: [
        { left: 20, top: 40, width: 60, height: 18 },
        { left: 20, top: 160, width: 60, height: 18 },
      ],
      hidden: [{ left: 20, top: 200, width: 60, height: 18 }],
    }
    const textNode = { nodeValue: 'partial multiline hidden' }
    let lastStart = 0
    const fakeDoc = {
      createTreeWalker() {
        let done = false
        return {
          nextNode() {
            if (done) return null
            done = true
            return textNode
          },
        }
      },
      createRange() {
        return {
          setStart(_n, off) { lastStart = off },
          setEnd() {},
          getClientRects() {
            if (lastStart === 0) return rectsByQuery.partial
            if (lastStart === 8) return rectsByQuery.multiline
            return rectsByQuery.hidden
          },
        }
      },
    }
    const contentEl = { ownerDocument: fakeDoc }
    const scrollEl = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 120 }),
    }
    const rootEl = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 120 }),
      querySelector: (sel) => {
        if (sel === '.text-document-content') return contentEl
        if (sel === '.nce-document__scroll') return scrollEl
        return null
      },
    }
    const shape = { id: 'doc', type: 'document', x: 10, y: 20, w: 200, h: 120, props: { content: 'partial multiline hidden' } }
    const out = measureTextAnchors(shape, ['partial', 'multiline', 'hidden'], { rootEl })

    expect(out.anchors.map((a) => a.phrase)).toEqual(['partial', 'multiline'])
    expect(out.missing).toEqual(['hidden'])
    expect(out.anchors[0].rect).toEqual({ x: 30, y: 130, w: 60, h: 10 })
    expect(out.anchors[1].lineRects).toHaveLength(1)
    expect(out.anchors[1].rect).toEqual({ x: 30, y: 60, w: 60, h: 18 })
  })
})

describe('UX-141: sampleShapeColors rotation, null/empty dimensions, asset URLs, timeout, and CORS retry', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('un-rotates region.rect around shape center for 90, 180, and -90 degree rotations', () => {
    const base = { id: 'img', type: 'image', x: 100, y: 100, w: 400, h: 200, props: {} }
    // Center of shape is (300, 200). At 90° CW, local top-left corner (x: 100..200, y: 100..200) moves to page (x: 300..400, y: 0..100).
    const box90 = regionToImagePixelBox({ rect: { x: 300, y: 0, w: 100, h: 100 } }, { ...base, rotation: 90 }, 400, 200)
    expect(box90.sx).toBeLessThan(30)
    expect(box90.sy).toBeLessThan(30)

    // At 180°, local top-left quadrant (local x:0..100, y:0..100) sits at page bottom-right (x:400..500, y:200..300)
    const box180 = regionToImagePixelBox({ rect: { x: 400, y: 200, w: 100, h: 100 } }, { ...base, rotation: 180 }, 400, 200)
    expect(box180.sx).toBeLessThan(30)
    expect(box180.sy).toBeLessThan(30)

    // At -90° CCW, local top-left (local x:0..100, y:0..100) sits at page (x:200..300, y:300..400)
    const boxNeg90 = regionToImagePixelBox({ rect: { x: 200, y: 300, w: 100, h: 100 } }, { ...base, rotation: -90 }, 400, 200)
    expect(boxNeg90.sx).toBeLessThan(30)
    expect(boxNeg90.sy).toBeLessThan(30)
  })

  it('treats null and empty rw/rh as point samples rather than 0x0 boxes', () => {
    const img = { id: 'img', type: 'image', x: 0, y: 0, w: 400, h: 400, props: {} }
    const point = regionToImagePixelBox({ rx: 0.5, ry: 0.5 }, img, 1000, 1000)
    const withNull = regionToImagePixelBox({ rx: 0.5, ry: 0.5, rw: null, rh: null }, img, 1000, 1000)
    const withEmpty = regionToImagePixelBox({ rx: 0.5, ry: 0.5, rw: '', rh: '' }, img, 1000, 1000)
    expect(withNull).toEqual(point)
    expect(withEmpty).toEqual(point)
  })

  it('resolves a6-asset:// URLs through resolveAssetSrc when loading images', async () => {
    const seen = []
    class FakeImage {
      constructor() {
        this.naturalWidth = 0
        this.naturalHeight = 0
      }
      set src(val) {
        seen.push(val)
        this._src = val
        this.naturalWidth = 20
        this.naturalHeight = 20
        queueMicrotask(() => this.onload?.())
      }
      get src() { return this._src }
    }
    vi.stubGlobal('Image', FakeImage)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage() {},
      getImageData: (_x, _y, w, h) => ({ data: makeSolidCanvasData(w, h, [239, 68, 68]) }),
    })

    const shape = { id: 'img-a6', type: 'image', x: 0, y: 0, w: 20, h: 20, props: { src: 'a6-asset://hash123' } }
    const out = await sampleColorsInBrowser({ getShape: () => shape }, { shapeIds: ['img-a6'] })
    expect(seen).toEqual(['/a6-asset/hash123'])
    expect(out.images[0].palette[0].hex).toBe('#ef4444')
  })

  it('times out hung image loads instead of hanging forever', async () => {
    vi.useFakeTimers()
    class HangingImage {
      set src(_v) {}
    }
    vi.stubGlobal('Image', HangingImage)

    const shape = { id: 'img-hang', type: 'image', x: 0, y: 0, w: 20, h: 20, props: { src: 'https://slow.example/a.png' } }
    const promise = sampleColorsInBrowser({ getShape: () => shape }, { shapeIds: ['img-hang'] })
    await vi.advanceTimersByTimeAsync(10_000)
    const out = await promise
    expect(out.images[0]).toEqual({ id: 'img-hang', error: 'Image pixels are not readable in this window' })
  })

  it('retries CORS load once when getImageData throws SecurityError on a live DOM img', async () => {
    const wrap = appendLiveNode('div', 'nce-shape', 'img-cors')
    const liveImg = document.createElement('img')
    Object.defineProperty(liveImg, 'complete', { value: true })
    Object.defineProperty(liveImg, 'naturalWidth', { value: 20 })
    Object.defineProperty(liveImg, 'naturalHeight', { value: 20 })
    liveImg.src = 'https://cdn.example/pic.png'
    wrap.appendChild(liveImg)

    const crossOrigins = []
    let corsMode = 'succeed'
    class CorsImage {
      constructor() {
        this.crossOrigin = null
        this.naturalWidth = 0
        this.naturalHeight = 0
      }
      set src(val) {
        crossOrigins.push(this.crossOrigin)
        this._src = val
        if (corsMode === 'onerror') {
          queueMicrotask(() => this.onerror?.())
          return
        }
        this.naturalWidth = 20
        this.naturalHeight = 20
        queueMicrotask(() => this.onload?.())
      }
      get src() { return this._src }
    }
    vi.stubGlobal('Image', CorsImage)

    let drawIdx = 0
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      const myIdx = drawIdx
      drawIdx += 1
      return {
        drawImage() {},
        getImageData: (_x, _y, w, h) => {
          if (myIdx === 0 || corsMode === 'tainted-twice') {
            throw new DOMException('Tainted canvas', 'SecurityError')
          }
          return { data: makeSolidCanvasData(w, h, [37, 99, 235]) }
        },
      }
    })

    const shape = { id: 'img-cors', type: 'image', x: 0, y: 0, w: 20, h: 20, props: { src: 'https://cdn.example/pic.png' } }
    const okOut = await sampleColorsInBrowser({ getShape: () => shape }, { shapeIds: ['img-cors'] })
    expect(crossOrigins).toEqual(['anonymous'])
    expect(okOut.images[0].palette[0].hex).toBe('#2563eb')

    crossOrigins.length = 0
    drawIdx = 0
    corsMode = 'tainted-twice'
    const failOut = await sampleColorsInBrowser({ getShape: () => shape }, { shapeIds: ['img-cors'] })
    expect(crossOrigins).toEqual(['anonymous'])
    expect(failOut.images[0]).toEqual({ id: 'img-cors', error: 'Image pixel read blocked (cross-origin)' })

    crossOrigins.length = 0
    drawIdx = 0
    corsMode = 'onerror'
    const errOut = await sampleColorsInBrowser({ getShape: () => shape }, { shapeIds: ['img-cors'] })
    expect(crossOrigins).toEqual(['anonymous'])
    expect(errOut.images[0]).toEqual({ id: 'img-cors', error: 'Image pixel read blocked (cross-origin)' })
  })
})
