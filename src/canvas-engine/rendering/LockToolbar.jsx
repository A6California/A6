/**
 * A6 Canvas Engine — Lock Toolbar
 *
 * The lock pill above a selection that holds locked items, where the format
 * toolbar sits for an unlocked item. Clicking it unlocks them through the same
 * action as Unlock in the right-click menu, so it is one undo step.
 */
import { memo, useEffect, useState } from 'react'
import { useCanvasStore } from '../core/store'
import { WritingToolbarPortal } from '../shapes/WritingToolbarPortal'
import { toggleLockSelectedShapes } from './contextMenuActions'
import { LockIcon } from './contextMenuIcons'

const TOOLBAR_H = 44
const ICON_SIZE = 18
/** Space above an item, as its own toolbar keeps it; frames and documents have a title there. */
const DEFAULT_GAP = 12
const GAP_ABOVE = { frame: 26, document: 26, primitive: 10, line: 8, arrow: 8 }

function unlockLabel(lockedCount, selectedCount) {
  if (selectedCount === 1) return 'Unlock'
  if (lockedCount === selectedCount) return `Unlock ${lockedCount} items`
  return `Unlock ${lockedCount} locked ${lockedCount === 1 ? 'item' : 'items'}`
}

/** What the pill says and unlocks for this selection, or null when nothing in it is locked. */
export function lockPill(selectedShapes) {
  const lockedIds = selectedShapes.filter((s) => s.locked).map((s) => s.id)
  if (!lockedIds.length) return null
  return {
    lockedIds,
    label: unlockLabel(lockedIds.length, selectedShapes.length),
    // Only a mixed selection needs the number: otherwise the lock is for all of it.
    count: lockedIds.length < selectedShapes.length ? lockedIds.length : null,
  }
}

/** Where the pill goes on screen: centred above the whole selection. */
export function lockPillPlace(selectedShapes, camera) {
  const { x, y, z } = camera
  const top = (Math.min(...selectedShapes.map((s) => s.y)) + y) * z
  const bottom = (Math.max(...selectedShapes.map((s) => s.y + s.h)) + y) * z
  const left = Math.min(...selectedShapes.map((s) => s.x))
  const right = Math.max(...selectedShapes.map((s) => s.x + s.w))
  const gap = Math.max(...selectedShapes.map((s) => GAP_ABOVE[s.type] ?? DEFAULT_GAP))
  return {
    idealLeft: ((left + right) / 2 + x) * z,
    idealTop: top - gap * z - TOOLBAR_H,
    shapeScreenTop: top,
    shapeScreenBottom: bottom,
  }
}

/** Enter presses the button; the selected item would read it as "edit" and cancel the press. */
function keepEnter(e) {
  if (e.key === 'Enter') e.stopPropagation()
}

function LockPill({ selectedShapes, pill }) {
  const camera = useCanvasStore((s) => s.camera)
  const [toolbarRoot, setToolbarRoot] = useState(null)
  useEffect(() => {
    setToolbarRoot(document.getElementById('nce-writing-toolbar-root'))
  }, [])
  return (
    <WritingToolbarPortal toolbarRoot={toolbarRoot} {...lockPillPlace(selectedShapes, camera)}>
      <div className="nce-rich-text-toolbar" data-testid="nce-lock-toolbar">
        <button
          type="button"
          className={`nce-rtb__btn${pill.count ? ' nce-rtb__btn--count' : ''}`}
          aria-label={pill.label}
          title={pill.label}
          onMouseDown={(e) => e.preventDefault()}
          onKeyDown={keepEnter}
          onClick={() => toggleLockSelectedShapes(pill.lockedIds, useCanvasStore.getState())}
        >
          <LockIcon size={ICON_SIZE} />
          {pill.count}
        </button>
      </div>
    </WritingToolbarPortal>
  )
}

export const LockToolbar = memo(function LockToolbar({ selectedShapes }) {
  const hidden = useCanvasStore((s) => s.isDragging || Boolean(s.readonly))
  const pill = hidden ? null : lockPill(selectedShapes)
  return pill && <LockPill selectedShapes={selectedShapes} pill={pill} />
})
