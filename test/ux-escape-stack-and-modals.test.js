// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { clampExportPopoverPosition, EXPORT_POPOVER_FALLBACK_SIZE } from '../src/canvas-engine/export/ExportPopover.jsx'
import { clientPointToPage } from '../src/canvas-engine/NativeCanvasView.jsx'
import { resolveSidebarRenameAction } from '../src/components/PersistentSidebar.jsx'
import { shouldDismissSidebarOnEscape } from '../src/components/AppLayout.jsx'

afterEach(() => {
  document.body.innerHTML = ''
})

describe('clampExportPopoverPosition', () => {
  const vp = { w: 1280, h: 800 }

  it('keeps the trigger position when the popover fits in the viewport', () => {
    expect(clampExportPopoverPosition({ x: 300, y: 200 }, EXPORT_POPOVER_FALLBACK_SIZE, vp)).toEqual({
      left: 300,
      top: 200,
    })
  })

  it('clamps right edge using the 246px border-box width and 8px pad', () => {
    const pos = clampExportPopoverPosition({ x: 1220, y: 200 }, EXPORT_POPOVER_FALLBACK_SIZE, vp)
    expect(pos.left).toBe(1280 - 246 - 8)
    expect(pos.left + 246).toBeLessThanOrEqual(vp.w - 8)
  })

  it('clamps bottom edge with 8px pad', () => {
    const pos = clampExportPopoverPosition({ x: 200, y: 780 }, { w: 246, h: 180 }, vp)
    expect(pos.top).toBe(800 - 180 - 8)
    expect(pos.top + 180).toBeLessThanOrEqual(vp.h - 8)
  })

  it('clamps left and top edges to the minimum 8px pad', () => {
    expect(clampExportPopoverPosition({ x: -20, y: -10 }, { w: 246, h: 180 }, vp)).toEqual({
      left: 8,
      top: 8,
    })
  })

  it('uses a measured popover size when provided', () => {
    const pos = clampExportPopoverPosition({ x: 1200, y: 700 }, { w: 300, h: 210 }, vp)
    expect(pos).toEqual({ left: 972, top: 582 })
  })

  it('never returns negative coordinates on a viewport smaller than the popover', () => {
    const pos = clampExportPopoverPosition({ x: 100, y: 100 }, { w: 246, h: 180 }, { w: 200, h: 120 })
    expect(pos).toEqual({ left: 8, top: 8 })
  })

  it('falls back to default size when measured size is zero', () => {
    const pos = clampExportPopoverPosition({ x: 1250, y: 790 }, { w: 0, h: 0 }, vp)
    expect(pos).toEqual({ left: 1026, top: 612 })
  })
})

describe('clientPointToPage', () => {
  it('subtracts canvas rect offset before applying camera zoom and pan', () => {
    const canvasEl = {
      getBoundingClientRect: () => ({ left: 220, top: 44, width: 1060, height: 756 }),
    }
    const camera = { x: 100, y: -50, z: 2 }
    expect(clientPointToPage(500, 304, canvasEl, camera)).toEqual({
      pageX: (500 - 220) / 2 - 100,
      pageY: (304 - 44) / 2 - -50,
    })
  })
})

describe('resolveSidebarRenameAction', () => {
  it('saves empty blur on a newly created board as "New board" and clears editing without navigating', () => {
    expect(resolveSidebarRenameAction({
      action: 'blur',
      boardId: 'new-1',
      editingTitle: '   ',
      newlyCreatedId: 'new-1',
    })).toEqual({
      renameTo: 'New board',
      clearEditing: true,
      clearNewlyCreated: true,
      navigateToId: null,
    })
  })

  it('saves non-empty blur on a newly created board and navigates to it', () => {
    expect(resolveSidebarRenameAction({
      action: 'blur',
      boardId: 'new-1',
      editingTitle: ' Research ',
      newlyCreatedId: 'new-1',
    })).toEqual({
      renameTo: 'Research',
      clearEditing: true,
      clearNewlyCreated: true,
      navigateToId: 'new-1',
    })
  })

  it('saves empty Enter on a newly created board as "New board" and navigates to it', () => {
    expect(resolveSidebarRenameAction({
      action: 'submit',
      boardId: 'new-1',
      editingTitle: '',
      newlyCreatedId: 'new-1',
    })).toEqual({
      renameTo: 'New board',
      clearEditing: true,
      clearNewlyCreated: true,
      navigateToId: 'new-1',
    })
  })

  it('navigates to a newly created board when its initial rename is cancelled with Escape', () => {
    expect(resolveSidebarRenameAction({
      action: 'cancel',
      boardId: 'new-1',
      editingTitle: 'Draft',
      newlyCreatedId: 'new-1',
    })).toEqual({
      renameTo: null,
      clearEditing: true,
      clearNewlyCreated: true,
      navigateToId: 'new-1',
    })
  })

  it('never navigates or clears a stale newlyCreatedId when cancelling rename on another board', () => {
    expect(resolveSidebarRenameAction({
      action: 'cancel',
      boardId: 'existing-2',
      editingTitle: 'Other',
      newlyCreatedId: 'new-1',
    })).toEqual({
      renameTo: null,
      clearEditing: true,
      clearNewlyCreated: false,
      navigateToId: null,
    })
  })

  it('closes empty blur on an existing board without renaming', () => {
    expect(resolveSidebarRenameAction({
      action: 'blur',
      boardId: 'existing-2',
      editingTitle: '  ',
      newlyCreatedId: null,
    })).toEqual({
      renameTo: null,
      clearEditing: true,
      clearNewlyCreated: false,
      navigateToId: null,
    })
  })
})

describe('shouldDismissSidebarOnEscape', () => {
  const baseEvent = (overrides = {}) => ({
    key: 'Escape',
    defaultPrevented: false,
    target: document.body,
    ...overrides,
  })

  it('allows plain Escape when sidebar is visible and no overlay is open', () => {
    expect(shouldDismissSidebarOnEscape(baseEvent(), { isSidebarVisible: true, overlayOpen: false })).toBe(true)
  })

  it('blocks non-Escape, already prevented, hidden sidebar, or React overlay state', () => {
    expect(shouldDismissSidebarOnEscape(baseEvent({ key: 'Enter' }), { isSidebarVisible: true, overlayOpen: false })).toBe(false)
    expect(shouldDismissSidebarOnEscape(baseEvent({ defaultPrevented: true }), { isSidebarVisible: true, overlayOpen: false })).toBe(false)
    expect(shouldDismissSidebarOnEscape(baseEvent(), { isSidebarVisible: false, overlayOpen: false })).toBe(false)
    expect(shouldDismissSidebarOnEscape(baseEvent(), { isSidebarVisible: true, overlayOpen: true })).toBe(false)
  })

  it('blocks Escape when focus is inside an editable field', () => {
    const input = document.createElement('input')
    document.body.appendChild(input)
    expect(shouldDismissSidebarOnEscape(baseEvent({ target: input }), { isSidebarVisible: true, overlayOpen: false })).toBe(false)
  })

  it.each([
    ['dialog[open]', () => { const d = document.createElement('dialog'); d.setAttribute('open', ''); return d }],
    ['[data-testid="board-switcher"]', () => { const el = document.createElement('div'); el.setAttribute('data-testid', 'board-switcher'); return el }],
    ['.nce-context-menu', () => { const el = document.createElement('div'); el.className = 'nce-context-menu'; return el }],
    ['.nce-export-popover', () => { const el = document.createElement('div'); el.className = 'nce-export-popover'; return el }],
    ['.nce-toolbar-popover', () => { const el = document.createElement('div'); el.className = 'nce-toolbar-popover'; return el }],
    ['[data-testid="comment-card"]', () => { const el = document.createElement('div'); el.setAttribute('data-testid', 'comment-card'); return el }],
  ])('blocks Escape when %s is present in DOM', (_label, makeEl) => {
    document.body.appendChild(makeEl())
    expect(shouldDismissSidebarOnEscape(baseEvent(), { isSidebarVisible: true, overlayOpen: false })).toBe(false)
  })
})
