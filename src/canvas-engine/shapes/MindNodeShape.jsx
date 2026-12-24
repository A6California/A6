/**
 * A6 Canvas Engine — Mind-Map Node
 *
 * A compact labelled node. Reuses the inline plain-text editor so the label is
 * editable in place (type immediately on creation — no modal). Renders:
 *  - the label,
 *  - a collapse/expand toggle + child-count badge (when it has children),
 *  - provenance styling: Em-authored nodes read as distinct until a human
 *    touches them (acceptance-by-edit, tenet 4); ghost = unaccepted suggestion.
 *
 * All structural writes go through mindmap/graph.js — this component only edits
 * the label (and flips provenance on first human edit) and toggles collapse.
 *
 * The + button: click adds a child; drag it onto another node of the same map
 * to connect the two with a link arrow (mindmap/links.js), which is how a flow
 * merges or loops back.
 */
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useCanvasStore } from '../core/store'
import { InlinePlainTipTapEditor } from './InlinePlainTipTapEditor'
import {
  isMindNode,
  isHidden,
  mm,
  childCountOf,
  toggleCollapsed,
  acceptNode,
  updateNode,
  createNode,
  setCollapsed,
  AUTHOR_EM,
  NODE_H,
  directionOf,
  getLayoutMode,
  isDecisionNode,
} from '../mindmap/graph'
import { decisionTextWidth } from '../mindmap/measure'
import { canLink, createLink, getMapLinks } from '../mindmap/links'
import { applyLayout, layoutAfterHumanAdd, mapHasPinnedNode } from '../mindmap/layout'
import { withHistory } from '../mindmap/history'
import { DROP_TARGET_PAD } from '../mindmap/reparent'
import { textColorForBackground, placeholderColorForBackground } from '../utils/colorContrast'

// The first time someone selects an idea in a Flow map with no links yet, a
// line next to the + says how to merge or loop back. Making a link by drag
// retires it for good on this device.
const LINK_HINT_KEY = 'a6.mindmap.linkHintDone'
function linkHintDone() {
  try { return localStorage.getItem(LINK_HINT_KEY) === '1' } catch { return false }
}
function retireLinkHint() {
  try { localStorage.setItem(LINK_HINT_KEY, '1') } catch { /* private window */ }
}

function nodeClassName({ selected, isGhost, pendingDelete, tall, grow, decision }) {
  return [
    'nce-mindnode',
    selected ? 'nce-mindnode--selected' : '',
    isGhost ? 'nce-mindnode--ghost' : '',
    pendingDelete ? 'nce-mindnode--pending-delete' : '',
    tall || decision ? 'nce-mindnode--multiline' : '',
    grow !== 'right' ? `nce-mindnode--grow-${grow}` : '',
    decision ? 'nce-mindnode--decision' : '',
  ].filter(Boolean).join(' ')
}

/**
 * Custom background (props.fill, hex/rgb) — set via Em style tools or the
 * context-menu swatch. Empty/absent = default white from the stylesheet.
 * Dark fills flip the label to light text so it stays readable. A decision
 * paints its diamond, not its box.
 */
function nodeFillStyle(fill, decision) {
  const customFill = typeof fill === 'string' && fill.trim() ? fill.trim() : null
  if (!customFill) return {}
  return {
    ...(decision ? { '--nce-mindnode-fill': customFill } : { background: customFill }),
    color: textColorForBackground(customFill),
    '--nce-mindnode-placeholder': placeholderColorForBackground(customFill),
  }
}

/** A decision's words wrap at the width its diamond was measured for, centred. */
const decisionLabelStyle = (w) => ({ flex: '0 0 auto', width: decisionTextWidth(w), margin: '0 auto', textAlign: 'center' })

/** The diamond behind a decision's words; it stretches to the node's box. */
function DecisionDiamond() {
  return (
    <svg className="nce-mindnode__diamond" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <polygon points="50,0.75 99.25,50 50,99.25 0.75,50" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

/** Whether `candidate` is a visible mind node of the same map containing `(px, py)`. */
function isLinkCandidateAt(shapes, self, candidate, px, py) {
  if (candidate.id === self.id || candidate.pageId !== self.pageId || !isMindNode(candidate)) return false
  if (mm(candidate).mapId !== mm(self).mapId) return false
  if (isHidden(shapes, candidate.id)) return false
  if (px < candidate.x - DROP_TARGET_PAD || px > candidate.x + candidate.w + DROP_TARGET_PAD) return false
  if (py < candidate.y - DROP_TARGET_PAD || py > candidate.y + candidate.h + DROP_TARGET_PAD) return false
  return true
}

export function MindNodeShape({ shape, selected, isEditing, onStopEdit }) {
  const containerRef = useRef(null)
  const isEditingRef = useRef(isEditing)
  useLayoutEffect(() => { isEditingRef.current = isEditing }, [isEditing])

  // Reactive child count so the collapsed badge stays accurate.
  const childCount = useCanvasStore(s => {
    const node = s.shapes[shape.id]
    if (!isMindNode(node)) return 0
    return childCountOf(s.shapes, mm(node).mapId, shape.id)
  })
  const grow = useCanvasStore(s => {
    const node = s.shapes[shape.id]
    if (!isMindNode(node)) return 'right'
    return directionOf(s.shapes, mm(node).mapId)
  })

  // A question in a Flow map is a decision: drawn as a diamond around its words.
  const decision = useCanvasStore(s => isDecisionNode(s.shapes, s.shapes[shape.id]))

  const showLinkHint = useCanvasStore(s => {
    if (!selected || isEditing || s.selectedIds.size !== 1) return false
    const node = s.shapes[shape.id]
    if (!isMindNode(node)) return false
    const { mapId } = mm(node)
    return getLayoutMode(s.shapes, mapId) === 'flow' && getMapLinks(s.shapes, mapId).length === 0
  }) && !linkHintDone()

  const meta = mm(shape) ?? {}
  const collapsed = !!meta.collapsed
  const isEm = meta.author === AUTHOR_EM
  const isGhost = !!meta.ghost
  const annotation = meta.note || meta.summary || null
  const pendingDelete = !!meta.pendingDelete

  // Block pointer events from reaching the canvas while editing (same pattern
  // as NoteShape) so the caret and selection behave. Padding clicks (outside
  // ProseMirror) re-focus the editor so a click in the pill still inserts.
  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return
    const shapeId = shape.id
    const handler = (e) => {
      if (isEditingRef.current || useCanvasStore.getState().editingId === shapeId) {
        e.stopPropagation()
        const pm = container.querySelector('.ProseMirror[contenteditable]')
        if (pm && !pm.contains(e.target)) pm.focus()
      }
    }
    container.addEventListener('pointerdown', handler)
    return () => container.removeEventListener('pointerdown', handler)
  }, [shape.id])

  const handleContainerPointerDown = useCallback((e) => {
    if (!isEditing) return
    e.stopPropagation()
    const pm = e.currentTarget.querySelector('.ProseMirror[contenteditable]')
    if (pm && !pm.contains(e.target)) pm.focus()
  }, [isEditing])

  const handleUpdate = useCallback(
    (text) => {
      const before = useCanvasStore.getState().shapes[shape.id]
      updateNode(shape.id, { label: text })
      // First human edit of an Em/ghost node accepts it (tenet 4).
      if (isEm || isGhost) acceptNode(shape.id)
      // Labels auto-size the node — reflow the map when the box changed so
      // the next column keeps its gap while you type.
      const after = useCanvasStore.getState().shapes[shape.id]
      if (before && after && (before.w !== after.w || before.h !== after.h)) {
        const m = mm(after)
        // Grow in place once the human has pinned nodes — a full tidy would
        // throw their arrangement away while they type.
        if (m && !mapHasPinnedNode(useCanvasStore.getState().shapes, m.mapId)) {
          applyLayout(m.mapId)
        }
      }
    },
    [shape.id, isEm, isGhost]
  )

  const handleToggle = useCallback((e) => {
    e.stopPropagation()
    const m = mm(shape)
    withHistory('Toggle collapse', () => {
      toggleCollapsed(shape.id)
      if (m) applyLayout(m.mapId)
    })
  }, [shape])

  // Mouse path for adding a child (keyboard power-path stays Tab). Creates a
  // child, lays out, then selects + edits it so you type immediately.
  const handleAddChild = useCallback((e) => {
    e.stopPropagation()
    const meta = mm(shape)
    if (!meta) return
    const childId = withHistory('Add child', () => {
      if (meta.collapsed) setCollapsed(shape.id, false)
      const id = createNode({ mapId: meta.mapId, parentId: shape.id, label: '' })
      layoutAfterHumanAdd(meta.mapId, id)
      return id
    })
    const store = useCanvasStore.getState()
    store.setSelection([childId])
    store.setEditingId(childId)
  }, [shape])

  // ── Drag + onto another node: link ─────────────────────────────────────
  // Coordinates are node-local page units (the shape layer already scales by
  // zoom), so the preview line can render inside this node with overflow.
  const linkDragRef = useRef(null)
  const suppressClickRef = useRef(false)
  const [linkDrag, setLinkDrag] = useState(null)

  const localPoint = (e) => {
    const rect = containerRef.current.getBoundingClientRect()
    const zoom = useCanvasStore.getState().camera?.z || 1
    return { x: (e.clientX - rect.left) / zoom, y: (e.clientY - rect.top) / zoom }
  }

  /** Mind node of the same map under a node-local point, or null. */
  const linkTargetAt = (pt) => {
    const st = useCanvasStore.getState()
    const self = st.shapes[shape.id]
    if (!isMindNode(self)) return null
    const px = self.x + pt.x
    const py = self.y + pt.y
    let best = null
    for (const s of Object.values(st.shapes)) {
      if (!isLinkCandidateAt(st.shapes, self, s, px, py)) continue
      if (!best || (s.zIndex ?? 0) > (best.zIndex ?? 0)) best = s
    }
    return best
  }

  const handleAddPointerDown = useCallback((e) => {
    e.stopPropagation()
    suppressClickRef.current = false
    if (e.button !== 0 || !containerRef.current) return
    e.currentTarget.setPointerCapture?.(e.pointerId)
    const start = localPoint(e)
    linkDragRef.current = { start, moved: false }
  }, [shape.id])

  const handleAddPointerMove = useCallback((e) => {
    const drag = linkDragRef.current
    if (!drag) return
    const pt = localPoint(e)
    if (!drag.moved && Math.hypot(pt.x - drag.start.x, pt.y - drag.start.y) < 6) return
    drag.moved = true
    const target = linkTargetAt(pt)
    const ok = target && canLink(useCanvasStore.getState().shapes, shape.id, target.id)
    const self = useCanvasStore.getState().shapes[shape.id]
    const end = ok
      ? { x: target.x - self.x + target.w / 2, y: target.y - self.y + target.h / 2 }
      : pt
    setLinkDrag({ x1: drag.start.x, y1: drag.start.y, x2: end.x, y2: end.y, targetId: ok ? target.id : null })
  }, [shape.id])

  const endLinkDrag = useCallback((e, commit) => {
    const drag = linkDragRef.current
    linkDragRef.current = null
    setLinkDrag(null)
    if (!drag?.moved) return
    // pointercancel never emits a synthetic click; only suppress click after a real pointerup drag.
    if (!commit) return
    suppressClickRef.current = true
    const target = linkTargetAt(localPoint(e))
    const meta = mm(useCanvasStore.getState().shapes[shape.id])
    if (!target || !meta) return
    withHistory('Link steps', () => {
      if (!createLink(shape.id, target.id)) return
      retireLinkHint()
      // A flow re-tidies around the new path (unless the human arranged it).
      if (getLayoutMode(useCanvasStore.getState().shapes, meta.mapId) === 'flow') applyLayout(meta.mapId)
    })
  }, [shape.id])

  const handleAddClick = useCallback((e) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      e.stopPropagation()
      return
    }
    handleAddChild(e)
  }, [handleAddChild])

  // Light up the node a link would land on.
  useLayoutEffect(() => {
    const id = linkDrag?.targetId
    if (!id) return
    const el = document.querySelector(`[data-id="${CSS.escape(id)}"] .nce-mindnode`)
    el?.classList.add('nce-mindnode--link-target')
    return () => el?.classList.remove('nce-mindnode--link-target')
  }, [linkDrag?.targetId])

  const className = nodeClassName({ selected, isGhost, pendingDelete, tall: shape.h > NODE_H, grow, decision })
  const fillStyle = nodeFillStyle(shape.props.fill, decision)

  return (
    <div
      ref={containerRef}
      className={className}
      style={{ position: 'absolute', inset: 0, ...fillStyle }}
      onPointerDown={isEditing ? handleContainerPointerDown : undefined}
    >
      {decision && <DecisionDiamond />}
      <div className="nce-mindnode__label" style={decision ? decisionLabelStyle(shape.w) : undefined}>
        {isEditing ? (
          <InlinePlainTipTapEditor
            shapeId={shape.id}
            plainContent={shape.props.content ?? ''}
            dictationLabel="Mind map idea"
            dictationOneParagraph
            onUpdate={handleUpdate}
            onBlur={() => {
              if (useCanvasStore.getState().editingId === shape.id) onStopEdit?.()
            }}
            onEscape={() => onStopEdit?.()}
            className="nce-mindnode__tiptap"
          />
        ) : (
          <span className="nce-mindnode__text" data-placeholder={meta.parentId == null ? 'Central idea' : 'Idea'}>
            {shape.props.content || ''}
          </span>
        )}
      </div>

      {annotation && (
        <span className="nce-mindnode__note" title={annotation} aria-label="Em note">✳</span>
      )}

      {!isEditing && (
        <button
          type="button"
          className="nce-mindnode__add"
          onPointerDown={handleAddPointerDown}
          onPointerMove={handleAddPointerMove}
          onPointerUp={e => endLinkDrag(e, true)}
          onPointerCancel={e => endLinkDrag(e, false)}
          onClick={handleAddClick}
          title="Add child (Tab) · drag onto another idea to connect"
          aria-label="Add child"
        >
          +
        </button>
      )}

      {showLinkHint && !linkDrag && (
        <span className="nce-mindnode__link-hint" aria-hidden="true">
          Drag + onto an idea to link
        </span>
      )}

      {linkDrag && (
        <svg className="nce-mindnode__link-preview" aria-hidden="true">
          <line
            x1={linkDrag.x1}
            y1={linkDrag.y1}
            x2={linkDrag.x2}
            y2={linkDrag.y2}
            className={linkDrag.targetId ? 'is-target' : ''}
          />
        </svg>
      )}

      {childCount > 0 && (
        <button
          type="button"
          className={`nce-mindnode__toggle${collapsed ? ' nce-mindnode__toggle--collapsed' : ''}`}
          onPointerDown={e => e.stopPropagation()}
          onClick={handleToggle}
          title={collapsed ? `Expand (${childCount})` : 'Collapse'}
          aria-label={collapsed ? 'Expand' : 'Collapse'}
        >
          {collapsed ? childCount : '–'}
        </button>
      )}
    </div>
  )
}
