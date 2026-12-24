/**
 * A6 Canvas Engine — Context Menu
 *
 * Right-click context menu for:
 *  - mode 'shape': selected shapes (color, z-order, export, duplicate, delete)
 *  - mode 'canvas': empty canvas (paste, add note/text here)
 *
 * 12-color swatch with active checkmark.
 * Export section: Copy as image, Copy as SVG, Copy as text, Export...
 */
import { useCallback } from 'react'
import { useMenuPlacement } from './useMenuPlacement'
import { useCanvasStore } from '../core/store'
import { useNativeColorPalette } from '../hooks/useNativeColorPalette'
import {
  addNoteAtCanvasPoint,
  addTextAtCanvasPoint,
  createShapeMenuActions,
  deriveShapeContextState,
  pasteCanvasClipboard,
} from './contextMenuActions.js'
import { NoteSmallIcon, PasteIcon, TextSmallIcon } from './contextMenuIcons.jsx'
import {
  ArrangeMenuSection,
  ContextMenuColorRow,
  ContextMenuItem,
  ExportMenuSection,
  GroupMenuItems,
  ImageMenuSection,
  LayerAndLockSection,
  MindmapGrowSection,
  MindmapSuggestionsSection,
  OpenInNotesItem,
  QuickActionsSection,
  TrayKeepSection,
} from './contextMenuSections.jsx'

// Module-level clipboard for copy/paste coordination with CanvasRoot
export const canvasClipboard = { shapes: [] }

const stopPropagation = (e) => e.stopPropagation()
const stopContextMenu = (e) => {
  e.preventDefault()
  e.stopPropagation()
}

export function NativeContextMenu({ x, y, mode = 'shape', pageX, pageY, onClose, onShowExportPopover }) {
  const store = useCanvasStore()

  // Route before any mode-specific hooks so Rules of Hooks stay unconditional.
  if (mode === 'canvas') {
    return (
      <CanvasContextMenu
        x={x} y={y}
        pageX={pageX} pageY={pageY}
        store={store}
        onClose={onClose}
      />
    )
  }

  return (
    <ShapeContextMenu
      x={x}
      y={y}
      store={store}
      onClose={onClose}
      onShowExportPopover={onShowExportPopover}
    />
  )
}

function ShapeContextMenu({ x, y, store, onClose, onShowExportPopover }) {
  const imageFramingShapeId = useCanvasStore(s => s.imageFramingShapeId)
  const paletteColors = useNativeColorPalette()
  const selectedIds = [...store.selectedIds]
  const state = deriveShapeContextState(store.shapes, selectedIds)
  const actions = createShapeMenuActions({ selectedIds, state, store, x, y, onClose, onShowExportPopover })
  const menu = useMenuPlacement(x, y)
  const readonly = Boolean(store.readonly)
  const hasLocked = state.selectedShapes.some(s => s.locked)
  const mutationsDisabled = readonly || hasLocked

  return (
    <div
      ref={menu.ref}
      aria-label="Shape actions"
      className="nce-context-menu"
      style={menu.style}
      onPointerDown={stopPropagation}
      onContextMenu={stopContextMenu}
      onDoubleClick={stopPropagation}
    >
      <ContextMenuColorRow
        paletteColors={paletteColors}
        colorState={state.colorState}
        onColorize={actions.onColorize}
        disabled={mutationsDisabled}
      />
      <MindmapGrowSection
        hasMindnode={state.hasMindnode}
        growDirection={state.growDirection}
        onGrow={actions.onGrow}
        onFlow={actions.onFlow}
        disabled={mutationsDisabled}
      />
      <OpenInNotesItem shapeId={state.openInNotesId} onClose={onClose} />
      <TrayKeepSection keepTrayId={state.keepTrayId} onKeepTray={actions.onKeepTray} disabled={mutationsDisabled} />
      <QuickActionsSection
        onDuplicate={actions.onDuplicate}
        onBringToFront={actions.onBringToFront}
        onDelete={actions.onDelete}
        disableDuplicate={readonly}
        disableMutate={mutationsDisabled}
      />
      <GroupMenuItems
        canGroup={state.canGroup}
        canUngroup={state.canUngroup}
        onGroup={actions.onGroup}
        onUngroup={actions.onUngroup}
        disabled={mutationsDisabled}
      />
      <ArrangeMenuSection
        canMatchSize={state.canMatchSize}
        canArrange={state.canArrange}
        canDistribute={state.canDistribute}
        onMatchSize={actions.onMatchSize}
        onAlign={actions.onAlign}
        onDistribute={actions.onDistribute}
        disabled={mutationsDisabled}
      />
      <MindmapSuggestionsSection
        count={state.suggestionIds.length}
        onAccept={actions.onAcceptSuggestions}
        disabled={mutationsDisabled}
      />
      <ImageMenuSection
        state={state}
        imageFramingShapeId={imageFramingShapeId}
        actions={actions.image}
        disabled={mutationsDisabled}
        readonly={readonly}
      />
      <ExportMenuSection hasTextContent={state.hasTextContent} actions={actions.export} />
      <LayerAndLockSection
        isFirstLocked={state.isFirstLocked}
        actions={actions.layer}
        disableZOrder={mutationsDisabled}
        disableLock={readonly}
      />
    </div>
  )
}

function CanvasContextMenu({ x, y, pageX, pageY, store, onClose }) {
  const hasPaste = canvasClipboard.shapes.length > 0
  const readonly = Boolean(store.readonly)

  const handlePaste = useCallback(() => {
    if (pasteCanvasClipboard(canvasClipboard.shapes, { pageX, pageY, store })) {
      onClose()
    }
  }, [store, pageX, pageY, onClose])

  const handleAddNote = useCallback(() => {
    addNoteAtCanvasPoint(store, pageX, pageY)
    onClose()
  }, [store, pageX, pageY, onClose])

  const handleAddText = useCallback(() => {
    addTextAtCanvasPoint(store, pageX, pageY)
    onClose()
  }, [store, pageX, pageY, onClose])

  const menu = useMenuPlacement(x, y)

  return (
    <div
      ref={menu.ref}
      aria-label="Canvas actions"
      className="nce-context-menu"
      style={menu.style}
      onPointerDown={stopPropagation}
      onContextMenu={stopContextMenu}
      onDoubleClick={stopPropagation}
    >
      {hasPaste && (
        <>
          <ContextMenuItem disabled={readonly} onClick={handlePaste}>
            <PasteIcon /> Paste
            <span className="nce-context-menu__shortcut">⌘V</span>
          </ContextMenuItem>
          <div className="nce-context-menu__divider" role="separator" />
        </>
      )}
      <ContextMenuItem disabled={readonly} onClick={handleAddNote}>
        <NoteSmallIcon /> Add note here
      </ContextMenuItem>
      <ContextMenuItem disabled={readonly} onClick={handleAddText}>
        <TextSmallIcon /> Add text here
      </ContextMenuItem>
    </div>
  )
}
