/**
 * A6 Canvas Engine — Page Tab Bar
 *
 * UX: each tab shows [name ▾] where the chevron opens a portal dropdown
 * with Rename and Delete. No inline × close button. Double-click on the
 * name is a fast-path for rename. + adds a page with an auto-name.
 */
import { useState, useCallback, useRef, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Edit2, Trash2 } from 'lucide-react'
import { useCanvasStore } from '../core/store'
import { shouldShowProjectPageTabs } from '../../config/featureFlags'

// ── Single tab ────────────────────────────────────────────────────────────────

const openPageMenuClosers = new Set()

function handlePageMenuEscape(event) {
  if (event.key !== 'Escape' || !openPageMenuClosers.size) return
  if (document.querySelector('dialog[open]')) return
  event.preventDefault()
  event.stopPropagation()
  event.stopImmediatePropagation()
  for (const close of [...openPageMenuClosers]) close()
}

if (typeof window !== 'undefined') {
  window.addEventListener('keydown', handlePageMenuEscape, true)
}

function usePageTabMenuEscape(menuOpen, chevronRef, setMenuOpen) {
  useEffect(() => {
    if (!menuOpen) return undefined
    const close = () => {
      setMenuOpen(false)
      chevronRef.current?.focus()
    }
    openPageMenuClosers.add(close)
    return () => openPageMenuClosers.delete(close)
  }, [menuOpen, chevronRef, setMenuOpen])
}

function PageTab({ page, isActive, onActivate, onRename, onDelete, canDelete }) {
  const [isRenaming, setIsRenaming] = useState(false)
  const [draft, setDraft]           = useState(page.name)
  const [menuOpen, setMenuOpen]     = useState(false)
  const [menuPos, setMenuPos]       = useState({ top: 0, left: 0 })
  const inputRef    = useRef(null)
  const chevronRef  = useRef(null)
  const menuRef     = useRef(null)

  usePageTabMenuEscape(menuOpen, chevronRef, setMenuOpen)

  // Focus input when rename starts
  useEffect(() => {
    if (isRenaming && inputRef.current) {
      inputRef.current.focus()
      inputRef.current.select()
    }
  }, [isRenaming])

  // Close menu on outside click
  useEffect(() => {
    if (!menuOpen) return
    const handler = (e) => {
      if (chevronRef.current?.contains(e.target)) return
      if (menuRef.current?.contains(e.target)) return
      setMenuOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [menuOpen])

  const commitRename = useCallback(() => {
    const name = draft.trim() || page.name
    onRename(page.id, name)
    setDraft(name)
    setIsRenaming(false)
  }, [draft, page.id, page.name, onRename])

  const openMenu = useCallback((e) => {
    e?.stopPropagation?.()
    const el = chevronRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const menuWidth = 140
    let left = rect.left
    if (left + menuWidth > window.innerWidth - 8) left = window.innerWidth - menuWidth - 8
    if (left < 8) left = 8
    setMenuPos({ top: rect.bottom + 4, left })
    setMenuOpen((v) => !v)
  }, [])

  const handleStartRename = useCallback(() => {
    setMenuOpen(false)
    setDraft(page.name)
    setIsRenaming(true)
  }, [page.name])

  const handleDelete = useCallback(() => {
    setMenuOpen(false)
    onDelete(page.id)
  }, [page.id, onDelete])

  return (
    <div
      className={`nce-page-tab${isActive ? ' nce-page-tab--active' : ''}`}
      onClick={() => !isRenaming && onActivate(page.id)}
    >
      {isRenaming ? (
        <input
          ref={inputRef}
          className="nce-page-tab__input"
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === 'Enter')  { e.preventDefault(); commitRename() }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setDraft(page.name); setIsRenaming(false) }
          }}
          onPointerDown={e => e.stopPropagation()}
          onClick={e => e.stopPropagation()}
        />
      ) : (
        <span
          className="nce-page-tab__name"
          style={{ pointerEvents: 'auto' }}
          onDoubleClick={(e) => { e.stopPropagation(); handleStartRename() }}
        >
          {page.name}
        </span>
      )}

      {/* Chevron — opens the dropdown menu */}
      {!isRenaming && (
        <button
          ref={chevronRef}
          type="button"
          className="nce-page-tab__chevron"
          onClick={openMenu}
          onDoubleClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              openMenu(e)
            }
          }}
          aria-label="Page options"
          aria-expanded={menuOpen}
          onPointerDown={e => e.stopPropagation()}
        >
          <ChevronDown size={10} strokeWidth={2} />
        </button>
      )}

      {/* Portal dropdown */}
      {menuOpen && createPortal(
        <div
          ref={menuRef}
          className="nce-page-tab__menu"
          role="menu"
          style={{ position: 'fixed', top: menuPos.top, left: menuPos.left, zIndex: 9100 }}
        >
          <button type="button" role="menuitem" className="nce-page-tab__menu-item" onClick={handleStartRename}>
            <Edit2 size={12} />
            <span>Rename</span>
          </button>
          {canDelete && (
            <button type="button" role="menuitem" className="nce-page-tab__menu-item nce-page-tab__menu-item--danger" onClick={handleDelete}>
              <Trash2 size={12} />
              <span>Delete</span>
            </button>
          )}
        </div>,
        document.body
      )}
    </div>
  )
}

// ── Tab bar ───────────────────────────────────────────────────────────────────

export function NativePageTabBar({ onAddPage }) {
  const pagesMap      = useCanvasStore(s => s.pages)
  const currentPageId = useCanvasStore(s => s.currentPageId)
  const setCurrentPage = useCanvasStore(s => s.setCurrentPage)
  const addPage        = useCanvasStore(s => s.addPage)
  const deletePage     = useCanvasStore(s => s.deletePage)
  const renamePage     = useCanvasStore(s => s.renamePage)

  const pages = Object.values(pagesMap).sort((a, b) => a.index - b.index)

  const handleAdd = useCallback(() => {
    const name  = `Page ${pages.length + 1}`
    const newId = addPage(name)
    setCurrentPage(newId)
    onAddPage?.(newId)
  }, [addPage, setCurrentPage, pages.length, onAddPage])

  const handleDelete = useCallback((pageId) => {
    if (pages.length <= 1) return
    const idx    = pages.findIndex(p => p.id === pageId)
    const nextId = pageId === currentPageId
      ? (idx === 0 ? pages[1].id : pages[idx - 1].id)
      : null
    if (nextId) setCurrentPage(nextId)
    deletePage(pageId)
  }, [pages, currentPageId, setCurrentPage, deletePage])

  // Flag off + single page → hide chrome. Multi-page boards keep full access (A6-253).
  if (!shouldShowProjectPageTabs(pages.length)) return null

  return (
    <div className="nce-page-tabs" style={{ pointerEvents: 'none' }}>
      <div className="nce-page-tabs__strip" data-drag-hole="page-tabs" style={{ pointerEvents: 'auto' }}>
        {pages.map(page => (
          <PageTab
            key={page.id}
            page={page}
            isActive={page.id === currentPageId}
            onActivate={setCurrentPage}
            onRename={renamePage}
            onDelete={handleDelete}
            canDelete={pages.length > 1}
          />
        ))}
        <button className="nce-page-tab__add" onClick={handleAdd} title="Add page">
          +
        </button>
      </div>
    </div>
  )
}
