/**
 * A6 Canvas Engine — Context Menu Sections
 *
 * Focused presentational sections composed by ShapeContextMenu.
 * All CSS classes, data-testids, shortcuts, icons, and dividers match
 * the original NativeContextMenu layout.
 */
import { GROW_DIRECTIONS, GROW_LABEL } from '../mindmap/direction'
import { colorsMatch, isLightHex } from '../utils/colorContrast'
import {
  AcceptIcon,
  AdjustInFrameIcon,
  AlignBottomIcon,
  AlignCenterIcon,
  AlignLeftIcon,
  AlignMiddleIcon,
  AlignRightIcon,
  AlignTopIcon,
  CopyIcon,
  DistributeHIcon,
  DistributeVIcon,
  DoneAdjustIcon,
  DownloadIcon,
  GroupIcon,
  GrowIcon,
  HairlineIcon,
  ImageExportIcon,
  LayerBackIcon,
  LayerDownIcon,
  LayerFrontIcon,
  LayerUpIcon,
  LockIcon,
  MatchSizeIcon,
  NotesIcon,
  PolaroidIcon,
  ResetFramingIcon,
  RotateCwIcon,
  SvgExportIcon,
  TextExportIcon,
  TrashIcon,
  UngroupIcon,
  ZoomIcon,
} from './contextMenuIcons.jsx'

const GROW_TITLES = {
  right: 'Map — grow right',
  down: 'Tree — grow down',
  up: 'Roots — grow up',
}

const ALIGN_OPTIONS = [
  { id: 'left', testId: 'nce-ctx-align-left', label: 'Align left', Icon: AlignLeftIcon },
  { id: 'center', testId: 'nce-ctx-align-center', label: 'Align center', Icon: AlignCenterIcon },
  { id: 'right', testId: 'nce-ctx-align-right', label: 'Align right', Icon: AlignRightIcon },
  { id: 'top', testId: 'nce-ctx-align-top', label: 'Align top', Icon: AlignTopIcon },
  { id: 'middle', testId: 'nce-ctx-align-middle', label: 'Align middle', Icon: AlignMiddleIcon },
  { id: 'bottom', testId: 'nce-ctx-align-bottom', label: 'Align bottom', Icon: AlignBottomIcon },
]

const DISABLED_ITEM_STYLE = { opacity: 0.42, cursor: 'default' }

export function ContextMenuItem({ disabled = false, danger = false, onClick, testId, children }) {
  const cls = `nce-context-menu__item${danger ? ' nce-context-menu__item--danger' : ''}`
  return (
    <button
      type="button"
      className={cls}
      disabled={disabled}
      style={disabled ? DISABLED_ITEM_STYLE : undefined}
      data-testid={testId}
      onClick={disabled ? undefined : onClick}
    >
      {children}
    </button>
  )
}

function ContextMenuNoneSwatch({ active, title, disabled = false, onClick }) {
  return (
    <button
      type="button"
      className={`nce-context-menu__color-swatch nce-context-menu__color-swatch--light${active ? ' nce-context-menu__color-swatch--active' : ''}`}
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      style={{ background: '#FFFFFF', ...(disabled ? DISABLED_ITEM_STYLE : null) }}
      title={title}
      aria-label={title}
      aria-pressed={Boolean(active)}
      data-color="none"
    >
      {active ? (
        <svg width="9" height="9" viewBox="0 0 10 10" fill="none">
          <path d="M1.5 5.5L4 8L8.5 2" stroke="rgba(0,0,0,0.7)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
      ) : (
        <svg width="9" height="9" viewBox="0 0 10 10" fill="none">
          <path d="M2 8L8 2" stroke="rgba(0,0,0,0.45)" strokeWidth="1.2" strokeLinecap="round"/>
        </svg>
      )}
    </button>
  )
}

function ContextMenuPaletteSwatch({ hex, active, disabled = false, onSelect }) {
  const light = isLightHex(hex)
  const cls = `nce-context-menu__color-swatch${active ? ' nce-context-menu__color-swatch--active' : ''}${light ? ' nce-context-menu__color-swatch--light' : ''}`
  return (
    <button
      type="button"
      className={cls}
      onClick={disabled ? undefined : () => onSelect(hex)}
      disabled={disabled}
      style={{ background: hex, ...(disabled ? DISABLED_ITEM_STYLE : null) }}
      title={hex}
      aria-label={`Color ${hex}`}
      aria-pressed={Boolean(active)}
    >
      {active && (
        <svg width="9" height="9" viewBox="0 0 10 10" fill="none">
          <path d="M1.5 5.5L4 8L8.5 2" stroke={light ? 'rgba(0,0,0,0.7)' : 'rgba(255,255,255,0.9)'} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
      )}
    </button>
  )
}

export function ContextMenuColorRow({ paletteColors, colorState, onColorize, disabled = false }) {
  if (!colorState.canColorize) return null
  return (
    <>
      <div className="nce-context-menu__colors" role="group" aria-label="Shape color">
        {colorState.allowNoneSwatch && (
          <ContextMenuNoneSwatch
            active={colorState.isNoneActive}
            title={colorState.noneTitle}
            disabled={disabled}
            onClick={() => onColorize('')}
          />
        )}
        {paletteColors.map((hex) => (
          <ContextMenuPaletteSwatch
            key={hex}
            hex={hex}
            active={!colorState.isNoneActive && colorsMatch(colorState.currentColor, hex)}
            disabled={disabled}
            onSelect={onColorize}
          />
        ))}
      </div>
      <div className="nce-context-menu__divider" role="separator" />
    </>
  )
}

export function MindmapGrowSection({ hasMindnode, growDirection, onGrow, onFlow, disabled = false }) {
  if (!hasMindnode) return null
  return (
    <>
      <div className="nce-context-menu__grow" role="group" aria-label="Mind-map grow direction">
        {GROW_DIRECTIONS.map((dir) => (
          <button
            key={dir}
            type="button"
            className={`nce-context-menu__grow-btn${growDirection === dir ? ' nce-context-menu__grow-btn--active' : ''}`}
            onClick={disabled ? undefined : () => onGrow(dir)}
            disabled={disabled}
            style={disabled ? DISABLED_ITEM_STYLE : undefined}
            title={GROW_TITLES[dir]}
            aria-label={GROW_LABEL[dir]}
            aria-pressed={growDirection === dir}
            data-testid={`nce-ctx-grow-${dir}`}
          >
            <GrowIcon direction={dir} />
            {GROW_LABEL[dir]}
          </button>
        ))}
        <button
          type="button"
          className={`nce-context-menu__grow-btn${growDirection === 'flow' ? ' nce-context-menu__grow-btn--active' : ''}`}
          onClick={disabled ? undefined : onFlow}
          disabled={disabled}
          style={disabled ? DISABLED_ITEM_STYLE : undefined}
          title="Flow — steps left to right; paths can merge and loop back"
          aria-label="Flow"
          aria-pressed={growDirection === 'flow'}
          data-testid="nce-ctx-grow-flow"
        >
          <GrowIcon direction="flow" />
          Flow
        </button>
      </div>
      <div className="nce-context-menu__divider" role="separator" />
    </>
  )
}

export function OpenInNotesItem({ shapeId, onClose }) {
  if (!shapeId) return null
  const handleOpen = () => {
    window.dispatchEvent(new CustomEvent('a6:open-in-notes', { detail: { id: shapeId } }))
    onClose()
  }
  return (
    <ContextMenuItem testId="nce-ctx-open-in-notes" onClick={handleOpen}>
      <NotesIcon /> Open in notes
      <span className="nce-context-menu__shortcut">⌘J</span>
    </ContextMenuItem>
  )
}

export function TrayKeepSection({ keepTrayId, onKeepTray, disabled = false }) {
  if (!keepTrayId) return null
  return (
    <ContextMenuItem testId="nce-ctx-keep-tray" disabled={disabled} onClick={onKeepTray}>
      <AcceptIcon /> Keep this layout
    </ContextMenuItem>
  )
}

export function QuickActionsSection({
  onDuplicate,
  onBringToFront,
  onDelete,
  disableDuplicate = false,
  disableMutate = false,
}) {
  return (
    <>
      {/* Consistent top-3 quick actions across all shape types */}
      <ContextMenuItem disabled={disableDuplicate} onClick={onDuplicate}>
        <CopyIcon /> Duplicate
        <span className="nce-context-menu__shortcut">⌘D</span>
      </ContextMenuItem>
      <ContextMenuItem disabled={disableMutate} onClick={onBringToFront}>
        <LayerFrontIcon /> Bring to front
      </ContextMenuItem>
      <ContextMenuItem danger disabled={disableMutate} onClick={onDelete}>
        <TrashIcon /> Delete
        <span className="nce-context-menu__shortcut">⌫</span>
      </ContextMenuItem>
      <div className="nce-context-menu__divider" role="separator" />
    </>
  )
}

/**
 * Group (⌘G) when two or more shapes are selected; Ungroup (⇧⌘G) when the
 * selection holds a group or a member of one. Both are one undo step (store).
 */
export function GroupMenuItems({ canGroup, canUngroup, onGroup, onUngroup, disabled = false }) {
  if (!canGroup && !canUngroup) return null
  return (
    <>
      {canGroup && (
        <ContextMenuItem testId="nce-ctx-group" disabled={disabled} onClick={onGroup}>
          <GroupIcon /> Group
          <span className="nce-context-menu__shortcut">⌘G</span>
        </ContextMenuItem>
      )}
      {canUngroup && (
        <ContextMenuItem testId="nce-ctx-ungroup" disabled={disabled} onClick={onUngroup}>
          <UngroupIcon /> Ungroup
          <span className="nce-context-menu__shortcut">⇧⌘G</span>
        </ContextMenuItem>
      )}
      <div className="nce-context-menu__divider" role="separator" />
    </>
  )
}

function ArrangeAlignItems({ canDistribute, onAlign, onDistribute, disabled = false }) {
  return (
    <>
      {ALIGN_OPTIONS.map(({ id, testId, label, Icon }) => (
        <ContextMenuItem key={id} testId={testId} disabled={disabled} onClick={() => onAlign(id)}>
          <Icon /> {label}
        </ContextMenuItem>
      ))}
      {canDistribute && (
        <>
          <ContextMenuItem testId="nce-ctx-distribute-h" disabled={disabled} onClick={() => onDistribute('horizontal')}>
            <DistributeHIcon /> Distribute horizontally
          </ContextMenuItem>
          <ContextMenuItem testId="nce-ctx-distribute-v" disabled={disabled} onClick={() => onDistribute('vertical')}>
            <DistributeVIcon /> Distribute vertically
          </ContextMenuItem>
        </>
      )}
      <div className="nce-context-menu__divider" role="separator" />
    </>
  )
}

export function ArrangeMenuSection({
  canMatchSize,
  canArrange,
  canDistribute,
  onMatchSize,
  onAlign,
  onDistribute,
  disabled = false,
}) {
  return (
    <>
      {canMatchSize && (
        <ContextMenuItem testId="nce-ctx-match-size" disabled={disabled} onClick={onMatchSize}>
          <MatchSizeIcon /> Match size to largest
        </ContextMenuItem>
      )}
      {canArrange && (
        <ArrangeAlignItems
          canDistribute={canDistribute}
          onAlign={onAlign}
          onDistribute={onDistribute}
          disabled={disabled}
        />
      )}
    </>
  )
}

export function MindmapSuggestionsSection({ count, onAccept, disabled = false }) {
  if (!count) return null
  return (
    <>
      <ContextMenuItem disabled={disabled} onClick={onAccept}>
        <AcceptIcon /> Accept suggestion{count > 1 ? `s (${count})` : ''}
        <span className="nce-context-menu__shortcut">Tab</span>
      </ContextMenuItem>
      <div className="nce-context-menu__divider" role="separator" />
    </>
  )
}

function ImageCropMenuItem({ singleImage, imageShape, imageFramingShapeId, actions, readonly = false }) {
  if (!singleImage || !imageShape) return null
  if (imageFramingShapeId === imageShape.id) {
    return (
      <ContextMenuItem onClick={actions.onExitFraming}>
        <DoneAdjustIcon /> Done cropping
      </ContextMenuItem>
    )
  }
  if (imageShape.locked || readonly) return null
  return (
    <ContextMenuItem onClick={actions.onEnterFraming}>
      <AdjustInFrameIcon /> Crop image
    </ContextMenuItem>
  )
}

export function ImageMenuSection({ state, imageFramingShapeId, actions, disabled = false, readonly = false }) {
  if (!state.onlyImages) return null
  const { singleImage, imageShapes, allHairline, allMatte } = state
  return (
    <>
      <ContextMenuItem disabled={disabled} onClick={actions.onRotate90}>
        <RotateCwIcon /> Rotate right 90°
      </ContextMenuItem>
      <ImageCropMenuItem
        singleImage={singleImage}
        imageShape={imageShapes[0]}
        imageFramingShapeId={imageFramingShapeId}
        actions={actions}
        readonly={readonly}
      />
      {singleImage && (
        <ContextMenuItem disabled={disabled} onClick={actions.onResetFraming}>
          <ResetFramingIcon /> Reset crop
        </ContextMenuItem>
      )}
      <ContextMenuItem disabled={disabled} onClick={actions.onHairline}>
        <HairlineIcon /> {allHairline ? 'Remove hairline border' : 'Hairline border'}
      </ContextMenuItem>
      <ContextMenuItem disabled={disabled} onClick={actions.onMatte}>
        <PolaroidIcon /> {allMatte ? 'Remove frame' : 'Add white frame'}
      </ContextMenuItem>
      <div className="nce-context-menu__divider" role="separator" />
    </>
  )
}

export function ExportMenuSection({ hasTextContent, actions }) {
  return (
    <>
      <ContextMenuItem onClick={actions.onCopyAsImage}>
        <ImageExportIcon /> Copy as image
        <span className="nce-context-menu__shortcut">⇧⌘C</span>
      </ContextMenuItem>
      <ContextMenuItem onClick={actions.onCopyAsSvg}>
        <SvgExportIcon /> Copy as SVG
      </ContextMenuItem>
      {hasTextContent && (
        <ContextMenuItem onClick={actions.onCopyAsText}>
          <TextExportIcon /> Copy as text
          <span className="nce-context-menu__shortcut">⇧⌘T</span>
        </ContextMenuItem>
      )}
      <ContextMenuItem onClick={actions.onExport}>
        <DownloadIcon /> Export…
      </ContextMenuItem>
      <div className="nce-context-menu__divider" role="separator" />
    </>
  )
}

export function LayerAndLockSection({ isFirstLocked, actions, disableZOrder = false, disableLock = false }) {
  return (
    <>
      <ContextMenuItem onClick={actions.onZoomTo}>
        <ZoomIcon /> Zoom to
      </ContextMenuItem>
      <div className="nce-context-menu__divider" role="separator" />
      <ContextMenuItem disabled={disableZOrder} onClick={actions.onBringForward}>
        <LayerUpIcon /> Bring forward
      </ContextMenuItem>
      <ContextMenuItem disabled={disableZOrder} onClick={actions.onSendBackward}>
        <LayerDownIcon /> Send backward
      </ContextMenuItem>
      <ContextMenuItem disabled={disableZOrder} onClick={actions.onSendToBack}>
        <LayerBackIcon /> Send to back
      </ContextMenuItem>
      <div className="nce-context-menu__divider" role="separator" />
      <ContextMenuItem disabled={disableLock} onClick={actions.onLock}>
        <LockIcon /> {isFirstLocked ? 'Unlock' : 'Lock'}
      </ContextMenuItem>
    </>
  )
}
