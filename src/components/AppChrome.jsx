import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { BookOpen, FolderOpen, PanelLeft, PanelRight, Settings2 } from 'lucide-react'
import { Tooltip } from './ui/Tooltip.jsx'
import { DictationPill } from './DictationPill.jsx'
import { useShell } from './ShellContext.js'
import { DEFAULT_HOME_TITLE, displayInboxTitle } from '../lib/home-board.js'
import { formatReadableDate, getShortMonthName, parseDateKey } from '../utils/dateUtils.js'
import { useToast } from '../contexts/ToastContext.jsx'
import { notesPane, useNotesPane } from '../services/notesPane.js'
import { WindowDragHoles } from './WindowDragHoles.jsx'
import { BugReportButton } from './BugReportPanel.jsx'
import { HeaderBoardTitle, renamableBoard } from './HeaderBoardTitle.jsx'
import { useBoardActivity } from '../hooks/useBoardActivity.js'
import { surfaceIdFromPath } from '../services/emBoardActivity.js'
import { useBoardsList } from '../services/boardsListStore.js'
import { EmVoiceChromeButton } from './EmVoiceDock.jsx'
import { modifierLabel, shiftLabel } from '../canvas-engine/shortcuts.js'
import { useVoiceModeEnabled } from '../hooks/useVoiceModeEnabled.js'

function SidebarToggleButton({ sidebarVisible, hasAttention, onToggle }) {
  const tip = sidebarVisible ? 'Hide sidebar' : (hasAttention ? 'Show sidebar · updates ready' : 'Show sidebar')
  const label = sidebarVisible ? 'Hide sidebar' : 'Show sidebar'
  const shortcut = `${shiftLabel()}${modifierLabel()}\\`
  return (
    <Tooltip content={tip} shortcut={shortcut} side="bottom">
      <button type="button" className="app-chrome__icon" data-testid="sidebar-toggle"
        aria-expanded={sidebarVisible} aria-controls="navigation-sidebar"
        aria-label={label} onClick={onToggle}>
        <PanelLeft size={16} strokeWidth={1.65} />
        {hasAttention && (
          <span className="app-chrome__icon-dot" data-testid="sidebar-toggle-dot" aria-hidden="true" />
        )}
      </button>
    </Tooltip>
  )
}

function AppChromeVoiceSlot({ voiceEnabled, surfaceId, pathname }) {
  if (!voiceEnabled) return null
  return <EmVoiceChromeButton surfaceId={surfaceId} canvasId={surfaceId} pathname={pathname} />
}

export function AppChrome({ sidebarVisible, onSidebarToggle }) {
  const { emOpen, setEmOpen, openSettings } = useShell()
  const notesOpen = useNotesPane((s) => s.open)
  const { pathname } = useLocation()
  const activity = useBoardActivity()
  const { boards } = useBoardsList()
  const { showToast } = useToast()
  const mod = modifierLabel()
  const voiceEnabled = useVoiceModeEnabled()
  const headerRef = useRef(null)
  const leftRef = useRef(null)
  const actionsRef = useRef(null)
  useEffect(() => {
    const root = document.documentElement.style
    const sync = () => {
      const actionsW = actionsRef.current ? Math.ceil(actionsRef.current.getBoundingClientRect().width) : 0
      const leftRect = leftRef.current?.getBoundingClientRect()
      const leftRight = leftRect ? Math.ceil(leftRect.right) : 0
      if (actionsW) root.setProperty('--app-chrome-actions-w', `${actionsW}px`)
      if (leftRight) root.setProperty('--app-chrome-left-w', `${leftRight}px`)
    }
    sync()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(sync)
    if (leftRef.current) ro.observe(leftRef.current)
    if (actionsRef.current) ro.observe(actionsRef.current)
    window.addEventListener('resize', sync)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', sync)
    }
  }, [pathname, sidebarVisible, notesOpen, emOpen])
  const daily = pathname.match(/^\/canvas\/(.+)$/)?.[1]
  const project = pathname.match(/^\/project\/(.+)$/)?.[1]
  const date = daily ? parseDateKey(daily) : null
  const onDesk = pathname === '/'
  const title = date ? `${date.month === 8 ? 'Sept' : getShortMonthName(date.month)} ${date.day}`
    : project ? boards.find((board) => board.id === project)?.title || 'Board'
      : onDesk ? DEFAULT_HOME_TITLE
        : displayInboxTitle(boards.find((board) => board.kind === 'home')?.title)

  // The board whose name the top bar can change: a project board, or the Inbox.
  const renamable = renamableBoard({ daily, project, onDesk })
  const boardSurface = surfaceIdFromPath(pathname)
  const sidebarHasAttention = !sidebarVisible && activity.hasOtherAttention(boardSurface)

  return (
    <header ref={headerRef} className="app-chrome" data-testid="app-chrome">
      <div className="app-chrome__drag-strip" data-testid="window-drag-strip" aria-hidden="true" />
      <div ref={leftRef} className="app-chrome__left">
        <SidebarToggleButton sidebarVisible={sidebarVisible} hasAttention={sidebarHasAttention} onToggle={onSidebarToggle} />
        <HeaderBoardTitle title={title} hint={daily ? formatReadableDate(daily) : title} board={renamable} />
      </div>
      <DictationPill />
      <div ref={actionsRef} className="app-chrome__actions">
        {window.a6Desktop?.openVault && (
          <Tooltip content="Open Vault in Finder" side="bottom">
            <button type="button" className="app-chrome__icon" aria-label="Open Vault in Finder"
              onClick={async () => {
                try { await window.a6Desktop.openVault() }
                catch { showToast({ title: 'Could not open the vault folder.', variant: 'error' }) }
              }}>
              <FolderOpen size={16} strokeWidth={1.65} />
            </button>
          </Tooltip>
        )}
        {!onDesk && (
          <>
            <Tooltip content={notesOpen ? 'Hide notes' : 'Show notes'} shortcut={`${mod}J`} side="bottom">
              <button type="button" className="app-chrome__pill" data-testid="notes-toggle" aria-expanded={notesOpen}
                aria-controls="notes-pane" aria-label={notesOpen ? 'Hide notes' : 'Show notes'} onClick={notesOpen ? notesPane.close : notesPane.toggle}>
                <BookOpen size={14} strokeWidth={1.75} className="app-chrome__pill-icon" aria-hidden="true" />
                <span>Notes</span>
              </button>
            </Tooltip>
            <span className="app-chrome__sep" aria-hidden="true" />
          </>
        )}
        <BugReportButton />
        <Tooltip content="Settings" shortcut={`${mod},`} side="bottom">
          <button type="button" className="app-chrome__icon" aria-label="Settings" data-testid="settings-toggle" onClick={openSettings}>
            <Settings2 size={16} strokeWidth={1.65} />
          </button>
        </Tooltip>
        <AppChromeVoiceSlot voiceEnabled={voiceEnabled} surfaceId={boardSurface} pathname={pathname} />
        {!onDesk && <Tooltip content={emOpen ? 'Hide Em' : 'Show Em'} shortcut={`${mod}/`} side="bottom">
          <button type="button" className="app-chrome__icon" data-testid="em-toggle" aria-expanded={emOpen}
            aria-controls="em-sidebar" aria-label={emOpen ? 'Hide Em' : 'Show Em'} onClick={() => setEmOpen((open) => !open)}>
            <PanelRight size={16} strokeWidth={1.65} />
          </button>
        </Tooltip>}
      </div>
      <WindowDragHoles headerRef={headerRef} />
    </header>
  )
}
