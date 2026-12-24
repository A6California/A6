// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = {
  shapes: {},
  exportSet: { shapeIds: [], bounds: null },
  camera: { z: 1 },
  html2canvasCalls: [],
  html2canvasThrows: false,
  renderForCaptureCalls: [],
  releaseCalls: 0,
  onRenderForCapture: null,
  svgString: null,
  canvasOps: new Map(),
  canvasOrder: [],
  canvasIds: new WeakMap(),
  nextCanvasId: 0,
}

function getCanvasId(canvas) {
  if (!state.canvasIds.has(canvas)) {
    state.nextCanvasId += 1
    state.canvasIds.set(canvas, state.nextCanvasId)
    state.canvasOrder.push(state.nextCanvasId)
    state.canvasOps.set(state.nextCanvasId, [])
  }
  return state.canvasIds.get(canvas)
}

function recordOp(canvas, op) {
  const id = getCanvasId(canvas)
  state.canvasOps.get(id).push(op)
}

function makeFakeContext(canvas) {
  const props = {
    fillStyle: '#000000',
    shadowColor: 'rgba(0, 0, 0, 0)',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    font: '14px Inter',
  }
  return new Proxy(props, {
    get(target, key) {
      if (key === 'canvas') return canvas
      if (key === 'measureText') {
        return () => ({ fontBoundingBoxAscent: 14, fontBoundingBoxDescent: 4 })
      }
      if (key in target) return target[key]
      if (key === 'fillRect') {
        return (x, y, w, h) => {
          recordOp(canvas, { op: 'fillRect', x, y, w, h, fillStyle: target.fillStyle })
        }
      }
      if (key === 'fill') {
        return (...args) => {
          recordOp(canvas, {
            op: 'fill',
            fillStyle: target.fillStyle,
            shadowColor: target.shadowColor,
            shadowBlur: target.shadowBlur,
            shadowOffsetY: target.shadowOffsetY,
            globalCompositeOperation: target.globalCompositeOperation,
            globalAlpha: target.globalAlpha,
            hasPath: args.length > 0,
          })
        }
      }
      if (key === 'drawImage') {
        return (src, ...rest) => {
          const srcId = src instanceof HTMLCanvasElement ? getCanvasId(src) : 'image'
          recordOp(canvas, { op: 'drawImage', srcId, args: rest })
        }
      }
      if (key === 'save' || key === 'restore' || key === 'translate' || key === 'rotate' || key === 'scale' || key === 'beginPath' || key === 'moveTo' || key === 'lineTo' || key === 'quadraticCurveTo' || key === 'closePath') {
        return (...args) => {
          recordOp(canvas, { op: String(key), args })
        }
      }
      return () => {}
    },
    set(target, key, value) {
      target[key] = value
      recordOp(canvas, { op: `set:${String(key)}`, value })
      return true
    },
  })
}

vi.mock('html2canvas', () => ({
  default: async (container, options) => {
    state.html2canvasCalls.push({
      containerHtml: container.outerHTML,
      containerBackground: container.style.background,
      options: { ...options },
      container,
    })
    if (state.html2canvasThrows) throw new Error('html2canvas boom')
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(options.width * options.scale)
    canvas.height = Math.round(options.height * options.scale)
    getCanvasId(canvas)
    return canvas
  },
}))

vi.mock('./exportRender.js', () => ({
  renderSelectionAsPng: async () => null,
}))

vi.mock('./exportScene.js', () => ({
  EXPORT_BACKGROUND: '#FDFCFB',
  EXPORT_PADDING: 32,
  renderForCapture: async (ids) => {
    state.renderForCaptureCalls.push([...ids])
    state.onRenderForCapture?.(ids)
    return async () => {
      state.releaseCalls += 1
    }
  },
  appendLineClone: () => {},
  insertMindEdgeOverlay: () => {},
  appendArrowOverlay: () => {},
  prepareExportClone: () => {},
}))

vi.mock('./exportUtils.js', () => ({
  resolveExportSet: () => ({
    shapeIds: [...state.exportSet.shapeIds],
    shapes: state.shapes,
    bounds: state.exportSet.bounds ? { ...state.exportSet.bounds } : null,
  }),
  writeImageToClipboard: async () => true,
  downloadPng: () => {},
  showExportToast: () => {},
}))

vi.mock('../core/store.js', () => ({
  useCanvasStore: {
    getState: () => ({
      shapes: state.shapes,
      camera: state.camera,
    }),
  },
}))

vi.mock('./svgSerializer.js', () => ({
  serializeSelectionAsSvg: () => state.svgString,
}))

vi.mock('../../utils/imageCompression.js', () => ({
  fetchImageSafe: async () => null,
}))

class FakePath2D {
  constructor(d) {
    this.d = d
  }
}

class FakeImage {
  constructor() {
    this.naturalWidth = 0
    this.naturalHeight = 0
    this.width = 0
    this.height = 0
    this._src = ''
  }
  get src() { return this._src }
  set src(val) {
    this._src = val
    queueMicrotask(() => {
      this.naturalWidth = 240
      this.naturalHeight = 160
      this.width = 240
      this.height = 160
      this.onload?.()
    })
  }
}

class FakeFileReader {
  readAsDataURL(blob) {
    queueMicrotask(() => {
      this.result = `data:${blob.type || 'image/png'};base64,ZmFrZQ==`
      this.onload?.()
    })
  }
}

const origGetContext = HTMLCanvasElement.prototype.getContext
const origToBlob = HTMLCanvasElement.prototype.toBlob
const origToDataURL = HTMLCanvasElement.prototype.toDataURL
const origGetBoundingClientRect = Element.prototype.getBoundingClientRect
const origRangeGetClientRects = Range.prototype.getClientRects
const origCreateObjectURL = URL.createObjectURL
const origRevokeObjectURL = URL.revokeObjectURL

const { captureSelectionAsPng, captureShapesAsPngDataUrl } = await import('./pngExporter.js')

function mountShape(id, html, styleCss = '') {
  const el = document.createElement('div')
  el.className = 'nce-shape'
  el.setAttribute('data-id', id)
  if (styleCss) el.style.cssText = styleCss
  el.innerHTML = html
  document.body.appendChild(el)
  return el
}

describe('pngExporter UX-78 / UX-79 / UX-83 fidelity regressions', () => {
  beforeEach(() => {
    state.shapes = {}
    state.exportSet = { shapeIds: [], bounds: null }
    state.camera = { z: 1 }
    state.html2canvasCalls = []
    state.html2canvasThrows = false
    state.renderForCaptureCalls = []
    state.releaseCalls = 0
    state.onRenderForCapture = null
    state.svgString = null
    state.canvasOps = new Map()
    state.canvasOrder = []
    state.canvasIds = new WeakMap()
    state.nextCanvasId = 0

    document.head.innerHTML = `
      <style>
        .nce-note, .nce-document, .nce-text { position: absolute; inset: 0; }
        .nce-note { background: #ffffff; }
        .nce-document { background: #ffffff; }
      </style>
    `
    document.body.innerHTML = ''

    HTMLCanvasElement.prototype.getContext = function getContext() {
      return makeFakeContext(this)
    }
    HTMLCanvasElement.prototype.toBlob = function toBlob(cb, type = 'image/png') {
      queueMicrotask(() => cb(new Blob(['png'], { type })))
    }
    HTMLCanvasElement.prototype.toDataURL = function toDataURL() {
      return 'data:image/png;base64,iVBORw0KGgo='
    }
    URL.createObjectURL = () => 'blob:fake-svg'
    URL.revokeObjectURL = () => {}
    vi.stubGlobal('Path2D', FakePath2D)
    vi.stubGlobal('Image', FakeImage)
    vi.stubGlobal('FileReader', FakeFileReader)
  })

  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = origGetContext
    HTMLCanvasElement.prototype.toBlob = origToBlob
    HTMLCanvasElement.prototype.toDataURL = origToDataURL
    Element.prototype.getBoundingClientRect = origGetBoundingClientRect
    Range.prototype.getClientRects = origRangeGetClientRects
    URL.createObjectURL = origCreateObjectURL
    URL.revokeObjectURL = origRevokeObjectURL
    vi.unstubAllGlobals()
  })

  it('UX-78: captures html2canvas transparently, fills #FDFCFB, paints shadows under baseCanvas, then multiplies highlight strokes on top', async () => {
    const note = { id: 'n1', type: 'note', x: 0, y: 0, w: 200, h: 120, zIndex: 1, props: { variant: 'card', color: 'white', shadow: true } }
    const hl = {
      id: 'h1',
      type: 'draw',
      x: 10,
      y: 20,
      w: 120,
      h: 24,
      zIndex: 2,
      props: { tool: 'highlight', color: '#FFD600', opacity: 0.55, size: 20, points: [{ x: 0, y: 10 }, { x: 80, y: 10 }] },
    }
    state.shapes = { n1: note, h1: hl }
    state.exportSet = { shapeIds: ['n1', 'h1'], bounds: { x: 0, y: 0, w: 200, h: 120 } }
    mountShape('n1', '<div class="nce-note"><div class="nce-note__body">Hello</div></div>')

    const blob = await captureSelectionAsPng(['n1', 'h1'], { scale: 2 })
    expect(blob).toBeTruthy()
    expect(state.html2canvasCalls).toHaveLength(1)

    const call = state.html2canvasCalls[0]
    expect(call.options.backgroundColor).toBeNull()
    expect(call.containerBackground).toBe('transparent')

    // Base canvas must NOT have multiply highlight strokes drawn onto a transparent background.
    const baseCanvasId = state.canvasOrder[0]
    const outCanvasId = state.canvasOrder[1]
    const baseOps = state.canvasOps.get(baseCanvasId) || []
    const outOps = state.canvasOps.get(outCanvasId) || []

    expect(baseOps.some((o) => o.op === 'set:globalCompositeOperation' && o.value === 'multiply')).toBe(false)

    const bgFillIdx = outOps.findIndex((o) => o.op === 'fillRect' && String(o.fillStyle).toUpperCase() === '#FDFCFB')
    const shadowFillIdx = outOps.findIndex((o) => o.op === 'fill' && String(o.shadowColor).includes('rgba(0,0,0,'))
    const drawBaseIdx = outOps.findIndex((o) => o.op === 'drawImage' && o.srcId === baseCanvasId)
    const multiplyIdx = outOps.findIndex((o) => o.op === 'set:globalCompositeOperation' && o.value === 'multiply')

    expect(bgFillIdx).toBeGreaterThanOrEqual(0)
    expect(shadowFillIdx).toBeGreaterThan(bgFillIdx)
    expect(drawBaseIdx).toBeGreaterThan(shadowFillIdx)
    expect(multiplyIdx).toBeGreaterThan(drawBaseIdx)
  })

  it('UX-78: skips deterministic drop shadow fill for bare text shapes', async () => {
    const note = { id: 'n1', type: 'note', x: 0, y: 0, w: 200, h: 120, zIndex: 1, props: { variant: 'card', color: 'white', shadow: true } }
    const text = { id: 't1', type: 'text', x: 0, y: 140, w: 200, h: 40, zIndex: 2, props: { content: 'Bare text' } }
    state.shapes = { n1: note, t1: text }
    state.exportSet = { shapeIds: ['n1', 't1'], bounds: { x: 0, y: 0, w: 200, h: 180 } }
    mountShape('n1', '<div class="nce-note"><div class="nce-note__body">Card</div></div>')
    mountShape('t1', '<div class="nce-text"><div class="nce-text__content">Bare text</div></div>')

    await captureSelectionAsPng(['n1', 't1'], { scale: 1 })

    const outCanvasId = state.canvasOrder[1]
    const outOps = state.canvasOps.get(outCanvasId) || []
    const shadowFills = outOps.filter((o) => o.op === 'fill' && String(o.shadowColor).includes('rgba(0,0,0,'))
    expect(shadowFills).toHaveLength(1)
  })

  it('UX-79: places data-export-highlights inside .nce-note and .nce-document with isolated z-index stacking in both export paths', async () => {
    const note = { id: 'n1', type: 'note', x: 0, y: 0, w: 260, h: 140, zIndex: 1, props: { variant: 'card', color: 'white' } }
    const doc = { id: 'd1', type: 'document', x: 280, y: 0, w: 260, h: 140, zIndex: 2, props: {} }
    state.shapes = { n1: note, d1: doc }
    state.exportSet = { shapeIds: ['n1', 'd1'], bounds: { x: 0, y: 0, w: 540, h: 140 } }

    mountShape('n1', '<div class="nce-note nce-note--white"><div class="nce-note__body"><mark style="background-color: rgb(246, 212, 90); color: rgb(26, 26, 26);">note mark</mark></div></div>')
    mountShape('d1', '<div class="nce-document"><div class="nce-document__content"><mark style="background-color: rgb(246, 212, 90); color: rgb(26, 26, 26);">doc mark</mark></div></div>')

    Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
      return { left: 10, top: 20, width: 260, height: 140, right: 270, bottom: 160, x: 10, y: 20 }
    }
    Range.prototype.getClientRects = function getClientRects() {
      return [{ left: 30, top: 44, width: 80, height: 20, right: 110, bottom: 64, x: 30, y: 44 }]
    }

    await captureSelectionAsPng(['n1', 'd1'], { scale: 1 })
    await captureShapesAsPngDataUrl(['n1', 'd1'], { scale: 1 })

    expect(state.html2canvasCalls).toHaveLength(2)
    for (const call of state.html2canvasCalls) {
      const noteHost = call.container.querySelector('[data-id="n1"] .nce-note')
      const docHost = call.container.querySelector('[data-id="d1"] .nce-document')
      for (const host of [noteHost, docHost]) {
        const layer = host.querySelector(':scope > [data-export-highlights]')
        expect(layer).toBeTruthy()
        expect(layer.style.zIndex).toBe('-1')
        expect(host.style.isolation).toBe('isolate')
        expect(host.style.zIndex).toBe('0')
        expect(host.style.position).not.toBe('relative')
        expect(host.querySelector('mark')).toBeNull()
        const bar = layer.querySelector('div')
        expect(bar).toBeTruthy()
        expect(bar.style.background).toBe('rgb(246, 212, 90)')
        const span = host.querySelector('span')
        expect(span).toBeTruthy()
        expect(span.style.background).toBe('transparent')
      }
    }
  })

  it('UX-79: temporarily clears clone transform while measuring rotated .nce-text marks and restores it afterward', async () => {
    const text = { id: 't1', type: 'text', x: 50, y: 50, w: 240, h: 48, rotation: 20, zIndex: 1, props: {} }
    state.shapes = { t1: text }
    state.exportSet = { shapeIds: ['t1'], bounds: { x: 0, y: 0, w: 320, h: 160 } }
    mountShape('t1', '<div class="nce-text"><div class="nce-text__content"><mark style="background-color: rgb(246, 212, 90);">rotated</mark></div></div>')

    const seenTransforms = []
    Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
      const shapeEl = this.closest('.nce-shape')
      const tf = shapeEl?.style?.transform || ''
      if (this.classList?.contains('nce-text')) {
        seenTransforms.push(tf)
      }
      const shift = tf && tf !== 'none' ? 100 : 0
      return { left: 20 + shift, top: 30 + shift, width: 240, height: 48, right: 260 + shift, bottom: 78 + shift, x: 20 + shift, y: 30 + shift }
    }
    Range.prototype.getClientRects = function getClientRects() {
      const shapeEl = this.startContainer?.parentElement?.closest('.nce-shape')
      const tf = shapeEl?.style?.transform || ''
      const shift = tf && tf !== 'none' ? 180 : 0
      return [{ left: 70 + shift, top: 40 + shift, width: 64, height: 20, right: 134 + shift, bottom: 60 + shift, x: 70 + shift, y: 40 + shift }]
    }

    await captureSelectionAsPng(['t1'], { scale: 1 })

    expect(seenTransforms.length).toBeGreaterThan(0)
    expect(seenTransforms.every((tf) => tf === 'none')).toBe(true)

    const clone = state.html2canvasCalls[0].container.querySelector('[data-id="t1"]')
    expect(clone.style.transform).toBe('rotate(20deg)')
    const bar = clone.querySelector('.nce-text > [data-export-highlights] > div')
    expect(bar).toBeTruthy()
    expect(parseFloat(bar.style.left)).toBeCloseTo(50, 2)
    expect(parseFloat(bar.style.top)).toBeCloseTo(10, 2)
  })

  it('UX-83: uses #FDFCFB from exportScene in DOM capture, html2canvas fallback, and SVG fallback', async () => {
    const note = { id: 'n1', type: 'note', x: 0, y: 0, w: 200, h: 100, zIndex: 1, props: { variant: 'card', color: 'white' } }
    state.shapes = { n1: note }
    state.exportSet = { shapeIds: ['n1'], bounds: { x: 0, y: 0, w: 200, h: 100 } }
    mountShape('n1', '<div class="nce-note"><div class="nce-note__body">Hi</div></div>')

    await captureShapesAsPngDataUrl(['n1'], { scale: 1 })
    expect(state.html2canvasCalls[0].options.backgroundColor).toBe('#FDFCFB')

    state.canvasOrder = []
    state.canvasOps.clear()
    await captureSelectionAsPng(['n1'], { scale: 1 })
    const outOps = state.canvasOps.get(state.canvasOrder[1]) || []
    expect(outOps.some((o) => o.op === 'fillRect' && String(o.fillStyle).toUpperCase() === '#FDFCFB')).toBe(true)

    state.canvasOrder = []
    state.canvasOps.clear()
    state.exportSet = { shapeIds: [], bounds: null }
    state.svgString = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"></svg>'
    await captureSelectionAsPng(['n1'], { scale: 1 })
    const svgCanvasOps = state.canvasOps.get(state.canvasOrder[0]) || []
    expect(svgCanvasOps.some((o) => o.op === 'fillRect' && String(o.fillStyle).toUpperCase() === '#FDFCFB')).toBe(true)
  })

  it('UX-83: calls renderForCapture, inlines SVG data URLs to PNG, and releases holds in both success and failure cases', async () => {
    const mermaid = { id: 'm1', type: 'computed', x: 0, y: 0, w: 240, h: 160, zIndex: 1, props: { renderer: 'mermaid' } }
    const arrow = { id: 'a1', type: 'arrow', x: 0, y: 0, w: 10, h: 10, zIndex: 2, props: {} }
    state.shapes = { m1: mermaid, a1: arrow }
    state.exportSet = { shapeIds: ['m1', 'a1'], bounds: { x: 0, y: 0, w: 240, h: 160 } }

    const svgSrc = 'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22100%25%22%20viewBox%3D%220%200%20240%20160%22%3E%3C%2Fsvg%3E'
    state.onRenderForCapture = (ids) => {
      if (ids.includes('m1') && !document.querySelector('.nce-shape[data-id="m1"]')) {
        mountShape('m1', `<img src="${svgSrc}" style="width:240px;height:160px;" />`)
      }
    }

    await captureSelectionAsPng(['m1', 'a1'], { scale: 2 })
    expect(state.renderForCaptureCalls).toEqual([['m1']])
    expect(state.releaseCalls).toBe(1)

    const img = state.html2canvasCalls[0].container.querySelector('[data-id="m1"] img')
    expect(img).toBeTruthy()
    expect(img.getAttribute('src')).toMatch(/^data:image\/png;base64,/)

    state.html2canvasThrows = true
    state.svgString = null
    await captureSelectionAsPng(['m1', 'a1'], { scale: 2 })
    expect(state.renderForCaptureCalls).toHaveLength(2)
    expect(state.releaseCalls).toBe(2)
  })
})
