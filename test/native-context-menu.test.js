// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { history } from '../src/canvas-engine/core/history.js'
import {
  AUTHOR_EM,
  createMap,
  createNode,
  mm,
  setDirection,
  setLayoutMode,
  updateNode,
} from '../src/canvas-engine/mindmap/graph.js'
import { MATTE_PADDING, defaultImageFrameDimensions } from '../src/canvas-engine/utils/imageFill.js'
import { TRAY_FINISH, TRAY_SOURCE } from '../server/agent-v2/layout/trayLayout.js'
import { NativeContextMenu, canvasClipboard } from '../src/canvas-engine/rendering/NativeContextMenu.jsx'
import {
  acceptMindmapSuggestions,
  addNoteAtCanvasPoint,
  addTextAtCanvasPoint,
  alignSelectedShapes,
  applyContextMenuColorize,
  buildMatteTogglePatch,
  computeResetImageFramingPatch,
  computeSourcesCentroid,
  deleteSelectedShapes,
  deriveShapeContextState,
  distributeSelectedShapes,
  duplicateSelectedShapes,
  enterImageFraming,
  findKeepTrayId,
  flowMindmaps,
  growMindmaps,
  isImageFramingAlreadyDefault,
  matchSelectionSizeToLargest,
  matchSizeEligible,
  pasteCanvasClipboard,
  readContextMenuColorState,
  resetImageFraming,
  rotateImages90,
  toggleImageHairline,
  toggleImageMatte,
  toggleLockSelectedShapes,
} from '../src/canvas-engine/rendering/contextMenuActions.js'

const getState = () => useCanvasStore.getState()

function addNote(id, overrides = {}) {
  return getState().addShape({
    id,
    type: 'note',
    x: 100,
    y: 100,
    w: 200,
    h: 120,
    props: { content: 'Hello', color: '#F5CA49', ...(overrides.props || {}) },
    ...overrides,
  })
}

function addImage(id, overrides = {}) {
  return getState().addShape({
    id,
    type: 'image',
    x: 200,
    y: 200,
    w: 400,
    h: 300,
    props: {
      assetId: 'asset-1',
      naturalW: 800,
      naturalH: 600,
      imageFillScale: 1,
      imagePanX: 0,
      imagePanY: 0,
      ...(overrides.props || {}),
    },
    ...overrides,
  })
}

function mountMenu(props) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => {
    root.render(createElement(NativeContextMenu, props))
  })
  return {
    host,
    unmount: () => {
      act(() => root.unmount())
      host.remove()
    },
  }
}

describe('NativeContextMenu exports', () => {
  it('exports NativeContextMenu component and mutable canvasClipboard', () => {
    expect(typeof NativeContextMenu).toBe('function')
    expect(Array.isArray(canvasClipboard.shapes)).toBe(true)
  })
})

describe('contextMenuActions selection derivation', () => {
  beforeEach(() => {
    getState().reset()
    history.clear()
    canvasClipboard.shapes = []
  })

  it('derives empty selection safely', () => {
    const state = deriveShapeContextState(getState().shapes, [])
    expect(state.selectedShapes).toEqual([])
    expect(state.colorState.canColorize).toBe(false)
    expect(state.openInNotesId).toBeNull()
    expect(state.keepTrayId).toBeNull()
    expect(state.onlyImages).toBe(false)
    expect(state.canArrange).toBe(false)
    expect(state.canDistribute).toBe(false)
    expect(state.canMatchSize).toBe(false)
    expect(state.canGroup).toBe(false)
    expect(state.canUngroup).toBe(false)
    expect(state.isFirstLocked).toBe(false)
  })

  it('derives written note color, open-in-notes, and text export flags', () => {
    addNote('n1', { locked: true })
    const state = deriveShapeContextState(getState().shapes, ['n1'])
    expect(state.openInNotesId).toBe('n1')
    expect(state.hasTextContent).toBe(true)
    expect(state.isFirstLocked).toBe(true)
    expect(state.colorState).toMatchObject({
      canColorize: true,
      hasMindnode: false,
      allowNoneSwatch: false,
      isNoneActive: false,
      currentColor: '#F5CA49',
    })
  })

  it('treats only labeled primitives as having text content', () => {
    getState().addShape({ id: 'prim-labeled', type: 'primitive', x: 0, y: 0, w: 120, h: 60, props: { geo: 'rectangle', label: 'API Gateway' } })
    getState().addShape({ id: 'prim-empty', type: 'primitive', x: 0, y: 80, w: 120, h: 60, props: { geo: 'rectangle', label: '' } })
    getState().addShape({ id: 'prim-ws', type: 'primitive', x: 0, y: 160, w: 120, h: 60, props: { geo: 'ellipse', label: '   ' } })

    expect(deriveShapeContextState(getState().shapes, ['prim-labeled']).hasTextContent).toBe(true)
    expect(deriveShapeContextState(getState().shapes, ['prim-empty']).hasTextContent).toBe(false)
    expect(deriveShapeContextState(getState().shapes, ['prim-ws']).hasTextContent).toBe(false)
  })

  it('distinguishes transparent frames, fill primitives, and non-fill primitives', () => {
    const fTrans = { id: 'f1', type: 'frame', props: { background: 'transparent', label: 'Stage' } }
    const fSolid = { id: 'f2', type: 'frame', props: { background: '#E9CEE5', label: '' } }
    const primRect = { id: 'p1', type: 'primitive', props: { geo: 'rectangle', fill: 'none' } }
    const primLine = { id: 'p2', type: 'primitive', props: { geo: 'line', fill: '#111111' } }
    const primIcon = { id: 'p3', type: 'primitive', props: { geo: 'icon', fill: '#111111' } }

    expect(readContextMenuColorState([fTrans])).toMatchObject({
      canColorize: true,
      allowNoneSwatch: true,
      isNoneActive: true,
      noneTitle: 'Transparent',
      currentColor: '',
    })
    expect(readContextMenuColorState([fSolid])).toMatchObject({
      canColorize: true,
      allowNoneSwatch: true,
      isNoneActive: false,
      currentColor: '#E9CEE5',
    })
    expect(readContextMenuColorState([primRect])).toMatchObject({
      canColorize: true,
      allowNoneSwatch: true,
      isNoneActive: true,
      noneTitle: 'Transparent',
    })
    expect(readContextMenuColorState([primLine]).allowNoneSwatch).toBe(false)
    expect(readContextMenuColorState([primIcon]).allowNoneSwatch).toBe(false)
  })

  it('derives mindmap growDirection (tree, flow, radial, multi-map) and ghost suggestionIds', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    const child = createNode({ mapId, parentId: rootId, label: 'Idea', author: AUTHOR_EM, ghost: true })
    const grand = createNode({ mapId, parentId: child, label: 'Sub', author: AUTHOR_EM, ghost: true })

    let state = deriveShapeContextState(getState().shapes, [rootId])
    expect(state.hasMindnode).toBe(true)
    expect(state.growDirection).toBe('right')
    expect(state.suggestionIds).toEqual([child, grand])
    expect(state.colorState.allowNoneSwatch).toBe(true)
    expect(state.colorState.noneTitle).toBe('Default (no fill)')

    setDirection(mapId, 'down')
    state = deriveShapeContextState(getState().shapes, [child])
    expect(state.growDirection).toBe('down')

    setLayoutMode(mapId, 'flow')
    state = deriveShapeContextState(getState().shapes, [rootId])
    expect(state.growDirection).toBe('flow')

    setLayoutMode(mapId, 'radial')
    state = deriveShapeContextState(getState().shapes, [rootId])
    expect(state.growDirection).toBeNull()

    const { rootId: root2 } = createMap({ label: 'Other', x: 500, y: 0 })
    setLayoutMode(mapId, 'tree')
    state = deriveShapeContextState(getState().shapes, [rootId, root2])
    expect(state.growDirection).toBeNull()
  })

  it('derives provisional tray id for direct frame or child items and rejects mixed trays', () => {
    getState().addShape({
      id: 'tray-1',
      type: 'frame',
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      meta: { source: TRAY_SOURCE, role: 'frame', tray: { finish: TRAY_FINISH.provisional } },
    })
    getState().addShape({
      id: 'tray-child',
      type: 'note',
      parentId: 'tray-1',
      x: 20,
      y: 20,
      w: 120,
      h: 80,
      props: { content: 'Item' },
    })
    getState().addShape({
      id: 'committed-tray',
      type: 'frame',
      x: 500,
      y: 0,
      w: 400,
      h: 300,
      meta: { source: TRAY_SOURCE, role: 'frame', tray: { finish: TRAY_FINISH.committed } },
    })
    addNote('outside')

    const shapes = getState().shapes
    expect(findKeepTrayId(shapes, [shapes['tray-1']])).toBe('tray-1')
    expect(findKeepTrayId(shapes, [shapes['tray-child']])).toBe('tray-1')
    expect(findKeepTrayId(shapes, [shapes['tray-1'], shapes['tray-child']])).toBe('tray-1')
    expect(findKeepTrayId(shapes, [shapes['tray-child'], shapes.outside])).toBeNull()
    expect(findKeepTrayId(shapes, [shapes['committed-tray']])).toBeNull()
  })

  it('derives image flags and excludes images and mindnodes from matchSizeEligible', () => {
    addImage('img1', { props: { hairlineBorder: true, matteFrame: true } })
    addImage('img2', { props: { hairlineBorder: true, matteFrame: false } })
    addNote('n1')
    const { rootId } = createMap({ label: 'M' })

    expect(matchSizeEligible(getState().shapes.img1)).toBe(false)
    expect(matchSizeEligible(getState().shapes[rootId])).toBe(false)
    expect(matchSizeEligible(getState().shapes.n1)).toBe(true)

    const single = deriveShapeContextState(getState().shapes, ['img1'])
    expect(single.onlyImages).toBe(true)
    expect(single.singleImage).toBe(true)
    expect(single.allHairline).toBe(true)
    expect(single.allMatte).toBe(true)

    const twoImages = deriveShapeContextState(getState().shapes, ['img1', 'img2'])
    expect(twoImages.onlyImages).toBe(true)
    expect(twoImages.singleImage).toBe(false)
    expect(twoImages.allHairline).toBe(true)
    expect(twoImages.allMatte).toBe(false)
    expect(twoImages.canArrange).toBe(true)
    expect(twoImages.canMatchSize).toBe(false)

    const mixed = deriveShapeContextState(getState().shapes, ['img1', 'n1'])
    expect(mixed.onlyImages).toBe(false)
    expect(mixed.canGroup).toBe(true)
  })
})

describe('contextMenuActions undoable commands', () => {
  beforeEach(() => {
    getState().reset()
    history.clear()
    canvasClipboard.shapes = []
  })

  it('colorizes notes, frames, primitives, and mindnodes and undoes cleanly', () => {
    addNote('n1', { props: { content: 'A', color: '#F5CA49' } })
    getState().addShape({ id: 'f1', type: 'frame', x: 0, y: 0, w: 300, h: 200, props: { background: '#FFFFFF', colorTint: '#FFFFFF22' } })
    getState().addShape({ id: 'p1', type: 'primitive', x: 0, y: 0, w: 80, h: 80, props: { geo: 'rectangle', fill: '#FFFFFF' } })
    const { rootId } = createMap({ label: 'Node' })

    applyContextMenuColorize(['n1', 'f1', 'p1', rootId], getState(), '#7BB3D6')
    expect(getState().shapes.n1.props.color).toBe('#7BB3D6')
    expect(getState().shapes.f1.props.background).toBe('#7BB3D6')
    expect(getState().shapes.f1.props.colorTint).toBe('#7BB3D622')
    expect(getState().shapes.p1.props.fill).toBe('#7BB3D6')
    expect(getState().shapes[rootId].props.fill).toBe('#7BB3D6')

    applyContextMenuColorize(['n1', 'f1', 'p1', rootId], getState(), '')
    expect(getState().shapes.n1.props.color).toBe('#7BB3D6') // notes keep color when resetting to transparent
    expect(getState().shapes.f1.props.background).toBe('transparent')
    expect(getState().shapes.f1.props.colorTint).toBe('transparent')
    expect(getState().shapes.p1.props.fill).toBe('none')
    expect(getState().shapes[rootId].props.fill).toBeUndefined()

    history.undo()
    expect(getState().shapes.f1.props.background).toBe('#7BB3D6')
    history.undo()
    expect(getState().shapes.n1.props.color).toBe('#F5CA49')
    expect(getState().shapes.f1.props.background).toBe('#FFFFFF')
    expect(getState().shapes.p1.props.fill).toBe('#FFFFFF')
  })

  it('rotates images 90 degrees with wrap-around and undo', () => {
    addImage('img1', { rotation: 270 })
    expect(rotateImages90([getState().shapes.img1], getState())).toBe(true)
    expect(getState().shapes.img1.rotation).toBe(0)

    expect(rotateImages90([getState().shapes.img1], getState())).toBe(true)
    expect(getState().shapes.img1.rotation).toBe(90)

    history.undo()
    expect(getState().shapes.img1.rotation).toBe(0)
  })

  it('toggles explicit hairline border with undo', () => {
    addImage('img1', { props: { hairlineBorder: false } })
    expect(toggleImageHairline([getState().shapes.img1], false, getState())).toBe(true)
    expect(getState().shapes.img1.props.hairlineBorder).toBe(true)

    expect(toggleImageHairline([getState().shapes.img1], true, getState())).toBe(true)
    expect(getState().shapes.img1.props.hairlineBorder).toBe(false)

    history.undo()
    expect(getState().shapes.img1.props.hairlineBorder).toBe(true)
  })

  it('toggles white matte frame dimensions cleanly and undoes', () => {
    addImage('img1', { w: 400, h: 300, props: { matteFrame: false } })
    const dw = MATTE_PADDING.sides * 2
    const dh = MATTE_PADDING.top + MATTE_PADDING.bottom

    expect(buildMatteTogglePatch(getState().shapes.img1, false)).toBeNull()
    expect(toggleImageMatte([getState().shapes.img1], false, getState())).toBe(true)
    expect(getState().shapes.img1.w).toBe(400 + dw)
    expect(getState().shapes.img1.h).toBe(300 + dh)
    expect(getState().shapes.img1.props.matteFrame).toBe(true)

    expect(toggleImageMatte([getState().shapes.img1], true, getState())).toBe(true)
    expect(getState().shapes.img1.w).toBe(400)
    expect(getState().shapes.img1.h).toBe(300)
    expect(getState().shapes.img1.props.matteFrame).toBe(false)

    history.undo()
    expect(getState().shapes.img1.w).toBe(400 + dw)
    expect(getState().shapes.img1.props.matteFrame).toBe(true)
  })

  it('resets image crop only when non-default and undoes back to cropped state', () => {
    const def = defaultImageFrameDimensions(800, 600, false)
    addImage('img-default', {
      w: def.w,
      h: def.h,
      props: { naturalW: 800, naturalH: 600, imageFillScale: 1, imagePanX: 0, imagePanY: 0 },
    })
    expect(isImageFramingAlreadyDefault(getState().shapes['img-default'])).toBe(true)
    expect(resetImageFraming(true, [getState().shapes['img-default']], getState())).toBe(true)
    expect(history.canUndo()).toBe(false)

    addImage('img-cropped', {
      x: 50,
      y: 60,
      w: 200,
      h: 200,
      props: {
        naturalW: 800,
        naturalH: 600,
        imageFillScale: 2,
        imagePanX: 40,
        imagePanY: -20,
        imageWorldCX: 150,
        imageWorldCY: 160,
        imageWorldW: 400,
        imageWorldH: 300,
      },
    })
    const cropped = getState().shapes['img-cropped']
    expect(isImageFramingAlreadyDefault(cropped)).toBe(false)
    const patch = computeResetImageFramingPatch(cropped)
    expect(patch.w).toBe(def.w)
    expect(patch.h).toBe(def.h)
    expect(patch.props.imageFillScale).toBe(1)
    expect(patch.props.imagePanX).toBe(0)
    expect(patch.props.imageWorldCX).toBeUndefined()

    expect(resetImageFraming(true, [cropped], getState())).toBe(true)
    expect(history.canUndo()).toBe(true)
    expect(getState().shapes['img-cropped'].w).toBe(def.w)
    expect(getState().shapes['img-cropped'].props.imageFillScale).toBe(1)

    history.undo()
    expect(getState().shapes['img-cropped'].w).toBe(200)
    expect(getState().shapes['img-cropped'].props.imageFillScale).toBe(2)
    expect(getState().shapes['img-cropped'].props.imagePanX).toBe(40)
  })

  it('enters image framing mode with world anchor props', () => {
    addImage('img1')
    expect(enterImageFraming(true, [getState().shapes.img1], getState())).toBe(true)
    expect(getState().imageFramingShapeId).toBe('img1')
    expect(getState().shapes.img1.props.imageWorldW).toBeGreaterThan(0)
  })

  it('matches eligible shape sizes to the largest eligible shape and skips images', () => {
    addNote('small', { w: 100, h: 60 })
    addNote('large', { w: 320, h: 180 })
    addImage('huge-img', { w: 1000, h: 1000 })

    expect(matchSelectionSizeToLargest(['small', 'large', 'huge-img'], getState())).toBe(true)
    expect(getState().shapes.small.w).toBe(320)
    expect(getState().shapes.small.h).toBe(180)
    expect(getState().shapes['huge-img'].w).toBe(1000)

    history.undo()
    expect(getState().shapes.small.w).toBe(100)
    expect(getState().shapes.small.h).toBe(60)
  })

  it('aligns and distributes shapes with undo', () => {
    addNote('a', { x: 10, y: 10, w: 100, h: 50 })
    addNote('b', { x: 120, y: 40, w: 100, h: 50 })
    addNote('c', { x: 400, y: 90, w: 100, h: 50 })

    expect(alignSelectedShapes(['a', 'b', 'c'], getState(), 'left')).toBe(true)
    expect(getState().shapes.b.x).toBe(10)
    expect(getState().shapes.c.x).toBe(10)
    history.undo()
    expect(getState().shapes.b.x).toBe(120)
    expect(getState().shapes.c.x).toBe(400)

    expect(distributeSelectedShapes(['a', 'b', 'c'], getState(), 'horizontal')).toBe(true)
    expect(getState().shapes.b.x).toBe(205)
    history.undo()
    expect(getState().shapes.b.x).toBe(120)
  })

  it('toggles lock and clears active image framing when locked', () => {
    addImage('img1')
    getState().setImageFramingShapeId('img1')
    toggleLockSelectedShapes(['img1'], getState())
    expect(getState().shapes.img1.locked).toBe(true)
    expect(getState().imageFramingShapeId).toBeNull()
  })

  it('duplicates and deletes shapes with undo', () => {
    addNote('n1', { x: 50, y: 60 })
    duplicateSelectedShapes(['n1'], getState())
    const sel = [...getState().selectedIds]
    expect(sel).toHaveLength(1)
    expect(sel[0]).not.toBe('n1')
    expect(getState().shapes[sel[0]].x).toBe(74)

    expect(deleteSelectedShapes(sel, getState())).toBe(true)
    expect(getState().shapes[sel[0]]).toBeUndefined()
    history.undo()
    expect(getState().shapes[sel[0]]).toBeDefined()
  })

  it('runs mindmap grow, flow, and accept suggestions inside history', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    const child = createNode({ mapId, parentId: rootId, label: 'Ghost', author: AUTHOR_EM, ghost: true })

    expect(growMindmaps([mapId], 'down')).toBe(true)
    expect(mm(getState().shapes[rootId]).direction).toBe('down')

    expect(flowMindmaps([mapId])).toBe(true)
    expect(mm(getState().shapes[rootId]).layoutMode).toBe('flow')

    expect(acceptMindmapSuggestions([child])).toBe(true)
    expect(mm(getState().shapes[child]).ghost).toBe(false)
  })

  it('pastes clipboard anchored at click point or viewport center and adds notes/text', () => {
    addNote('src', { x: 0, y: 0, w: 100, h: 100 })
    const sources = [structuredClone(getState().shapes.src)]
    expect(computeSourcesCentroid(sources)).toEqual({ cx: 50, cy: 50 })

    expect(pasteCanvasClipboard(sources, { pageX: 300, pageY: 400, store: getState() })).toBe(true)
    const pastedId = [...getState().selectedIds][0]
    expect(getState().shapes[pastedId].x).toBe(250)
    expect(getState().shapes[pastedId].y).toBe(350)

    const vpStore = {
      ...getState(),
      getViewportCenter: () => ({ x: 600, y: 700 }),
    }
    expect(pasteCanvasClipboard(sources, { pageX: null, pageY: null, store: vpStore })).toBe(true)
    const vpPastedId = [...getState().selectedIds][0]
    expect(getState().shapes[vpPastedId].x).toBe(550)
    expect(getState().shapes[vpPastedId].y).toBe(650)

    addNoteAtCanvasPoint(getState(), 400, 500)
    const noteId = [...getState().selectedIds][0]
    expect(getState().shapes[noteId].type).toBe('note')
    expect(getState().editingId).toBe(noteId)

    addTextAtCanvasPoint(getState(), 120, 140)
    const textId = [...getState().selectedIds][0]
    expect(getState().shapes[textId]).toMatchObject({ type: 'text', x: 120, y: 140 })
    expect(getState().editingId).toBe(textId)
  })
})

describe('NativeContextMenu DOM rendering', () => {
  let savedReactActEnv
  let cleanup = []

  beforeEach(() => {
    savedReactActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    getState().reset()
    history.clear()
    canvasClipboard.shapes = []
  })

  afterEach(() => {
    for (const fn of cleanup) fn()
    cleanup = []
    globalThis.IS_REACT_ACT_ENVIRONMENT = savedReactActEnv
  })

  it('renders shape menu sections with expected testids, labels, and click behavior', () => {
    addNote('n1', { x: 0, y: 0, w: 120, h: 80 })
    addNote('n2', { x: 200, y: 0, w: 120, h: 80 })
    addNote('n3', { x: 400, y: 0, w: 120, h: 80 })
    getState().setSelection(['n1', 'n2', 'n3'])

    const onClose = vi.fn()
    const mounted = mountMenu({ x: 100, y: 100, mode: 'shape', onClose })
    cleanup.push(mounted.unmount)

    expect(mounted.host.querySelector('[data-testid="nce-ctx-group"]')).not.toBeNull()
    expect(mounted.host.querySelector('[data-testid="nce-ctx-match-size"]')).not.toBeNull()
    expect(mounted.host.querySelector('[data-testid="nce-ctx-align-left"]')).not.toBeNull()
    expect(mounted.host.querySelector('[data-testid="nce-ctx-distribute-h"]')).not.toBeNull()
    expect(mounted.host.querySelector('[data-testid="nce-ctx-distribute-v"]')).not.toBeNull()
    expect(mounted.host.querySelector('[data-testid="nce-ctx-open-in-notes"]')).toBeNull()

    const swatches = mounted.host.querySelectorAll('.nce-context-menu__color-swatch')
    expect(swatches.length).toBeGreaterThan(0)
    act(() => swatches[0].click())
    expect(onClose).not.toHaveBeenCalled()

    const groupBtn = mounted.host.querySelector('[data-testid="nce-ctx-group"]')
    act(() => groupBtn.click())
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(Object.values(getState().shapes).some(s => s.type === 'group')).toBe(true)
  })

  it('renders mindmap grow direction controls and image controls in shape mode', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    createNode({ mapId, parentId: rootId, label: 'Ghost', author: AUTHOR_EM, ghost: true })
    getState().setSelection([rootId])

    const onClose = vi.fn()
    const mapMenu = mountMenu({ x: 50, y: 50, mode: 'shape', onClose })

    expect(mapMenu.host.querySelector('[data-testid="nce-ctx-grow-right"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(mapMenu.host.textContent).toContain('Accept suggestion')
    act(() => mapMenu.host.querySelector('[data-testid="nce-ctx-grow-flow"]').click())
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(mm(getState().shapes[rootId]).layoutMode).toBe('flow')
    mapMenu.unmount()

    addImage('img1')
    getState().setSelection(['img1'])
    const onShowExportPopover = vi.fn()
    const imgMenu = mountMenu({ x: 50, y: 50, mode: 'shape', onClose: vi.fn(), onShowExportPopover })
    cleanup.push(imgMenu.unmount)
    expect(imgMenu.host.textContent).toContain('Rotate right 90°')
    expect(imgMenu.host.textContent).toContain('Crop image')
    expect(imgMenu.host.textContent).toContain('Reset crop')
    expect(imgMenu.host.textContent).toContain('Hairline border')
    expect(imgMenu.host.textContent).toContain('Add white frame')

    const exportBtn = [...imgMenu.host.querySelectorAll('.nce-context-menu__item')].find(el => el.textContent.includes('Export…'))
    act(() => exportBtn.click())
    expect(onShowExportPopover).toHaveBeenCalledWith({ x: 50, y: 50, selectedIds: ['img1'] })
  })

  it('renders open-in-notes, tray keep, cropping exit, and lock/unlock toggles', () => {
    addNote('n-open', { locked: true })
    getState().setSelection(['n-open'])
    const onOpenEvent = vi.fn()
    window.addEventListener('a6:open-in-notes', onOpenEvent)
    const noteMenu = mountMenu({ x: 10, y: 20, mode: 'shape', onClose: vi.fn() })
    expect(noteMenu.host.querySelector('[data-testid="nce-ctx-open-in-notes"]')).not.toBeNull()
    expect(noteMenu.host.textContent).toContain('Copy as text')
    expect(noteMenu.host.textContent).toContain('Unlock')
    act(() => noteMenu.host.querySelector('[data-testid="nce-ctx-open-in-notes"]').click())
    expect(onOpenEvent).toHaveBeenCalledTimes(1)
    expect(onOpenEvent.mock.calls[0][0].detail).toEqual({ id: 'n-open' })
    window.removeEventListener('a6:open-in-notes', onOpenEvent)
    noteMenu.unmount()

    getState().addShape({
      id: 'tray-1',
      type: 'frame',
      x: 0,
      y: 0,
      w: 300,
      h: 200,
      meta: { source: TRAY_SOURCE, role: 'frame', tray: { finish: TRAY_FINISH.provisional } },
    })
    getState().setSelection(['tray-1'])
    const trayMenu = mountMenu({ x: 10, y: 20, mode: 'shape', onClose: vi.fn() })
    expect(trayMenu.host.querySelector('[data-testid="nce-ctx-keep-tray"]')).not.toBeNull()
    trayMenu.unmount()

    addImage('img-framing')
    getState().setImageFramingShapeId('img-framing')
    getState().setSelection(['img-framing'])
    const framingClose = vi.fn()
    const framingMenu = mountMenu({ x: 10, y: 20, mode: 'shape', onClose: framingClose })
    cleanup.push(framingMenu.unmount)
    expect(framingMenu.host.textContent).toContain('Done cropping')
    const doneBtn = [...framingMenu.host.querySelectorAll('.nce-context-menu__item')].find(el => el.textContent.includes('Done cropping'))
    act(() => doneBtn.click())
    expect(framingClose).toHaveBeenCalledTimes(1)
    expect(getState().imageFramingShapeId).toBeNull()
  })

  it('renders canvas mode with Paste only when canvasClipboard has shapes', () => {
    const emptyMenu = mountMenu({ x: 40, y: 60, pageX: 400, pageY: 300, mode: 'canvas', onClose: vi.fn() })
    expect(emptyMenu.host.textContent).not.toContain('Paste')
    expect(emptyMenu.host.textContent).toContain('Add note here')
    expect(emptyMenu.host.textContent).toContain('Add text here')
    emptyMenu.unmount()

    addNote('clip-1', { x: 10, y: 20, w: 100, h: 100 })
    canvasClipboard.shapes = [structuredClone(getState().shapes['clip-1'])]
    const pasteOnClose = vi.fn()
    const clipMenu = mountMenu({ x: 40, y: 60, pageX: 400, pageY: 300, mode: 'canvas', onClose: pasteOnClose })
    cleanup.push(clipMenu.unmount)
    expect(clipMenu.host.textContent).toContain('Paste')
    const pasteBtn = [...clipMenu.host.querySelectorAll('.nce-context-menu__item')].find(el => el.textContent.includes('Paste'))
    act(() => pasteBtn.click())
    expect(pasteOnClose).toHaveBeenCalledTimes(1)
    expect(Object.keys(getState().shapes)).toHaveLength(2)
  })
})
