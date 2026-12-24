/**
 * A6 Canvas Engine — Export Popover
 *
 * Minimal floating panel for downloading the selection as PNG or SVG.
 * Triggered via the "Export…" context menu item.
 *
 * Controls:
 *  - Format: PNG | SVG toggle
 *  - Scale: 1x | 2x | 3x (PNG only)
 *  - Download button
 */
import { useState, useCallback, useLayoutEffect, useRef } from 'react'
import { downloadSelectionAsPng } from './pngExporter'
import { downloadSelectionAsSvg } from './svgSerializer'

export const EXPORT_POPOVER_FALLBACK_SIZE = { w: 246, h: 180 }

export function clampExportPopoverPosition(
  { x, y },
  size = EXPORT_POPOVER_FALLBACK_SIZE,
  viewport = { w: window.innerWidth, h: window.innerHeight },
  pad = 8,
) {
  const w = size.w > 0 ? size.w : EXPORT_POPOVER_FALLBACK_SIZE.w
  const h = size.h > 0 ? size.h : EXPORT_POPOVER_FALLBACK_SIZE.h
  const maxLeft = Math.max(pad, viewport.w - w - pad)
  const maxTop = Math.max(pad, viewport.h - h - pad)
  return {
    left: Math.max(pad, Math.min(x, maxLeft)),
    top: Math.max(pad, Math.min(y, maxTop)),
  }
}

export function ExportPopover({ x, y, selectedIds, onClose }) {
  const [format, setFormat] = useState('png')
  const [scale, setScale] = useState(2)
  const [exporting, setExporting] = useState(false)
  const popoverRef = useRef(null)
  const [pos, setPos] = useState(() => clampExportPopoverPosition({ x, y }))

  useLayoutEffect(() => {
    const el = popoverRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const size = {
      w: rect.width || EXPORT_POPOVER_FALLBACK_SIZE.w,
      h: rect.height || EXPORT_POPOVER_FALLBACK_SIZE.h,
    }
    setPos(clampExportPopoverPosition({ x, y }, size, { w: window.innerWidth, h: window.innerHeight }))
  }, [x, y, format])

  const handleDownload = useCallback(async () => {
    if (!selectedIds?.length) return
    setExporting(true)
    try {
      if (format === 'svg') {
        await downloadSelectionAsSvg(selectedIds)
      } else {
        await downloadSelectionAsPng(selectedIds, { scale })
      }
    } finally {
      setExporting(false)
      onClose()
    }
  }, [selectedIds, format, scale, onClose])

  return (
    <div
      ref={popoverRef}
      className="nce-export-popover"
      style={{ left: pos.left, top: pos.top }}
      onPointerDown={e => e.stopPropagation()}
    >
      <div className="nce-export-popover__header">Export selection</div>

      {/* Format toggle */}
      <div className="nce-export-popover__row">
        <span className="nce-export-popover__label">Format</span>
        <div className="nce-export-popover__toggle">
          <button
            className={`nce-export-popover__toggle-btn${format === 'png' ? ' nce-export-popover__toggle-btn--active' : ''}`}
            onClick={() => setFormat('png')}
          >PNG</button>
          <button
            className={`nce-export-popover__toggle-btn${format === 'svg' ? ' nce-export-popover__toggle-btn--active' : ''}`}
            onClick={() => setFormat('svg')}
          >SVG</button>
        </div>
      </div>

      {/* Scale selector (PNG only) */}
      {format === 'png' && (
        <div className="nce-export-popover__row">
          <span className="nce-export-popover__label">Scale</span>
          <div className="nce-export-popover__toggle">
            {[1, 2, 3].map(s => (
              <button
                key={s}
                className={`nce-export-popover__toggle-btn${scale === s ? ' nce-export-popover__toggle-btn--active' : ''}`}
                onClick={() => setScale(s)}
              >{s}x</button>
            ))}
          </div>
        </div>
      )}

      {/* Download button */}
      <button
        className="nce-export-popover__download"
        onClick={handleDownload}
        disabled={exporting}
      >
        {exporting ? 'Exporting…' : 'Download'}
      </button>
    </div>
  )
}
