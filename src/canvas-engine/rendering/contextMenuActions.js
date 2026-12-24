/**
 * A6 Canvas Engine — Context Menu Selection State & Actions
 *
 * Pure selection-state derivation and undoable command helpers used by
 * NativeContextMenu. Kept separate from JSX rendering so both stay testable
 * and below complexity limits.
 */
import { useCanvasStore } from '../core/store'
import { history, deleteShapesCommand } from '../core/history'
import { pasteShapeCopies } from '../utils/pasteShapeCopies'
import { getSubtreeIds, acceptNode, mm, isMindmapSuggestion, getDirection, getLayoutMode } from '../mindmap/graph'
import { applyDirection, applyFlow } from '../mindmap/layout'
import { withHistory } from '../mindmap/history'
import { deleteWithTreeArrows } from '../mindmap/treeEdges'
import { copySelectionAsPng } from '../export/pngExporter'
import { copySelectionAsSvg } from '../export/svgSerializer'
import { copySelectionAsText } from '../export/textExporter'
import { resolveNoteColor } from '../shapes/NoteShape'
import {
  framingPropsForEnter,
  hasImageWorldAnchor,
  defaultImageFrameDimensions,
  computeImageBitmapCenterPage,
  shapePositionForClipCenterOnPage,
  MATTE_PADDING,
} from '../utils/imageFill'
import { CARD_PAPER, noteSizeDefault, PLAIN_BOX_SIZE_DEFAULTS } from '../utils/noteSizeDefaults'
import { writtenKind } from '../utils/writtenShapes'
import { createCanvasAdapter } from '../adapters/canvasActionsAdapter'
import { alignedBoard, distributedBoard } from '../core/boardEngine.js'
import { lockFlipped, shapesBroughtForward, shapesBroughtToFront, shapesSentBackward, shapesSentToBack } from '../core/boardRules.js'
import { isProvisionalTray, planKeepTray } from '../../../server/agent-v2/layout/trayKeep.js'
import { executeEmCanvasAction } from '../../services/museCanvasActionExecutor.js'
import { canGroupSelection, canUngroupSelection } from '../utils/groupResize'

/**
 * Shape types whose box is NOT free to be set to an arbitrary size, so
 * "Match size" must skip them:
 * - mindnode auto-sizes to its label (writing w/h fights the layout)
 * - image renders with objectFit:'fill', so a forced box stretches the picture
 *
 * Add a type here if its width and height are derived rather than authored.
 * Making images into uniform tiles is a separate job for the crop/fill path.
 */
const MATCH_SIZE_EXCLUDED_TYPES = new Set(['mindnode', 'image'])
const COLORIZABLE_TYPES = new Set(['note', 'primitive', 'mindnode', 'frame'])

export function matchSizeEligible(shape) {
  return !MATCH_SIZE_EXCLUDED_TYPES.has(shape.type)
}

function isTransparentValue(value) {
  if (value == null) return false
  const v = String(value).trim().toLowerCase()
  return v === '' || v === 'none' || v === 'transparent'
}

function isFillPrimitive(shape) {
  return shape?.type === 'primitive' && shape.props?.geo !== 'line' && shape.props?.geo !== 'icon'
}

function colorPropForShape(type) {
  if (type === 'note') return 'color'
  if (type === 'frame') return 'background'
  return 'fill'
}

function resolveContextColor(rawColor) {
  if (isTransparentValue(rawColor)) return ''
  if (rawColor?.startsWith?.('#') || rawColor?.startsWith?.('rgb')) return rawColor
  return resolveNoteColor(rawColor)
}

function isShapeNoneColor(shape, rawColor) {
  if (!shape) return false
  if (shape.type === 'frame') return isTransparentValue(shape.props?.background)
  return !rawColor || isTransparentValue(rawColor)
}

export function readContextMenuColorState(selectedShapes) {
  const first = selectedShapes.find(s => COLORIZABLE_TYPES.has(s.type))
  const hasMindnode = selectedShapes.some(s => s.type === 'mindnode')
  const hasFrameOrPrim = selectedShapes.some(s => s.type === 'frame' || isFillPrimitive(s))
  const rawColor = first ? first.props?.[colorPropForShape(first.type)] : undefined
  return {
    canColorize: Boolean(first),
    hasMindnode,
    allowNoneSwatch: hasMindnode || hasFrameOrPrim,
    isNoneActive: isShapeNoneColor(first, rawColor),
    noneTitle: hasMindnode && !hasFrameOrPrim ? 'Default (no fill)' : 'Transparent',
    currentColor: resolveContextColor(rawColor),
  }
}

function buildColorPatch(type, value) {
  if (type === 'frame') {
    if (value === '') return { background: 'transparent', colorTint: 'transparent' }
    return { background: value, colorTint: value === 'transparent' ? 'transparent' : `${value}22` }
  }
  if (type === 'primitive') return { fill: value === '' ? 'none' : value }
  return { [colorPropForShape(type)]: value === '' ? undefined : value }
}

function applyColorPatch(target, value) {
  const st = useCanvasStore.getState()
  if (!st.shapes[target.id]) return
  st.updateShape(target.id, { props: buildColorPatch(target.type, value) })
}

function revertColorPatch(target) {
  const st = useCanvasStore.getState()
  if (!st.shapes[target.id]) return
  const patch = { [colorPropForShape(target.type)]: target.prev }
  if (target.type === 'frame') patch.colorTint = target.prevTint
  st.updateShape(target.id, { props: patch })
}

/** Apply an undoable fill/color change; empty hex resets mindnodes, frames, and fill primitives. */
export function applyContextMenuColorize(selectedIds, _store, hex) {
  const st = useCanvasStore.getState()
  let shapes = selectedIds
    .map(id => st.shapes[id])
    .filter(s => s && COLORIZABLE_TYPES.has(s.type))
  if (hex === '') {
    shapes = shapes.filter(s => s.type === 'mindnode' || s.type === 'frame' || isFillPrimitive(s))
  }
  const targets = shapes.map(s => ({
    id: s.id,
    type: s.type,
    prev: s.props[colorPropForShape(s.type)],
    prevTint: s.type === 'frame' ? s.props.colorTint : undefined,
  }))
  if (!targets.length) return
  history.execute({
    label: 'Color shapes',
    apply: () => { for (const t of targets) applyColorPatch(t, hex) },
    revert: () => { for (const t of targets) revertColorPatch(t) },
  })
}

/** Return the single provisional tray ID if the selection is a tray or items inside one. */
export function findKeepTrayId(shapes, selectedShapes) {
  const trayIds = [...new Set(selectedShapes.map(s => (
    isProvisionalTray(s)
      ? s.id
      : (s.parentId && isProvisionalTray(shapes[s.parentId]) ? s.parentId : null)
  )))]
  return trayIds.length === 1 && trayIds[0] ? trayIds[0] : null
}

function resolveGrowDirection(shapes, mindMapIds) {
  if (mindMapIds.length !== 1) return null
  const mapLayoutMode = getLayoutMode(shapes, mindMapIds[0])
  if (mapLayoutMode === 'flow') return 'flow'
  if (mapLayoutMode === 'tree') return getDirection(shapes, mindMapIds[0])
  return null
}

function findSuggestionIds(shapes, selectedShapes, hasMindnode) {
  if (!hasMindnode) return []
  const subtreeIds = [...new Set(
    selectedShapes
      .filter(s => s.type === 'mindnode')
      .flatMap(s => getSubtreeIds(shapes, s.id)),
  )]
  return subtreeIds.filter(id => isMindmapSuggestion(mm(shapes[id])))
}

function deriveMindmapState(shapes, selectedShapes, hasMindnode) {
  const mindMapIds = [...new Set(
    selectedShapes.filter(s => s.type === 'mindnode').map(s => mm(s)?.mapId).filter(Boolean),
  )]
  return {
    mindMapIds,
    growDirection: resolveGrowDirection(shapes, mindMapIds),
    suggestionIds: findSuggestionIds(shapes, selectedShapes, hasMindnode),
  }
}

function shapeHasTextContent(s) {
  if (s.type === 'note' || s.type === 'text' || s.type === 'document') return true
  if (s.type === 'primitive') return Boolean(s.props?.label?.trim())
  return (s.type === 'frame' || s.type === 'arrow') && Boolean(s.props?.label)
}

function deriveImageSelectionState(selectedShapes, selectedIds) {
  const imageShapes = selectedShapes.filter(s => s.type === 'image')
  const onlyImages = imageShapes.length > 0 && imageShapes.length === selectedShapes.length
  return {
    imageShapes,
    onlyImages,
    singleImage: onlyImages && selectedIds.length === 1,
    allHairline: onlyImages && imageShapes.every(s => s.props?.hairlineBorder),
    allMatte: onlyImages && imageShapes.every(s => s.props?.matteFrame),
  }
}

/** Derive all UI visibility and selection capability flags for ShapeContextMenu. */
export function deriveShapeContextState(shapes, selectedIds) {
  const selectedShapes = selectedIds.map(id => shapes[id]).filter(Boolean)
  const colorState = readContextMenuColorState(selectedShapes)
  const { hasMindnode } = colorState
  const mindmap = deriveMindmapState(shapes, selectedShapes, hasMindnode)
  const imageState = deriveImageSelectionState(selectedShapes, selectedIds)
  const openInNotesId = selectedShapes.length === 1 && writtenKind(selectedShapes[0])
    ? selectedShapes[0].id
    : null
  return {
    selectedShapes,
    keepTrayId: findKeepTrayId(shapes, selectedShapes),
    colorState,
    hasMindnode,
    ...mindmap,
    hasTextContent: selectedShapes.some(shapeHasTextContent),
    ...imageState,
    openInNotesId,
    canArrange: selectedIds.length >= 2,
    canDistribute: selectedIds.length >= 3,
    canMatchSize: selectedShapes.filter(matchSizeEligible).length >= 2,
    canGroup: canGroupSelection(shapes, selectedIds),
    canUngroup: canUngroupSelection(shapes, selectedIds),
    isFirstLocked: Boolean(selectedShapes[0]?.locked),
  }
}

/** Compute the shape update patch for adding or removing a white matte frame on an image. */
export function buildMatteTogglePatch(shape, turningOn) {
  if (!shape || shape.type !== 'image') return null
  const dw = MATTE_PADDING.sides * 2
  const dh = MATTE_PADDING.top + MATTE_PADDING.bottom
  if (turningOn && !shape.props.matteFrame) {
    return { w: shape.w + dw, h: shape.h + dh, props: { ...shape.props, matteFrame: true } }
  }
  if (!turningOn && shape.props.matteFrame) {
    return {
      w: Math.max(1, shape.w - dw),
      h: Math.max(1, shape.h - dh),
      props: { ...shape.props, matteFrame: false },
    }
  }
  return null
}

function hasDefaultImageDimensions(shape) {
  const nw = Number(shape.props.naturalW) || 0
  const nh = Number(shape.props.naturalH) || 0
  if (nw <= 0 || nh <= 0) return false
  const dd = defaultImageFrameDimensions(nw, nh, !!shape.props.matteFrame)
  return Boolean(dd && Math.abs(shape.w - dd.w) <= 1 && Math.abs(shape.h - dd.h) <= 1)
}

function hasDefaultImageFramingProps(props) {
  return (props.imageFillScale ?? 1) === 1
    && (props.imagePanX ?? 0) === 0
    && (props.imagePanY ?? 0) === 0
    && !hasImageWorldAnchor(props)
}

/** True when an image's crop/pan/scale and box dimensions are already at their natural default. */
export function isImageFramingAlreadyDefault(shape) {
  return hasDefaultImageFramingProps(shape.props) && hasDefaultImageDimensions(shape)
}

/** Compute the shape patch that resets image crop/pan/scale while keeping the bitmap centered. */
export function computeResetImageFramingPatch(shape) {
  const { cx, cy } = computeImageBitmapCenterPage(shape)
  const nw = Number(shape.props?.naturalW) || 0
  const nh = Number(shape.props?.naturalH) || 0
  const matte = !!shape.props?.matteFrame
  const props = {
    ...shape.props,
    imageFillScale: 1,
    imagePanX: 0,
    imagePanY: 0,
    imageWorldCX: undefined,
    imageWorldCY: undefined,
    imageWorldW: undefined,
    imageWorldH: undefined,
  }
  const def = nw > 0 && nh > 0 ? defaultImageFrameDimensions(nw, nh, matte) : null
  if (!def) return { x: shape.x, y: shape.y, w: shape.w, h: shape.h, props }
  const pos = shapePositionForClipCenterOnPage(
    { w: def.w, h: def.h, rotation: shape.rotation, props: { matteFrame: matte } },
    cx,
    cy,
  )
  return { x: pos.x, y: pos.y, w: def.w, h: def.h, props }
}

/** Bounding-box centroid of a non-empty shape list. */
export function computeSourcesCentroid(sources) {
  const xs1 = sources.map(s => s.x)
  const ys1 = sources.map(s => s.y)
  const xs2 = sources.map(s => s.x + (s.w ?? 0))
  const ys2 = sources.map(s => s.y + (s.h ?? 0))
  return {
    cx: (Math.min(...xs1) + Math.max(...xs2)) / 2,
    cy: (Math.min(...ys1) + Math.max(...ys2)) / 2,
  }
}

export function rotateImages90(imageShapes, store) {
  if (!imageShapes.length) return false
  // Only bump rotation — .nce-shape already applies CSS rotate to the whole wrapper
  // (image + matte frame). Swapping w/h here double-rotates and clips content.
  const snaps = imageShapes.map(s => ({ id: s.id, rotation: s.rotation ?? 0 }))
  history.execute({
    label: 'Rotate image',
    apply: () => {
      for (const sn of snaps) {
        const cur = useCanvasStore.getState().shapes[sn.id]
        if (!cur) continue
        const r = (cur.rotation ?? 0) + 90
        store.updateShape(sn.id, { rotation: ((r % 360) + 360) % 360 })
      }
    },
    revert: () => {
      for (const sn of snaps) store.updateShape(sn.id, { rotation: sn.rotation })
    },
  })
  return true
}

export function toggleImageHairline(imageShapes, allHairline, store) {
  if (!imageShapes.length) return false
  const turningOn = !allHairline
  const prev = imageShapes.map(s => ({ id: s.id, props: { ...s.props } }))
  history.execute({
    label: turningOn ? 'Hairline border' : 'Remove hairline border',
    apply: () => {
      for (const s of imageShapes) {
        const cur = useCanvasStore.getState().shapes[s.id]
        if (!cur) continue
        // Must set explicit false — store merges { ...oldProps, ...patch }; omitting a key
        // does not remove it, so delete/hairlineBorder-off never cleared before.
        store.updateShape(s.id, { props: { ...cur.props, hairlineBorder: !!turningOn } })
      }
    },
    revert: () => {
      for (const p of prev) store.updateShape(p.id, { props: p.props })
    },
  })
  return true
}

export function toggleImageMatte(imageShapes, allMatte, store) {
  if (!imageShapes.length) return false
  const turningOn = !allMatte
  const prev = imageShapes.map(s => ({ id: s.id, w: s.w, h: s.h, props: { ...s.props } }))
  history.execute({
    label: turningOn ? 'Add white frame' : 'Remove frame',
    apply: () => {
      for (const s of imageShapes) {
        const patch = buildMatteTogglePatch(useCanvasStore.getState().shapes[s.id], turningOn)
        if (patch) store.updateShape(s.id, patch)
      }
    },
    revert: () => {
      for (const p of prev) store.updateShape(p.id, { w: p.w, h: p.h, props: p.props })
    },
  })
  return true
}

export function enterImageFraming(singleImage, imageShapes, store) {
  if (!singleImage || !imageShapes[0]) return false
  const id = imageShapes[0].id
  const s = useCanvasStore.getState().shapes[id]
  if (s?.type === 'image') store.updateShape(id, { props: framingPropsForEnter(s) })
  store.setImageFramingShapeId(id)
  return true
}

export function resetImageFraming(singleImage, imageShapes, store) {
  if (!singleImage || !imageShapes[0]) return false
  const id = imageShapes[0].id
  const cur = useCanvasStore.getState().shapes[id]
  if (!cur || cur.type !== 'image') return false
  if (isImageFramingAlreadyDefault(cur)) return true
  const prev = { x: cur.x, y: cur.y, w: cur.w, h: cur.h, props: { ...cur.props } }
  history.execute({
    label: 'Reset crop',
    apply: () => {
      const s = useCanvasStore.getState().shapes[id]
      if (s) store.updateShape(id, computeResetImageFramingPatch(s))
    },
    revert: () => {
      const s = useCanvasStore.getState().shapes[id]
      if (s) store.updateShape(id, { x: prev.x, y: prev.y, w: prev.w, h: prev.h, props: { ...prev.props } })
    },
  })
  return true
}

export function deleteSelectedShapes(selectedIds, store) {
  if (!selectedIds.length) return false
  if (deleteWithTreeArrows(selectedIds)) return true
  history.execute(deleteShapesCommand(store, selectedIds))
  return true
}

export function growMindmaps(mindMapIds, direction) {
  if (!mindMapIds.length) return false
  withHistory('Mind-map grow', () => {
    for (const mapId of mindMapIds) applyDirection(mapId, direction)
  })
  return true
}

export function flowMindmaps(mindMapIds) {
  if (!mindMapIds.length) return false
  withHistory('Mind-map flow', () => {
    for (const mapId of mindMapIds) applyFlow(mapId)
  })
  return true
}

export function acceptMindmapSuggestions(suggestionIds) {
  if (!suggestionIds.length) return false
  withHistory('Accept suggestions', () => {
    for (const id of suggestionIds) acceptNode(id)
  })
  return true
}

export async function keepProvisionalTray(keepTrayId, onClose) {
  if (!keepTrayId) return
  const kept = planKeepTray({ shapes: useCanvasStore.getState().shapes, frameId: keepTrayId })
  onClose()
  if (!kept.ok) return
  await executeEmCanvasAction(createCanvasAdapter(null), 'batch', {
    batch: { goal: 'Keep this layout', operations: kept.operations },
  })
  useCanvasStore.getState().setSelection?.([kept.frameId])
}

export function duplicateSelectedShapes(selectedIds, store) {
  const sources = selectedIds.map(id => store.shapes[id]).filter(Boolean)
  const { newIds } = pasteShapeCopies(useCanvasStore, sources, { dx: 24, dy: 24, label: 'Duplicate' })
  if (newIds.length) useCanvasStore.getState().setSelection(newIds)
}

/** Largest-by-area is the reference — predictable for marquee multi-select. */
export function matchSelectionSizeToLargest(selectedIds, store) {
  const shapes = selectedIds.map(id => store.shapes[id]).filter(s => s && matchSizeEligible(s))
  if (shapes.length < 2) return false
  const ref = shapes.reduce((best, s) => ((s.w * s.h) > (best.w * best.h) ? s : best))
  const prev = shapes.map(s => ({ id: s.id, w: s.w, h: s.h }))
  history.execute({
    label: 'Match size to largest',
    apply: () => {
      for (const p of prev) {
        if (p.id !== ref.id) store.updateShape(p.id, { w: ref.w, h: ref.h })
      }
    },
    revert: () => {
      for (const p of prev) store.updateShape(p.id, { w: p.w, h: p.h })
    },
  })
  return true
}

/** Arrange the selection by the board rule Em's own step uses, as one undo step. */
export function alignSelectedShapes(selectedIds, store, alignment) {
  if (selectedIds.length < 2) return false
  store.applyBoardRule(`Align ${alignment}`, board => alignedBoard(board, selectedIds, alignment))
  return true
}

export function distributeSelectedShapes(selectedIds, store, axis) {
  if (selectedIds.length < 3) return false
  store.applyBoardRule(`Distribute ${axis}`, board => distributedBoard(board, selectedIds, axis))
  return true
}

/**
 * Restack the selection as one undo step. The undo is added here, not in the
 * store's own bringToFront, because other callers of that keep their own.
 */
function restackSelectedShapes(label, stackingRule, selectedIds, store) {
  store.applyBoardRule(label, board => ({ shapes: stackingRule(board, selectedIds) }))
}

export function toggleLockSelectedShapes(selectedIds, store) {
  // The step is named as the menu item was: it reads the first selected item.
  const first = selectedIds.map(id => store.shapes[id]).find(Boolean)
  store.applyBoardRule(first?.locked ? 'Unlock' : 'Lock', board => lockFlipped(board, selectedIds))
  const st = useCanvasStore.getState()
  const fid = st.imageFramingShapeId
  if (fid && st.shapes[fid]?.locked) st.setImageFramingShapeId(null)
}

export function pasteCanvasClipboard(sources, { pageX, pageY, store }) {
  if (!sources.length) return false
  const { cx, cy } = computeSourcesCentroid(sources)
  const target = (pageX != null && pageY != null) ? { x: pageX, y: pageY } : store.getViewportCenter()
  const dx = target.x - cx
  const dy = target.y - cy
  const { newIds, oldToNew } = pasteShapeCopies(useCanvasStore, sources, { dx, dy, label: 'Paste' })
  for (const s of sources) {
    const id = oldToNew.get(s.id)
    if (id && s.type === 'image') {
      import('../services/imageVisualSummaryQueue').then((m) => m.scheduleImageVisualSummary(id))
    }
  }
  if (newIds.length) store.setSelection(newIds)
  return true
}

export function addNoteAtCanvasPoint(store, pageX, pageY) {
  const size = noteSizeDefault('card')
  const id = store.addShape({
    type: 'note',
    x: pageX - size.w / 2,
    y: pageY - size.h / 2,
    w: size.w,
    h: size.h,
    props: { content: '', color: CARD_PAPER, fontFamily: 'serif', fontSize: 18, variant: 'card', shadow: false, hairlineBorder: true },
  })
  store.setSelection([id])
  store.setEditingId(id)
}

export function addTextAtCanvasPoint(store, pageX, pageY) {
  const id = store.addShape({
    type: 'text',
    x: pageX,
    y: pageY,
    w: PLAIN_BOX_SIZE_DEFAULTS.text.w,
    h: PLAIN_BOX_SIZE_DEFAULTS.text.h,
    props: { content: '', fontSize: 32, fontFamily: 'serif' },
  })
  store.setSelection([id])
  store.setEditingId(id)
}

function createImageMenuActions(state, store, onClose) {
  return {
    onRotate90: () => { if (rotateImages90(state.imageShapes, store)) onClose() },
    onEnterFraming: () => { if (enterImageFraming(state.singleImage, state.imageShapes, store)) onClose() },
    onExitFraming: () => { store.setImageFramingShapeId(null); onClose() },
    onResetFraming: () => { if (resetImageFraming(state.singleImage, state.imageShapes, store)) onClose() },
    onHairline: () => { if (toggleImageHairline(state.imageShapes, state.allHairline, store)) onClose() },
    onMatte: () => { if (toggleImageMatte(state.imageShapes, state.allMatte, store)) onClose() },
  }
}

function createExportMenuActions(selectedIds, x, y, onClose, onShowExportPopover) {
  return {
    onCopyAsImage: () => { copySelectionAsPng(selectedIds); onClose() },
    onCopyAsSvg: () => { copySelectionAsSvg(selectedIds); onClose() },
    onCopyAsText: () => { copySelectionAsText(selectedIds); onClose() },
    onExport: () => { onShowExportPopover?.({ x, y, selectedIds }); onClose() },
  }
}

function createLayerMenuActions(selectedIds, store, onClose) {
  return {
    onZoomTo: () => { store.zoomToShapes(selectedIds); onClose() },
    onBringForward: () => { restackSelectedShapes('Bring forward', shapesBroughtForward, selectedIds, store); onClose() },
    onSendBackward: () => { restackSelectedShapes('Send backward', shapesSentBackward, selectedIds, store); onClose() },
    onSendToBack: () => { restackSelectedShapes('Send to back', shapesSentToBack, selectedIds, store); onClose() },
    onLock: () => { toggleLockSelectedShapes(selectedIds, store); onClose() },
  }
}

/** Build all action callbacks for ShapeContextMenu sections. */
export function createShapeMenuActions({ selectedIds, state, store, x, y, onClose, onShowExportPopover }) {
  return {
    onColorize: (hex) => applyContextMenuColorize(selectedIds, store, hex),
    onGrow: (dir) => { if (growMindmaps(state.mindMapIds, dir)) onClose() },
    onFlow: () => { if (flowMindmaps(state.mindMapIds)) onClose() },
    onAcceptSuggestions: () => { if (acceptMindmapSuggestions(state.suggestionIds)) onClose() },
    onKeepTray: () => keepProvisionalTray(state.keepTrayId, onClose),
    onDuplicate: () => { duplicateSelectedShapes(selectedIds, store); onClose() },
    onBringToFront: () => { restackSelectedShapes('Bring to front', shapesBroughtToFront, selectedIds, store); onClose() },
    onDelete: () => { if (deleteSelectedShapes(selectedIds, store)) onClose() },
    onGroup: () => { useCanvasStore.getState().groupShapes?.([...selectedIds]); onClose() },
    onUngroup: () => { useCanvasStore.getState().ungroupShapes?.([...selectedIds]); onClose() },
    onMatchSize: () => { if (matchSelectionSizeToLargest(selectedIds, store)) onClose() },
    onAlign: (alignment) => { if (alignSelectedShapes(selectedIds, store, alignment)) onClose() },
    onDistribute: (axis) => { if (distributeSelectedShapes(selectedIds, store, axis)) onClose() },
    image: createImageMenuActions(state, store, onClose),
    export: createExportMenuActions(selectedIds, x, y, onClose, onShowExportPopover),
    layer: createLayerMenuActions(selectedIds, store, onClose),
  }
}
