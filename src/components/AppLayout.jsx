import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import { isA6DesktopApp, isDesktopShell } from '../lib/desktop-shell.js'
import { AppChrome } from './AppChrome.jsx'
import { BoardSwitcher } from './BoardSwitcher.jsx'
import { ShortcutHelp } from './ShortcutHelp.jsx'
import { PersistentSidebar } from './PersistentSidebar.jsx'
import { ShellContext } from './ShellContext.js'
import { SettingsModal } from './SettingsModal.jsx'
import { useWelcomeCard, WelcomeCard } from './WelcomeCard.jsx'
import { NuxTourSlot, useNuxTour, willAutoStartNux } from './NuxTour.jsx'
import { OpeningSplash } from './RomanFoldMark.jsx'
import { readSidebarWidth, SIDEBAR_WIDTH_KEY } from '../lib/sidebar-width.js'
import { CANVAS_FRAME_MOVED_EVENT } from '../lib/canvas-frame.js'
import { useJobArrivalShell } from '../hooks/useJobArrivalShell.js'
import { notesShortcut, notesPane, useNotesPane } from '../services/notesPane.js'
import { NARROW_PANE_BREAKPOINT, newlyOpenedPane, planNarrowPaneCollapse } from '../lib/narrow-pane-collapse.js'
import { isBackslashShortcut, isQuietMode, planQuietModeToggle } from '../lib/quiet-mode.js'
import { surfaceIdFromPath } from '../services/emBoardActivity.js'
import { registerAppNavigator } from '../services/appNavigator.js'
import { useVoiceModeEnabled } from '../hooks/useVoiceModeEnabled.js'
import {
  notifyVoiceLocationChanged,
  setVoiceShellControls,
  stopEmVoice,
  toggleEmVoice,
  toggleVoiceMute,
  useEmVoice,
} from '../services/emVoiceSession.js'
import { EmVoiceDock } from './EmVoiceDock.jsx'

const SIDEBAR_KEY = 'a6:nav-sheet'
const ESCAPE_BLOCKING_OVERLAYS = [
  'dialog[open]',
  '[data-testid="board-switcher"]',
  '.nce-context-menu',
  '.nce-export-popover',
  '.nce-toolbar-popover',
  '[data-testid="comment-card"]',
].join(', ')

export function shouldDismissSidebarOnEscape(event, { isSidebarVisible, overlayOpen }) {
  if (event.key !== 'Escape' || event.defaultPrevented || !isSidebarVisible) return false
  if (overlayOpen) return false
  if (event.target?.closest?.('input, textarea, [contenteditable="true"]')) return false
  if (typeof document !== 'undefined' && document.querySelector(ESCAPE_BLOCKING_OVERLAYS)) return false
  return true
}

const isNarrowWindow = () => typeof window !== 'undefined' && window.innerWidth < NARROW_PANE_BREAKPOINT

function useNarrowPaneAutoCollapse({ isSidebarVisible, setSidebarVisible, emOpen, setEmOpen }) {
  const notesOpen = useNotesPane((s) => s.open)
  const [narrow, setNarrow] = useState(isNarrowWindow)
  const prevRef = useRef({ sidebar: isSidebarVisible, em: emOpen, notes: notesOpen })
  const lastOpenedRef = useRef(null)

  useEffect(() => {
    const onResize = () => setNarrow(isNarrowWindow())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    const prev = prevRef.current
    const curr = { sidebar: isSidebarVisible, em: emOpen, notes: notesOpen }
    prevRef.current = curr
    const opened = newlyOpenedPane(prev, curr)
    if (opened) lastOpenedRef.current = opened
    if (!narrow) return
    const action = planNarrowPaneCollapse(prev, curr, lastOpenedRef.current)
    if (action.closeSidebar) setSidebarVisible(false)
    if (action.closeEm) setEmOpen(false)
    if (action.closeNotes) notesPane.close()
  }, [narrow, isSidebarVisible, setSidebarVisible, emOpen, setEmOpen, notesOpen])
}

function useQuietMode({ isSidebarVisible, setSidebarVisible, emOpen, setEmOpen, handleSidebarToggle }) {
  const notesOpen = useNotesPane((s) => s.open)
  const quietSavedRef = useRef(null)
  const panesRef = useRef({ sidebar: isSidebarVisible, em: emOpen })
  panesRef.current = { sidebar: isSidebarVisible, em: emOpen }
  const prevPanesRef = useRef({ sidebar: isSidebarVisible, em: emOpen, notes: notesOpen })

  useEffect(() => {
    const prev = prevPanesRef.current
    const curr = { sidebar: isSidebarVisible, em: emOpen, notes: notesOpen }
    prevPanesRef.current = curr
    if (newlyOpenedPane(prev, curr)) quietSavedRef.current = null
  }, [isSidebarVisible, emOpen, notesOpen])

  const toggleQuietMode = useCallback(() => {
    const notesState = useNotesPane.getState()
    const { next, saved } = planQuietModeToggle(
      { sidebar: panesRef.current.sidebar, em: panesRef.current.em, notes: notesState.open, notesTarget: notesState.target },
      quietSavedRef.current,
    )
    quietSavedRef.current = saved
    panesRef.current = { sidebar: next.sidebar, em: next.em }
    setSidebarVisible(next.sidebar)
    setEmOpen(next.em)
    if (next.notes) notesPane.open(next.notesTarget || 'journal')
    else if (notesState.open) notesPane.close()
  }, [setSidebarVisible, setEmOpen])

  useEffect(() => {
    const onKey = (event) => {
      if (event.repeat || !isBackslashShortcut(event)) return
      if (document.querySelector('dialog[open]')) return
      event.preventDefault()
      if (event.shiftKey) handleSidebarToggle()
      else toggleQuietMode()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [handleSidebarToggle, toggleQuietMode])

  return {
    quietMode: isQuietMode({ sidebar: isSidebarVisible, em: emOpen, notes: notesOpen }),
    toggleQuietMode,
  }
}

function handleVoiceHotkeys(event, boardSurface, pathname, voiceEnabled) {
  if (!voiceEnabled || event.repeat) return
  if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return
  const key = event.key.toLowerCase()
  if (key === 'e') {
    event.preventDefault()
    toggleEmVoice({ surfaceId: boardSurface || '', canvasId: boardSurface || '', pathname })
    return
  }
  if (key === 'm' && useEmVoice.getState().phase !== 'idle') {
    event.preventDefault()
    toggleVoiceMute()
  }
}

function useVoiceShellBridge({
  navigate,
  pathname,
  boardSurface,
  voiceEnabled,
  emOpen,
  setEmOpen,
  sidebarVisible,
  setSidebarVisible,
  openSettings,
  closeSettings,
  openSwitcher,
  closeSwitcher,
  settingsOpen,
}) {
  const stateRef = useRef({})
  stateRef.current = { pathname, surfaceId: boardSurface || '', emOpen, sidebarVisible, settingsOpen }

  useEffect(() => {
    const shell = {
      navigate,
      setEmOpen,
      setSidebarVisible,
      openSettings,
      closeSettings,
      openSwitcher,
      closeSwitcher,
      isEmOpen: () => stateRef.current.emOpen,
      getState: () => stateRef.current,
    }
    setVoiceShellControls(shell)
    registerAppNavigator(shell)
    return () => {
      setVoiceShellControls({})
      registerAppNavigator({})
    }
  }, [navigate, setEmOpen, setSidebarVisible, openSettings, closeSettings, openSwitcher, closeSwitcher])

  useEffect(() => {
    notifyVoiceLocationChanged({ pathname, surfaceId: boardSurface || '', canvasId: boardSurface || '' })
  }, [pathname, boardSurface])

  useEffect(() => {
    const onKey = (event) => handleVoiceHotkeys(event, boardSurface, pathname, voiceEnabled)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [boardSurface, pathname, voiceEnabled])

  useEffect(() => {
    if (!voiceEnabled && useEmVoice.getState().phase !== 'idle') {
      stopEmVoice()
    }
  }, [voiceEnabled])
}

function AppOverlays({
  pathname,
  settingsOpen,
  settingsTarget,
  closeSettings,
  switcherOpen,
  closeSwitcher,
  shortcutsOpen,
  closeShortcuts,
  welcomeCard,
  dismissWelcomeCard,
  nux,
}) {
  return (
    <>
      {settingsOpen && <SettingsModal onClose={closeSettings} target={settingsTarget} />}
      {switcherOpen && !settingsOpen && <BoardSwitcher onClose={closeSwitcher} />}
      {shortcutsOpen && !settingsOpen && !switcherOpen && <ShortcutHelp onClose={closeShortcuts} />}
      {welcomeCard && !settingsOpen && !switcherOpen && (
        <WelcomeCard
          mode={welcomeCard.mode}
          version={welcomeCard.version}
          previousVersion={welcomeCard.previousVersion}
          onDismiss={dismissWelcomeCard}
        />
      )}
      <NuxTourSlot
        active={nux.nuxActive}
        hidden={settingsOpen || switcherOpen || Boolean(welcomeCard)}
        stepIndex={nux.nuxStepIndex}
        onNext={nux.nextNuxStep}
        onPrev={nux.prevNuxStep}
        onJump={nux.goToNuxStep}
        onSkip={nux.finishNuxTour}
      />
      <OpeningSplash pathname={pathname} />
    </>
  )
}

export function AppLayout() {
  useEffect(() => {
    const update = (fullScreen) => document.documentElement.classList.toggle('is-a6-fullscreen', fullScreen)
    const unsubscribe = window.a6Desktop?.onFullScreenChange?.(update)
    return () => {
      unsubscribe?.()
      document.documentElement.classList.remove('is-a6-fullscreen')
    }
  }, [])
  const location = useLocation()
  const navigate = useNavigate()
  useJobArrivalShell()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTarget, setSettingsTarget] = useState(null)
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidth)
  useEffect(() => {
    try { localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth)) } catch { /* ignore */ }
  }, [sidebarWidth])
  const [emOpen, setEmOpen] = useState(() => {
    try { return localStorage.getItem('a6:muse-open') === 'true' } catch { return false }
  })
  // A page or setting id (src/settings/registry.js); click handlers pass an event, which means "last page".
  const openSettings = useCallback((target) => {
    setSettingsTarget(typeof target === 'string' ? target : null)
    setSettingsOpen(true)
  }, [])
  const closeSettings = useCallback(() => setSettingsOpen(false), [])
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const openSwitcher = useCallback(() => setSwitcherOpen(true), [])
  const closeSwitcher = useCallback(() => setSwitcherOpen(false), [])
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const closeShortcuts = useCallback(() => setShortcutsOpen(false), [])
  // `?` lists the keyboard shortcuts, unless a field or a dialog has the keys.
  useEffect(() => {
    const onQuestionMark = (event) => {
      if (event.key !== '?' || event.metaKey || event.ctrlKey || event.altKey) return
      if (document.querySelector('dialog[open]') || event.target.isContentEditable || event.target.closest?.('input, textarea, select')) return
      event.preventDefault()
      setShortcutsOpen(true)
    }
    window.addEventListener('keydown', onQuestionMark)
    return () => window.removeEventListener('keydown', onQuestionMark)
  }, [])
  const closeOverlays = useCallback(() => {
    setSettingsOpen(false)
    setSwitcherOpen(false)
  }, [])
  const hasPendingSettings = settingsOpen || Boolean(location.state?.openSettings)
  const nuxWillAutoStart = willAutoStartNux({
    pathname: location.pathname,
    settingsOpen: hasPendingSettings,
    switcherOpen,
  })
  const { welcomeCard, openWelcomeCard, dismissWelcomeCard } = useWelcomeCard({
    pathname: location.pathname,
    settingsOpen: hasPendingSettings || nuxWillAutoStart,
    switcherOpen,
    onManualOpen: closeOverlays,
  })
  useEffect(() => {
    try { localStorage.setItem('a6:muse-open', String(emOpen)) } catch { /* ignore */ }
  }, [emOpen])
  useEffect(() => {
    if (location.state?.openSettings) {
      openSettings(location.state.openSettings)
      navigate(location.pathname, { replace: true, state: null })
    }
  }, [location, navigate, openSettings])
  useEffect(() => {
    const onKey = (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === ',') {
        event.preventDefault()
        openSettings()
      }
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setSwitcherOpen((open) => !open)
      }
      const notesAction = notesShortcut(event)
      if (notesAction) {
        event.preventDefault()
        if (event.key === 'Escape') {
          event.stopPropagation()
          event.stopImmediatePropagation()
        }
        notesAction()
      }
    }
    const onOpenInNotes = (event) => notesPane.open(event.detail.id)
    window.addEventListener('keydown', onKey)
    window.addEventListener('a6:open-in-notes', onOpenInNotes)
    const unsubscribe = window.a6Desktop?.onOpenSettings(openSettings)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('a6:open-in-notes', onOpenInNotes)
      unsubscribe?.()
    }
  }, [openSettings])
  const [isSidebarVisible, setIsSidebarVisible] = useState(() => {
    if (typeof localStorage === 'undefined') return false
    try { return localStorage.getItem(SIDEBAR_KEY) === 'true' } catch { return false }
  })

  useEffect(() => {
    document.documentElement.classList.toggle('is-desktop-shell', isDesktopShell())
    document.documentElement.classList.toggle('is-a6-desktop', isA6DesktopApp())
    return () => {
      document.documentElement.classList.remove('is-desktop-shell', 'is-a6-desktop')
    }
  }, [])

  // Where the sidebar last put the content column's left edge. A window resize
  // can move it too (40vw cap, narrow layout); that refresh is not a sidebar move.
  const contentRef = useRef(null)
  const contentLeftRef = useRef(null)
  useEffect(() => {
    const onResize = () => { contentLeftRef.current = contentRef.current?.getBoundingClientRect().left ?? null }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  useLayoutEffect(() => {
    const left = contentRef.current?.getBoundingClientRect().left ?? null
    const prev = contentLeftRef.current
    contentLeftRef.current = left
    if (left == null || prev == null || left === prev) return
    window.dispatchEvent(new CustomEvent(CANVAS_FRAME_MOVED_EVENT, { detail: { dx: left - prev, dy: 0 } }))
  }, [isSidebarVisible, sidebarWidth])

  useEffect(() => {
    document.body.classList.toggle('sidebar-visible', isSidebarVisible)
    document.body.classList.toggle('sidebar-hidden', !isSidebarVisible)
    return () => {
      document.body.classList.remove('sidebar-visible', 'sidebar-hidden')
    }
  }, [isSidebarVisible])

  const setSidebarVisible = useCallback((nextOrFn) => {
    setIsSidebarVisible((prev) => {
      const next = typeof nextOrFn === 'function' ? nextOrFn(prev) : Boolean(nextOrFn)
      try { localStorage.setItem(SIDEBAR_KEY, String(next)) } catch { /* ignore */ }
      return next
    })
  }, [])
  useNarrowPaneAutoCollapse({ isSidebarVisible, setSidebarVisible, emOpen, setEmOpen })
  const nux = useNuxTour({
    pathname: location.pathname,
    navigate,
    settingsOpen: hasPendingSettings,
    switcherOpen,
    setSidebarVisible,
    setEmOpen,
    onManualOpen: closeOverlays,
  })

  const handleSidebarToggle = useCallback(() => {
    setSidebarVisible((prev) => !prev)
  }, [setSidebarVisible])
  const { quietMode, toggleQuietMode } = useQuietMode({ isSidebarVisible, setSidebarVisible, emOpen, setEmOpen, handleSidebarToggle })

  useEffect(() => {
    const onKey = (event) => {
      const overlayOpen = settingsOpen || switcherOpen || shortcutsOpen || Boolean(welcomeCard)
      if (!shouldDismissSidebarOnEscape(event, { isSidebarVisible, overlayOpen })) return
      setIsSidebarVisible(false)
      try { localStorage.setItem(SIDEBAR_KEY, 'false') } catch { /* ignore */ }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isSidebarVisible, settingsOpen, switcherOpen, shortcutsOpen, welcomeCard])

  const boardSurface = surfaceIdFromPath(location.pathname)
  const voiceEnabled = useVoiceModeEnabled()
  useVoiceShellBridge({
    navigate,
    pathname: location.pathname,
    boardSurface,
    voiceEnabled,
    emOpen,
    setEmOpen,
    sidebarVisible: isSidebarVisible,
    setSidebarVisible,
    openSettings,
    closeSettings,
    openSwitcher,
    closeSwitcher,
    settingsOpen,
  })

  return (
    <ShellContext.Provider value={{ emOpen, setEmOpen, setSidebarVisible, openSettings, settingsOpen, openSwitcher, openWelcomeCard, startNuxTour: nux.startNuxTour, quietMode, toggleQuietMode }}>
      <div className={`app-layout${isSidebarVisible ? ' app-layout--nav-open' : ''}`} style={{ '--persistent-sidebar-width': `${sidebarWidth}px` }}>
        <div className="app-layout__content" ref={contentRef}>
          <main className="app-layout__main">
            <Outlet />
          </main>
          <EmVoiceDock
            surfaceId={boardSurface}
            canvasId={boardSurface}
            pathname={location.pathname}
            emOpen={emOpen}
            setEmOpen={setEmOpen}
            openSettings={openSettings}
          />
        </div>
        <AppChrome
          sidebarVisible={isSidebarVisible}
          onSidebarToggle={handleSidebarToggle}
        />
        {isSidebarVisible && (
          <PersistentSidebar isVisible width={sidebarWidth} onWidthChange={setSidebarWidth} />
        )}
      </div>
      <AppOverlays
        pathname={location.pathname}
        settingsOpen={settingsOpen}
        settingsTarget={settingsTarget}
        closeSettings={closeSettings}
        switcherOpen={switcherOpen}
        closeSwitcher={closeSwitcher}
        shortcutsOpen={shortcutsOpen}
        closeShortcuts={closeShortcuts}
        welcomeCard={welcomeCard}
        dismissWelcomeCard={dismissWelcomeCard}
        nux={nux}
      />
    </ShellContext.Provider>
  )
}
