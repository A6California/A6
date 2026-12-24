/**
 * A6 Canvas Engine — NativeCanvasView
 *
 * Drop-in replacement for the inner <Tldraw> component in AgentCanvasView.
 * Renders the full canvas experience: grid, shapes, toolbar, page tabs, context menu.
 *
 * Props:
 *  - persistenceKey: string    IndexedDB write-behind key (a6-home, a6-daily-…)
 *  - onEditorReady: fn         Called with the adapter (like the Tldraw onMount callback)
 *  - gridVisible: boolean      Default grid mode if no stored preference (Shift+G cycles cells / off / dots)
 *  - projectId: string         For project canvases
 *  - isDemo: boolean           Demo mode (no cloud sync)
 *  - showToast: fn             Toast for PDF import (same shape as ToastContext)
 */
import { useState, useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { CanvasRoot } from './rendering/CanvasRoot'
import { NativeToolbar } from './rendering/NativeToolbar'
import { NativeContextMenu } from './rendering/NativeContextMenu'
import { ExportPopover } from './export/ExportPopover'
import { NativePageTabBar } from './rendering/NativePageTabBar'
import { useCanvasStore } from './core/store'
import { history } from './core/history'
import { startLayoutController } from './layout/layoutController'
import { DEFAULT_IMAGE_PLACE_MAX } from './utils/imageFill'
import { findClearPlacement, obstacleRects, visibleBoardArea } from './utils/clearPlacement'
import { compressAndConvertImage, normalizeImageFile } from '../utils/imageCompression'
import { isImageFile, isHeifFile } from '../utils/imageFileTypes'
import { scheduleImageVisualSummary } from './services/imageVisualSummaryQueue'
import { uploadAndSwapImageSrc } from './utils/imageUpload'
import { revokeObjectUrlWhenUnused } from './utils/imagePaintRegistry'
import { isTranscriptFile, readTranscriptFile } from './utils/transcriptFileReader'
import { importedDocumentContent, importedDocumentTitle, isMarkdownImport } from './utils/markdownFileImport.js'
import { useMeetingNotesPaste } from '../hooks/useMeetingNotesPaste'
import { CoreIdeaImportModal } from './rendering/CoreIdeaImportModal'
import { OPEN_EM_SIDEBAR_EVENT } from '../hooks/useOpenMuseSidebarOnSignal'
import { buildCoreIdeaEmPrompt, writeStoredCoreIdea, IMPORT_CORE_IDEA_EVENT } from './utils/coreIdeaMusePrompt'
import { startLessonWatch } from './ai/lessonLog'
import { startCanvasDefaults } from './core/canvasDefaults'
import './canvas-engine.css'


/** Resolve pixel dimensions from a data URL or src string. */
function getImageDimensions(src) {
  return new Promise(resolve => {
    const img = new Image()
    img.onload = () => resolve({ w: img.width, h: img.height })
    img.onerror = () => resolve({ w: 400, h: 300 })
    img.src = src
  })
}

/** Screen client coords → page space (same convention as image file drop). */
export function clientPointToPage(clientX, clientY, canvasEl, camera) {
  const rect = canvasEl.getBoundingClientRect()
  return {
    pageX: (clientX - rect.left) / camera.z - camera.x,
    pageY: (clientY - rect.top) / camera.z - camera.y,
  }
}

/**
 * Window capture Escape registered in useLayoutEffect so it runs before
 * CanvasRoot's child useEffect capture listener and peels only the top overlay.
 */
function useOverlayEscape({ contextMenuRef, exportPopoverRef, closeContextMenu, closeExportPopover }) {
  useLayoutEffect(() => {
    const onKeyDown = (e) => {
      if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return
      if (exportPopoverRef.current) {
        e.preventDefault()
        e.stopPropagation()
        e.stopImmediatePropagation()
        closeExportPopover()
        return
      }
      if (contextMenuRef.current) {
        e.preventDefault()
        e.stopPropagation()
        e.stopImmediatePropagation()
        closeContextMenu()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [contextMenuRef, exportPopoverRef, closeContextMenu, closeExportPopover])
}

/**
 * Where a batch of images may land: the origin (drop point or viewport center),
 * the shapes to keep clear of, and (not for a drop) the visible area above the bottom toolbar.
 * Toolbar and paste adds avoid shapes already on the board; a drop goes where the
 * cursor is (it may be aimed at a frame), so only its own batch keeps apart.
 */
function imagePlacementContext(store, dropOrigin) {
  const center = store.getViewportCenter()
  const origin = { x: dropOrigin?.pageX ?? center.x, y: dropOrigin?.pageY ?? center.y }
  const obstacles = dropOrigin ? [] : obstacleRects(store.shapes)
  // A drop stays on the cursor; toolbar and paste adds stay in view, above the toolbar.
  const visibleArea = dropOrigin ? null : visibleBoardArea(store)
  return { origin, obstacles, visibleArea }
}

/** Find a clear spot for one image and reserve it so the next one keeps apart. */
function nextImageSpot(obstacles, size, origin, visibleArea) {
  const spot = findClearPlacement(obstacles, size, origin, { within: visibleArea || undefined })
  obstacles.push({ x: spot.x, y: spot.y, w: size.w, h: size.h })
  return spot
}

function isPdfFile(file) {
  if (!file) return false
  if (file.type === 'application/pdf') return true
  return /\.pdf$/i.test(file.name || '')
}


/** An editable text field or a text editor (TipTap), where the system text menu applies. */
function isNativeTextTarget(target) {
  const el = target?.nodeType === 1 ? target : target?.parentElement
  if (!el) return false
  if (el.isContentEditable) return true
  return Boolean(el.closest?.('textarea, input:not([type]), input[type="text"], input[type="search"], input[type="url"], input[type="email"]'))
}

export function hasAnyShape(shapes) {
  if (!shapes) return false
  for (const key in shapes) {
    if (Object.hasOwn(shapes, key)) return true
  }
  return false
}

export function syncDailyContentFlag({ userId, dateKey, shapes, prevHasContent, storage = globalThis.localStorage }) {
  const hasContent = hasAnyShape(shapes)
  if (hasContent === prevHasContent) return prevHasContent
  const contentKey = `a6:has-content:${userId}:${dateKey}`
  if (hasContent) storage?.setItem(contentKey, 'true')
  else storage?.removeItem(contentKey)
  return hasContent
}

export function NativeCanvasView({
  persistenceKey,
  tldrawCanvasId,
  userId,
  onEditorReady,
  onReadyChange,
  gridVisible = true,
  showPageTabs = false,
  _projectId,
  isDemo = false,
  onShapesChange,
  showToast = () => {},
  dailyLeafDate,
}) {
  const [contextMenu, setContextMenu] = useState(null) // { x, y } | null
  const [exportPopover, setExportPopover] = useState(null) // { x, y, selectedIds } | null
  const [coreIdeaModalOpen, setCoreIdeaModalOpen] = useState(false)
  const fileInputRef = useRef(null)
  const pdfFileInputRef = useRef(null)
  const transcriptFileInputRef = useRef(null)

  // Clear history on mount (fresh canvas session)
  useEffect(() => {
    history.clear()
    return () => {
      delete window.__NCE_EDITOR__
    }
  }, [])

  // Frames with a stack or grid layout keep their children laid out.
  useEffect(() => startLayoutController(useCanvasStore), [])

  // A6-585: note when the person changes something Em just edited.
  useEffect(() => startLessonWatch(useCanvasStore), [])

  // New items start from Settings → Canvas.
  useEffect(() => startCanvasDefaults(useCanvasStore), [])

  // Paste detection for meeting transcripts
  const handlePasteDetected = useCallback((text) => {
    const store = useCanvasStore.getState()
    const center = store.getViewportCenter()
    const _shapeId = store.addShape({
      type: 'document',
      x: center.x - 220,
      y: center.y - 300,
      w: 440,
      h: 600,
      props: { title: 'Pasted Transcript', content: text.slice(0, 120_000) },
    })
    showToast({
      title: 'Transcript detected',
      message: 'This looks like meeting notes.',
      variant: 'info',
      duration: 8000,
      action: {
        label: 'Break down meeting notes',
        onClick: () => {
          window.dispatchEvent(new CustomEvent('a6:em-send', {
            detail: { message: 'Break down the pasted meeting transcript on the canvas. Use the spatial layout.' },
          }))
        },
      },
    })
  }, [showToast])

  const pasteEnabled = !useCanvasStore((s) => s.editingId)
  useMeetingNotesPaste({ onDetected: handlePasteDetected, enabled: pasteEnabled })

  useEffect(() => {
    if (!tldrawCanvasId?.startsWith?.('daily-') || !userId) return undefined
    const dateKey = tldrawCanvasId.replace('daily-', '')
    let lastHasContent = null

    const updateContentStatus = (shapes = useCanvasStore.getState().shapes) => {
      lastHasContent = syncDailyContentFlag({
        userId,
        dateKey,
        shapes,
        prevHasContent: lastHasContent,
      })
    }

    updateContentStatus()
    return useCanvasStore.subscribe(state => state.shapes, updateContentStatus)
  }, [tldrawCanvasId, userId])

  // Context menu — read live state to avoid stale selectedIds
  const handleContextMenu = useCallback((e) => {
    // Right-click while writing belongs to the system text menu: spelling
    // suggestions, Look Up, Cut/Copy/Paste. The shape menu stays for shapes.
    if (isNativeTextTarget(e.target)) {
      setContextMenu(null)
      return
    }
    e.preventDefault()
    const st = useCanvasStore.getState()
    if (st.selectedIds.size > 0) {
      setContextMenu({ x: e.clientX, y: e.clientY, mode: 'shape' })
    } else {
      // Empty canvas right-click — compute page coords relative to the canvas viewport.
      const canvasEl = e.currentTarget.querySelector('.nce-root') || e.currentTarget
      const { pageX, pageY } = clientPointToPage(e.clientX, e.clientY, canvasEl, st.camera)
      setContextMenu({ x: e.clientX, y: e.clientY, pageX, pageY, mode: 'canvas' })
    }
  }, [])

  const closeContextMenu = useCallback(() => {
    setContextMenu(null)
    // Restore keyboard focus to canvas root after menu closes so shortcuts work immediately.
    requestAnimationFrame(() => {
      document.querySelector('.nce-root')?.focus({ preventScroll: true })
    })
  }, [])

  const handleShowExportPopover = useCallback((data) => {
    setExportPopover(data)
  }, [])

  const closeExportPopover = useCallback(() => {
    setExportPopover(null)
    requestAnimationFrame(() => {
      document.querySelector('.nce-root')?.focus({ preventScroll: true })
    })
  }, [])

  const contextMenuRef = useRef(contextMenu)
  const exportPopoverRef = useRef(exportPopover)
  contextMenuRef.current = contextMenu
  exportPopoverRef.current = exportPopover
  useOverlayEscape({ contextMenuRef, exportPopoverRef, closeContextMenu, closeExportPopover })

  // Dismiss context menu on click outside
  useEffect(() => {
    if (!contextMenu) return
    const dismiss = () => closeContextMenu()
    window.addEventListener('pointerdown', dismiss)
    return () => window.removeEventListener('pointerdown', dismiss)
  }, [contextMenu, closeContextMenu])

  // Dismiss export popover on click outside
  useEffect(() => {
    if (!exportPopover) return
    const dismiss = (e) => {
      if (e.target.closest?.('.nce-export-popover')) return
      closeExportPopover()
    }
    window.addEventListener('pointerdown', dismiss)
    return () => window.removeEventListener('pointerdown', dismiss)
  }, [exportPopover, closeExportPopover])

  /**
   * Shared image processing pipeline.
   * Places a local object-URL preview immediately, then upgrades to compressed
   * data URL + durable Blob URL without blanking the shape (ImageShape holds
   * the last decoded bitmap across src swaps).
   * @param {File[]} files — image files to process
   * @param {{ pageX: number, pageY: number } | null} dropOrigin — page-space drop point,
   *        or null to use viewport center (for toolbar picker)
   */
  const processImageFiles = useCallback(async (files, dropOrigin = null) => {
    if (!files.length) return
    const store = useCanvasStore.getState()
    const { origin, obstacles, visibleArea } = imagePlacementContext(store, dropOrigin)

    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      if (!isImageFile(file)) continue

      let previewUrl = null
      try {
        // HEIF needs a browser-decodable JPEG before createObjectURL paints.
        const previewSource = isHeifFile(file) ? await normalizeImageFile(file) : file
        previewUrl = URL.createObjectURL(previewSource)
        const dims = await getImageDimensions(previewUrl)
        const scale = Math.min(1, DEFAULT_IMAGE_PLACE_MAX / Math.max(dims.w, dims.h))
        const w = Math.round(dims.w * scale)
        const h = Math.round(dims.h * scale)
        const spot = nextImageSpot(obstacles, { w, h }, origin, visibleArea)
        const id = store.addShape({
          type: 'image',
          x: spot.x,
          y: spot.y,
          w, h,
          props: {
            src: previewUrl,
            alt: file.name,
            naturalW: dims.w,
            naturalH: dims.h,
          },
        })
        scheduleImageVisualSummary(id)

        const dataUrl = await compressAndConvertImage(file)
        if (!dataUrl) {
          // Keep the object-URL preview so the image remains visible.
          // Do not revoke — compress failed; blob: is the durable local copy.
          previewUrl = null
          continue
        }

        const live = useCanvasStore.getState().shapes[id]
        if (!live || live.type !== 'image') {
          URL.revokeObjectURL(previewUrl)
          previewUrl = null
          continue
        }

        // Decode data URL before swap so we never paint a blank frame.
        await new Promise((resolve) => {
          const img = new Image()
          img.onload = () => resolve()
          img.onerror = () => resolve()
          img.src = dataUrl
        })

        const still = useCanvasStore.getState().shapes[id]
        if (still?.type === 'image' && still.props?.src === previewUrl) {
          useCanvasStore.getState().updateShape(id, {
            props: { ...still.props, src: dataUrl },
          })
          scheduleImageVisualSummary(id)
        }
        // Revoke only after ImageShape has stopped painting the blob: preview.
        // Fixed short timers blank the shape under batch upload (HTTPS decode lag).
        const revokeLater = previewUrl
        previewUrl = null
        revokeObjectUrlWhenUnused(revokeLater, {
          getState: useCanvasStore.getState,
          shapeId: id,
          holdMs: 8_000,
        })

        uploadAndSwapImageSrc(useCanvasStore.getState, id, dataUrl, file.name, tldrawCanvasId)
          .catch((e) => console.warn('[ImageUpload] Upload failed:', e.message))
      } catch (e) {
        if (previewUrl) {
          try { URL.revokeObjectURL(previewUrl) } catch { /* ignore */ }
        }
        console.warn('[ImageUpload] Failed to process dropped image:', e?.message || e)
      }
    }
  }, [tldrawCanvasId])

  const processPdfFiles = useCallback(
    async (files, dropOrigin = null) => {
      const pdfs = files.filter(isPdfFile)
      if (!pdfs.length) return
      const store = useCanvasStore.getState()
      const center = store.getViewportCenter()
      const originX = dropOrigin?.pageX ?? center.x
      const originY = dropOrigin?.pageY ?? center.y
      const { runPdfImportToNativeCanvas } = await import('../utils/pdfImportNative')
      for (const file of pdfs) {
        await runPdfImportToNativeCanvas(file, {
          showToast,
          canvasId: tldrawCanvasId,
          isDemo,
          startPoint: { x: originX, y: originY },
          getState: () => useCanvasStore.getState(),
        })
      }
    },
    [showToast, tldrawCanvasId, isDemo]
  )

  // Image upload handler (toolbar button)
  const handleImageUpload = useCallback(() => {
    fileInputRef.current?.click()
  }, [])

  const handlePdfImportClick = useCallback(() => {
    pdfFileInputRef.current?.click()
  }, [])

  // File picker change — supports multiple files
  const handleFileChange = useCallback(async (e) => {
    const files = Array.from(e.target.files || [])
    e.target.value = ''
    await processImageFiles(files)
  }, [processImageFiles])

  const handlePdfFileChange = useCallback(
    async (e) => {
      const files = Array.from(e.target.files || [])
      e.target.value = ''
      await processPdfFiles(files)
    },
    [processPdfFiles]
  )

  // Image drop: check dataTransfer on each dragover (no enter/leave counter or overlay —
  // counters drift with nested children; OS file drags often skip dragend on window).
  const handleDragOver = useCallback((e) => {
    const items = Array.from(e.dataTransfer?.items || [])
    const hasImages = items.some((item) => item.kind === 'file' && item.type.startsWith('image/'))
    const hasPdf = items.some(
      (item) => item.kind === 'file' && item.type === 'application/pdf'
    )
    const hasTextFile = items.some((item) => item.kind === 'file' && (
      item.type.startsWith('text/') || item.type === 'application/json'
    ))
    // Safari does not expose MIME types during dragover — item.type is always ''.
    const hasSafariFile = items.some((item) => item.kind === 'file' && item.type === '')
    if (!hasImages && !hasPdf && !hasTextFile && !hasSafariFile) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  }, [])

  const processTranscriptFiles = useCallback(
    async (files, dropOrigin = null) => {
      const transcripts = files.filter(isTranscriptFile)
      if (!transcripts.length) return

      const store = useCanvasStore.getState()
      const center = store.getViewportCenter()
      const originX = dropOrigin?.pageX ?? center.x
      const originY = dropOrigin?.pageY ?? center.y

      for (const file of transcripts) {
        const result = await readTranscriptFile(file)
        if (result.error) {
          showToast({ title: 'Import failed', message: result.error, variant: 'error' })
          continue
        }
        const _shapeId = store.addShape({
          type: 'document',
          x: originX,
          y: originY,
          w: 440,
          h: 600,
          props: {
            title: importedDocumentTitle(result),
            content: importedDocumentContent({ ...result, text: result.text.slice(0, 120_000) }),
          },
        })
        if (isMarkdownImport(result)) {
          showToast({ title: 'Document imported', message: `${result.fileName} added to canvas.`, variant: 'info' })
          continue
        }
        showToast({
          title: 'Transcript imported',
          message: `${result.fileName} added to canvas.`,
          variant: 'info',
          duration: 8000,
          action: {
            label: 'Break down meeting notes',
            onClick: () => {
              window.dispatchEvent(new CustomEvent('a6:em-send', {
                detail: { message: `Break down the meeting transcript in the document "${result.fileName}" on the canvas. Use the spatial layout.` },
              }))
            },
          },
        })
      }
    },
    [showToast]
  )

  const handleTranscriptImportClick = useCallback(() => {
    transcriptFileInputRef.current?.click()
  }, [])

  const applyCoreIdea = useCallback(
    (text, { notifyEm = true } = {}) => {
      const trimmed = String(text || '').trim()
      if (!trimmed) return false
      writeStoredCoreIdea(persistenceKey, trimmed)
      const store = useCanvasStore.getState()
      const center = store.getViewportCenter()
      store.addShape({
        type: 'document',
        x: center.x - 220,
        y: center.y - 260,
        w: 440,
        h: 520,
        props: {
          title: 'Core idea',
          content: trimmed.slice(0, 120_000),
        },
        meta: { coreIdea: true },
      })
      setCoreIdeaModalOpen(false)
      if (notifyEm) {
        const emMessage = buildCoreIdeaEmPrompt()
        if (emMessage) {
          try {
            window.dispatchEvent(new CustomEvent(OPEN_EM_SIDEBAR_EVENT))
          } catch {
            /* ignore */
          }
          window.dispatchEvent(new CustomEvent('a6:em-send', { detail: { message: emMessage } }))
        }
      }
      showToast({
        title: 'Core idea imported',
        message: notifyEm
          ? 'Added to the canvas. Em has a message to save it and suggest next steps.'
          : 'Added to the canvas as the Core idea seed.',
        variant: 'success',
        duration: 6000,
      })
      return true
    },
    [persistenceKey, showToast]
  )

  const handleCoreIdeaConfirm = useCallback(
    (text) => {
      applyCoreIdea(text, { notifyEm: true })
    },
    [applyCoreIdea]
  )

  useEffect(() => {
    const onImport = (e) => {
      const detail = e?.detail && typeof e.detail === 'object' ? e.detail : {}
      const text = typeof detail.text === 'string' ? detail.text : ''
      if (text.trim()) {
        applyCoreIdea(text, { notifyEm: detail.notifyEm !== false })
        return
      }
      setCoreIdeaModalOpen(true)
    }
    window.addEventListener(IMPORT_CORE_IDEA_EVENT, onImport)
    return () => window.removeEventListener(IMPORT_CORE_IDEA_EVENT, onImport)
  }, [applyCoreIdea])

  const handleTranscriptFileChange = useCallback(async (e) => {
    const files = Array.from(e.target.files || [])
    e.target.value = ''
    if (files.length) await processTranscriptFiles(files)
  }, [processTranscriptFiles])

  const handleDrop = useCallback(
    async (e) => {
      e.preventDefault()
      e.stopPropagation()

      const all = Array.from(e.dataTransfer.files)
      const imageFiles = all.filter((f) => isImageFile(f))
      const pdfFiles = all.filter(isPdfFile)
      const transcriptFiles = all.filter(isTranscriptFile)

      const canvasEl = e.currentTarget.querySelector('.nce-root') || e.currentTarget
      const { camera } = useCanvasStore.getState()
      const { pageX, pageY } = clientPointToPage(e.clientX, e.clientY, canvasEl, camera)

      if (imageFiles.length) await processImageFiles(imageFiles, { pageX, pageY })
      if (pdfFiles.length) await processPdfFiles(pdfFiles, { pageX, pageY })
      if (transcriptFiles.length) await processTranscriptFiles(transcriptFiles, { pageX, pageY })
    },
    [processImageFiles, processPdfFiles, processTranscriptFiles]
  )

  const canvasScopeKey = `${userId || 'demo-user'}:${tldrawCanvasId || persistenceKey || 'unknown'}`

  return (
    <div
      className="nce-view"
      style={{ position: 'relative', width: '100%', height: '100%' }}
      onContextMenu={handleContextMenu}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {/* Page tabs (project canvases only) */}
      {showPageTabs && <NativePageTabBar />}

      {/* Core canvas */}
      <CanvasRoot
        key={`canvas-root:${canvasScopeKey}`}
        persistenceKey={persistenceKey}
        tldrawCanvasId={tldrawCanvasId}
        cloudCanvasId={tldrawCanvasId}
        userId={userId}
        gridVisible={gridVisible}
        onEditorReady={onEditorReady}
        onReadyChange={onReadyChange}
        onShapesChange={onShapesChange}
        isDemo={isDemo}
        dailyLeafDate={dailyLeafDate}
      />

      {/* Toolbar */}
      <NativeToolbar
        key={`native-toolbar:${canvasScopeKey}`}
        onImageUpload={handleImageUpload}
        onPdfImport={handlePdfImportClick}
        onTranscriptImport={handleTranscriptImportClick}
      />

      <CoreIdeaImportModal
        open={coreIdeaModalOpen}
        onClose={() => setCoreIdeaModalOpen(false)}
        onConfirm={handleCoreIdeaConfirm}
      />

      {/* Context menu */}
      {contextMenu && (
        <NativeContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          mode={contextMenu.mode}
          pageX={contextMenu.pageX}
          pageY={contextMenu.pageY}
          onClose={closeContextMenu}
          onShowExportPopover={handleShowExportPopover}
        />
      )}

      {/* Export popover */}
      {exportPopover && (
        <ExportPopover
          x={exportPopover.x}
          y={exportPopover.y}
          selectedIds={exportPopover.selectedIds}
          onClose={closeExportPopover}
        />
      )}

      {/* Hidden file input — multiple images supported */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,.heic,.heif,.hif"
        multiple
        style={{ display: 'none' }}
        onChange={handleFileChange}
      />
      <input
        ref={pdfFileInputRef}
        type="file"
        accept=".pdf,application/pdf"
        data-testid="native-pdf-input"
        style={{ display: 'none' }}
        onChange={handlePdfFileChange}
      />
      <input
        ref={transcriptFileInputRef}
        type="file"
        accept=".txt,.vtt,.json,.srt,.md"
        data-testid="native-transcript-input"
        style={{ display: 'none' }}
        onChange={handleTranscriptFileChange}
      />
    </div>
  )
}
