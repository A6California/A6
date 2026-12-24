/**
 * Renderer-neutral computed shape: explicit source edits, last-good SVG, explicit render.
 *
 * The default face is only the diagram, straight on the canvas. Source lives in
 * a side panel that opens on demand (Source chip when selected, or double-click)
 * (or Enter) and is tied to the store's editingId, so clicking away closes it
 * like any other A6 edit. Nothing about visibility is stored on the shape.
 *
 * The output draws at its natural size (renders fit the shape to it), so
 * diagram text matches note text at the same zoom.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CodeXml, RefreshCw, X } from 'lucide-react'
import { history, updateShapesCommand } from '../core/history'
import { useCanvasStore } from '../core/store'
import { isSoleUnlocked } from '../hooks/useToolbarCamera'
import {
  SVG_RENDERER_ID,
  applyComputedSourceEdit,
  createDefaultComputedMeta,
  getComputedStatus,
  getSvgNaturalSize,
  sanitizeSvg,
  svgToDataUrl,
} from '../computed/computedObject.js'
import { buildComputedRenderPatch } from '../computed/renderComputed.js'
import { needsA6ThemeUpgrade } from '../computed/mermaidTheme.js'
import { KitValues, useKitValues } from './KitValues.jsx'

function stopBubble(e) {
  e.stopPropagation()
}

function commitComputed(shape, patch) {
  const store = useCanvasStore.getState()
  history.execute(updateShapesCommand(store, [{ id: shape.id, ...patch }]))
}

const PANEL_WIDTH = 340
const PANEL_GAP = 12

/**
 * Diagrams drawn before the A6 theme re-render once, quietly, the first time
 * they are shown. One at a time; one attempt per diagram per session; a
 * failure keeps the last good render and shows no error.
 */
const themeUpgradeAttempted = new Set()
let themeUpgradeQueue = Promise.resolve()

function queueThemeUpgrade(shapeId) {
  if (themeUpgradeAttempted.has(shapeId)) return
  themeUpgradeAttempted.add(shapeId)
  themeUpgradeQueue = themeUpgradeQueue.then(async () => {
    const store = useCanvasStore.getState()
    const live = store.shapes[shapeId]
    if (!live || store.readonly || !needsA6ThemeUpgrade(live.props)) return
    try {
      const result = await buildComputedRenderPatch(live, { actor: 'system' })
      if (!result.ok) return
      const now = useCanvasStore.getState().shapes[shapeId]
      // Source changed while rendering: the user owns it now.
      if (!now || now.props.sourceRevision !== live.props.sourceRevision) return
      useCanvasStore.getState().updateShape(shapeId, result.patch)
    } catch {
      // Keep the last good render.
    }
  })
}

function isTypingTarget(el) {
  return Boolean(el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.tagName === 'SELECT'
    || el.isContentEditable || el.closest?.('[contenteditable]')))
}

function computedRendererLabel(renderer) {
  if (renderer === 'mermaid' || !renderer) return 'Mermaid'
  if (renderer === SVG_RENDERER_ID) return 'SVG'
  return String(renderer)
}

/**
 * Hand-written SVG scales crisply with its box when resized; Mermaid draws at
 * its natural size so diagram text matches note text.
 */
function computedImageStyle(isSvgGraphic, natural) {
  if (isSvgGraphic) return { width: '100%', height: '100%', objectFit: 'contain' }
  return natural ? { width: natural.w, height: natural.h } : { width: '100%', height: '100%' }
}

function tryApplySourceEdit(props, source) {
  try {
    return { ok: true, props: applyComputedSourceEdit(props, { source }) }
  } catch (error) {
    return { ok: false, error: error?.message || String(error || 'Source could not be saved.') }
  }
}

function currentShapeAtRevision(shapeId, expectedRev) {
  const store = useCanvasStore.getState()
  const live = store.shapes[shapeId]
  if (store.readonly || !live || live.props.sourceRevision !== expectedRev) return null
  return live
}

function computedHint({ rendering, draftError, renderError, dirty }) {
  if (rendering) return 'Rendering…'
  if (draftError) return 'Couldn’t save'
  if (renderError) return 'Couldn’t render'
  if (dirty) return 'Edited'
  return null
}

function computedRootProps({ safeSvg, renderError, panelOpen, rendering, status }) {
  const classes = ['nce-computed']
  if (!safeSvg) classes.push('nce-computed--empty')
  if (renderError) classes.push('nce-computed--error')
  if (panelOpen) classes.push('nce-computed--open')
  return {
    className: classes.join(' '),
    'data-testid': 'computed-shape',
    'data-status': rendering ? 'rendering' : status,
    'data-source-open': String(panelOpen),
  }
}

function computedPanelMeta({ draft, shapeSource, status, rendering, draftError, renderError }) {
  const dirty = draft !== (shapeSource ?? '') || status === 'dirty'
  const sourceError = draftError || renderError
  return {
    sourceError,
    hint: computedHint({ rendering, draftError, renderError, dirty }),
    hintIsError: Boolean(sourceError && !rendering),
  }
}

function ComputedErrorBanner({ renderError, inv }) {
  return (
    <div className="nce-computed__error" data-testid="computed-error" role="status"
      title={String(renderError).slice(0, 300)}
      style={{ transform: `scale(${inv})`, left: 8 * inv, bottom: 8 * inv }}>
      Couldn’t render the latest source
    </div>
  )
}

function computePanelSide({ el, zoom, openCamera, parentFrame, shape }) {
  const canvas = el?.closest?.('.nce-root')
  if (!el || !canvas) return null
  const box = el.getBoundingClientRect()
  const view = canvas.getBoundingClientRect()
  const z = openCamera?.z || zoom
  let rightLimit = view.right
  let leftLimit = view.left
  if (parentFrame) {
    rightLimit = Math.min(rightLimit, box.right + ((parentFrame.x + parentFrame.w) - (shape.x + shape.w)) * z)
    leftLimit = Math.max(leftLimit, box.left - (shape.x - parentFrame.x) * z)
  }
  const need = PANEL_WIDTH + PANEL_GAP
  const roomRight = rightLimit - box.right
  const roomLeft = box.left - leftLimit
  return roomRight >= need || roomRight >= roomLeft ? 'right' : 'left'
}

function ComputedFace({ imgSrc, rendererLabel, outputNoun, isSvgGraphic, natural, rendering }) {
  return (
    <div className="nce-computed__face">
      {imgSrc ? (
        <img className="nce-computed__img" src={imgSrc} alt={`${rendererLabel} ${outputNoun}`}
          draggable={false} data-testid="computed-output"
          style={computedImageStyle(isSvgGraphic, natural)} />
      ) : (
        <div className="nce-computed__empty" data-testid="computed-empty">
          {rendering ? 'Rendering…' : `${isSvgGraphic ? 'Graphic' : 'Diagram'} not rendered yet`}
        </div>
      )}
    </div>
  )
}

function ComputedChrome({ inv, sourceOpen, safeSvg, rendering, onToggleSource, onRender }) {
  return (
    <div className="nce-computed__chrome" data-testid="computed-chrome" onPointerDown={stopBubble}
      onDoubleClick={stopBubble}
      style={{ transform: `scale(${inv})`, bottom: `calc(100% + ${10 * inv}px)` }}>
      <button type="button" className={`nce-computed__chip${sourceOpen ? ' nce-computed__chip--on' : ''}`}
        data-testid="computed-edit-source" aria-pressed={sourceOpen}
        title={sourceOpen ? 'Hide source' : 'Edit source'}
        onClick={onToggleSource}>
        <CodeXml size={14} strokeWidth={1.75} aria-hidden="true" />
        <span>Source</span>
      </button>
      <button type="button" className="nce-computed__chip nce-computed__chip--icon"
        data-testid="computed-rerender" disabled={rendering} onClick={onRender}
        title={safeSvg ? 'Re-render' : 'Render'} aria-label={safeSvg ? 'Re-render' : 'Render'}>
        <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true"
          className={rendering ? 'nce-computed__spin' : undefined} />
      </button>
    </div>
  )
}

function ComputedSourcePanel({
  panelSide, inv, shapeHeight, zoom, rendererLabel, hint, hintIsError,
  rendering, sourceError, kit, draft, textareaRef,
  onRender, onClose, onDraftChange, onBlur, onKeyDown,
}) {
  return (
    <div className={`nce-computed__source nce-computed__source--${panelSide}`}
      data-testid="computed-source-panel" data-side={panelSide}
      onPointerDown={stopBubble} onDoubleClick={stopBubble} onWheel={stopBubble}
      style={{
        transform: `scale(${inv})`,
        [panelSide === 'left' ? 'right' : 'left']: `calc(100% + ${PANEL_GAP * inv}px)`,
        width: PANEL_WIDTH,
        height: Math.max(220, Math.min(shapeHeight * zoom, 440)),
      }}>
      <div className="nce-computed__source-head">
        <span className="nce-computed__source-title">{rendererLabel}</span>
        {hint ? (
          <span className={`nce-computed__hint${hintIsError ? ' nce-computed__hint--error' : ''}`}
            data-testid="computed-provenance">{hint}</span>
        ) : null}
        <span className="nce-computed__spacer" />
        <button type="button" className="nce-computed__text-btn" data-testid="computed-source-render"
          disabled={rendering} onClick={onRender}
          title={`Render (${IS_MAC ? '⌘' : 'Ctrl'}+Enter)`}>
          Render
        </button>
        <button type="button" className="nce-computed__icon-btn" aria-label="Close source"
          data-testid="computed-source-close" onClick={onClose}>
          <X size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      {sourceError ? (
        <div className="nce-computed__source-error" data-testid="computed-source-error">
          {String(sourceError).slice(0, 240)}
        </div>
      ) : null}
      <KitValues values={kit.values} intents={kit.intents} editedByHand={kit.editedByHand} busy={kit.busy} error={kit.error} onChange={kit.change} />
      <textarea ref={textareaRef} className="nce-computed__source-input" data-testid="computed-source"
        value={draft} spellCheck={false} aria-label={`${rendererLabel} source`}
        onChange={onDraftChange} onBlur={onBlur}
        onKeyDown={onKeyDown} />
    </div>
  )
}

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '')

export function ComputedShape({ shape, selected = false }) {
  const sourceOpen = useCanvasStore((s) => s.editingId === shape.id)
  const soloSelected = useCanvasStore((s) => isSoleUnlocked(s, shape))
  const readonly = useCanvasStore((s) => s.readonly)
  const zoom = useCanvasStore((s) => s.camera.z) || 1
  const panelOpen = sourceOpen && !readonly
  const [draft, setDraft] = useState(shape.props.source ?? '')
  const [draftError, setDraftError] = useState(null)
  const [rendering, setRendering] = useState(false)
  const textareaRef = useRef(null)
  const rootRef = useRef(null)
  const kitFlushRef = useRef(null)
  const [panelSide, setPanelSide] = useState('right')
  // Only the open diagram follows the camera (for panel placement).
  const openCamera = useCanvasStore((s) => (s.editingId === shape.id ? s.camera : null))
  const parentFrame = useCanvasStore((s) => {
    const parent = shape.parentId ? s.shapes[shape.parentId] : null
    return parent?.type === 'frame' ? parent : null
  })

  const lastGood = shape.props.lastGoodOutput || ''
  const safeSvg = useMemo(() => (lastGood ? sanitizeSvg(lastGood) : null), [lastGood])
  const imgSrc = safeSvg ? svgToDataUrl(safeSvg) : ''
  const natural = useMemo(() => (safeSvg ? getSvgNaturalSize(safeSvg) : null), [safeSvg])
  const upgradeDue = needsA6ThemeUpgrade(shape.props)

  useEffect(() => {
    if (upgradeDue) queueThemeUpgrade(shape.id)
  }, [upgradeDue, shape.id])
  const renderError = shape.props.renderError
  const status = getComputedStatus(shape.props)
  const isSvgGraphic = shape.props.renderer === SVG_RENDERER_ID
  const rendererLabel = computedRendererLabel(shape.props.renderer)
  const outputNoun = isSvgGraphic ? 'graphic' : 'diagram'

  const persistDraft = useCallback(() => {
    const store = useCanvasStore.getState()
    if (store.readonly) return false
    const live = store.shapes[shape.id]
    if (!live) return false
    const next = draft
    if (next === (live.props.source ?? '')) {
      setDraftError(null)
      return true
    }
    const edit = tryApplySourceEdit(live.props, next)
    if (!edit.ok) {
      setDraftError(edit.error)
      return false
    }
    setDraftError(null)
    const now = new Date().toISOString()
    commitComputed(live, {
      props: edit.props,
      meta: createDefaultComputedMeta({ ...live.meta, computed: {
        ...(live.meta?.computed || {}), lastSourceEditBy: 'user', lastSourceEditedAt: now,
      } }),
    })
    return true
  }, [draft, shape.id])

  // Closing the panel (click away, Escape, deselect) keeps what was typed.
  const persistRef = useRef(persistDraft)
  persistRef.current = persistDraft
  const wasOpen = useRef(panelOpen)
  useEffect(() => {
    if (wasOpen.current && !panelOpen && !useCanvasStore.getState().readonly) {
      kitFlushRef.current?.()
      persistRef.current()
    }
    if (!wasOpen.current && panelOpen) {
      requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }))
    }
    wasOpen.current = panelOpen
  }, [panelOpen])

  useEffect(() => {
    if (!panelOpen) {
      setDraft(shape.props.source ?? '')
      setDraftError(null)
    }
  }, [shape.props.source, panelOpen])

  useEffect(() => {
    if ((!selected || readonly) && sourceOpen) useCanvasStore.getState().setEditingId(null)
  }, [selected, readonly, sourceOpen])

  const setSourceOpen = useCallback((open) => {
    const store = useCanvasStore.getState()
    if (open) {
      if (store.readonly) return
      store.setSelection([shape.id])
      store.setEditingId(shape.id)
    } else if (store.editingId === shape.id) {
      store.setEditingId(null)
    }
  }, [shape.id])

  // Open to the right; flip left when the viewport or a containing frame
  // would cut the panel off on the right and there is more room on the left.
  useLayoutEffect(() => {
    if (!panelOpen) return
    const side = computePanelSide({ el: rootRef.current, zoom, openCamera, parentFrame, shape })
    if (side) setPanelSide(side)
  }, [panelOpen, openCamera, zoom, parentFrame, shape])

  const handleRender = useCallback(async () => {
    if (rendering || useCanvasStore.getState().readonly) return
    if (!persistDraft()) return
    const source = draft
    setRendering(true)
    try {
      const live = useCanvasStore.getState().shapes[shape.id]
      if (!live) return
      const expectedRev = live.props.sourceRevision
      const edit = tryApplySourceEdit(live.props, source)
      if (!edit.ok) {
        setDraftError(edit.error)
        return
      }
      const result = await buildComputedRenderPatch({ ...live, props: edit.props }, { actor: 'user' })
      const current = currentShapeAtRevision(shape.id, expectedRev)
      if (!current) return
      commitComputed(current, result.patch)
    } finally {
      setRendering(false)
    }
  }, [draft, persistDraft, rendering, shape.id])

  // A kit-drawn graphic's named values, changed by the person: the sandbox redraws it and it lands like a render.
  const applyRedrawn = useCallback(async (svg) => {
    const store = useCanvasStore.getState()
    const live = store.shapes[shape.id]
    if (!live || store.readonly) return
    const expectedRev = live.props.sourceRevision
    const edit = tryApplySourceEdit(live.props, svg)
    if (!edit.ok) {
      setDraftError(edit.error)
      return
    }
    const now = new Date().toISOString()
    const edited = { ...live,
      props: edit.props,
      meta: createDefaultComputedMeta({ ...live.meta, computed: { ...(live.meta?.computed || {}), lastSourceEditBy: 'user', lastSourceEditedAt: now } }) }
    const result = await buildComputedRenderPatch(edited, { actor: 'user' })
    const current = currentShapeAtRevision(shape.id, expectedRev)
    if (!current) return
    setDraft(svg)
    setDraftError(null)
    commitComputed(current, { ...result.patch, meta: { ...edited.meta, ...(result.patch.meta || {}) } })
  }, [shape.id])
  const kit = useKitValues(shape, applyRedrawn)
  kitFlushRef.current = kit.flush

  const onSourceKeyDown = useCallback((e) => {
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      setSourceOpen(false)
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      handleRender()
    }
  }, [handleRender, setSourceOpen])

  const soloSelectedHere = selected && soloSelected
  useEffect(() => {
    if (!soloSelectedHere || panelOpen || readonly) return
    const onKey = (e) => {
      if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.isComposing) return
      if (isTypingTarget(document.activeElement)) return
      const store = useCanvasStore.getState()
      if (store.readonly || store.editingId) return
      e.preventDefault()
      setSourceOpen(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [soloSelectedHere, panelOpen, readonly, setSourceOpen])

  const onDraftChange = useCallback((e) => {
    setDraft(e.target.value)
    setDraftError(null)
  }, [])

  // App chrome stays the same screen size at any zoom.
  const inv = 1 / zoom
  const panelMeta = computedPanelMeta({
    draft, shapeSource: shape.props.source, status, rendering, draftError, renderError,
  })
  const showChrome = soloSelectedHere && !readonly
  const showErrorBanner = Boolean(renderError && !panelOpen)

  return (
    <div ref={rootRef} {...computedRootProps({ safeSvg, renderError, panelOpen, rendering, status })}>
      <ComputedFace imgSrc={imgSrc} rendererLabel={rendererLabel} outputNoun={outputNoun}
        isSvgGraphic={isSvgGraphic} natural={natural} rendering={rendering} />

      {showErrorBanner && <ComputedErrorBanner renderError={renderError} inv={inv} />}

      {showChrome && (
        <ComputedChrome inv={inv} sourceOpen={panelOpen} safeSvg={Boolean(safeSvg)} rendering={rendering}
          onToggleSource={() => setSourceOpen(!panelOpen)} onRender={handleRender} />
      )}

      {panelOpen && (
        <ComputedSourcePanel
          panelSide={panelSide} inv={inv} shapeHeight={shape.h} zoom={zoom}
          rendererLabel={rendererLabel} hint={panelMeta.hint} hintIsError={panelMeta.hintIsError}
          rendering={rendering} sourceError={panelMeta.sourceError} kit={kit} draft={draft} textareaRef={textareaRef}
          onRender={handleRender} onClose={() => setSourceOpen(false)}
          onDraftChange={onDraftChange} onBlur={persistDraft} onKeyDown={onSourceKeyDown}
        />
      )}
    </div>
  )
}
