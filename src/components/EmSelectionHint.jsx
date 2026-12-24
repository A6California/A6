import { memo } from 'react'
import { BookOpen, MousePointer2 } from 'lucide-react'
import { useCanvasStore } from '../canvas-engine/core/store.js'
import { useOpenNoteTitle } from '../services/notesPane.js'
import { summarizeSelection } from './museSelectionSummary.js'

function formatSelectionLabel(selectionSummary) {
  if (!selectionSummary) return null
  if (selectionSummary.count !== 1) return `${selectionSummary.count} ${selectionSummary.typeHint}`
  return selectionSummary.label ? `${selectionSummary.type}: ${selectionSummary.label}` : selectionSummary.type
}

/** Focused primitive selector so camera/drag ticks do not re-render EmSelectionHint. */
export function selectSelectionLabel(state) {
  if (!state?.selectedIds) return null
  if (state.selectedIds instanceof Set && state.selectedIds.size === 0) return null
  return formatSelectionLabel(summarizeSelection(state.selectedIds, state.shapes))
}

/**
 * Isolated context-hint pill inside Em's composer. Subscribes directly to
 * the derived selection label and the open note title so selection and text
 * edits only re-render this hint when the shown string changes.
 */
export const EmSelectionHint = memo(function EmSelectionHint() {
  const selectionLabel = useCanvasStore(selectSelectionLabel)
  const openNoteTitle = useOpenNoteTitle()
  if (!selectionLabel && !openNoteTitle) return null

  return (
    <span className="agent-input-card__context-hint">
      {openNoteTitle && (
        <span className="agent-input-card__context-item agent-input-card__context-item--notes" data-testid="em-notes-hint">
          <BookOpen size={11} strokeWidth={1.8} />
          <span>Notes: {openNoteTitle}</span>
        </span>
      )}
      {selectionLabel && (
        <span className="agent-input-card__context-item agent-input-card__context-item--selection" data-testid="em-selection-hint">
          <MousePointer2 size={11} strokeWidth={1.8} />
          <span>{selectionLabel}</span>
        </span>
      )}
    </span>
  )
})
