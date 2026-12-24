import { BrowserRouter, Navigate, Route, Routes, useParams, useSearchParams } from 'react-router-dom'
import { useCallback, useEffect, useState } from 'react'
import { TooltipProvider } from '@radix-ui/react-tooltip'
import { ToastProvider, useToast } from './contexts/ToastContext.jsx'
import { NativeCanvasView } from './canvas-engine/NativeCanvasView.jsx'
import { useCanvasStore } from './canvas-engine/core/store.js'
import { applyFixtures } from './canvas-engine/bench/fixtures.js'
import { applyStressFixtures } from './canvas-engine/bench/stress.js'
import { installCanvasBenchDevHooks, isCanvasBenchTestMode } from './canvas-engine/bench/devHooks.js'
import { AppLayout } from './components/AppLayout.jsx'
import { EmPanel } from './components/MusePanel.jsx'
import { productProjectSlug } from './lib/canvas-id.js'
import { NotesPane } from './components/NotesPane.jsx'
import { useNotesPane } from './services/notesPane.js'
import { useShell } from './components/ShellContext.js'
import { HomeDesk } from './pages/HomeDesk.jsx'
import { startBoardLink } from './services/boardLink.js'
import { McpApprovalCard } from './components/McpApprovalCard.jsx'
import { setOpenBoard } from './services/emTurnBoard.js'

const LOCAL_USER = 'local'

function CanvasShell({
  persistenceKey,
  canvasId,
  isDemo = false,
  showPageTabs = false,
  emVariant = 'overlay',
  emDefaultOpen = false,
  onReadyChange,
  dailyLeafDate,
}) {
  const { showToast } = useToast()
  const shell = useShell()
  const [boardReady, setBoardReady] = useState(false)
  useEffect(() => {
    if (import.meta.env.VITE_A6_PACKAGED === '1') return undefined
    window.__canvasStore = () => useCanvasStore.getState()
    return () => { delete window.__canvasStore }
  }, [])
  useEffect(() => { setBoardReady(false) }, [canvasId])
  // Outside agents (MCP) can act on this board while it is open and ready.
  useEffect(() => (boardReady ? startBoardLink({ surfaceId: canvasId }) : undefined), [boardReady, canvasId])
  useEffect(() => {
    useNotesPane.setState({ board: boardReady ? canvasId : null })
    return () => useNotesPane.setState({ board: null })
  }, [boardReady, canvasId])
  const notesOpen = useNotesPane((s) => s.open)
  const notesSide = useNotesPane((s) => s.side)
  const notesPane = shell && notesOpen ? <NotesPane /> : null
  const handleReadyChange = useCallback((ready) => {
    setBoardReady(Boolean(ready))
    // Em's running turns edit only the board they started on (emTurnBoard.js).
    setOpenBoard(ready ? canvasId : null)
    onReadyChange?.(ready)
  }, [onReadyChange, canvasId])

  return (
    <div className="canvas-view" data-board-ready={boardReady ? 'true' : 'false'}>
      {notesSide === 'left' && notesPane}
      <NativeCanvasView
        persistenceKey={persistenceKey}
        tldrawCanvasId={canvasId}
        userId={LOCAL_USER}
        isDemo={isDemo}
        showPageTabs={showPageTabs}
        showToast={showToast}
        onReadyChange={handleReadyChange}
        dailyLeafDate={dailyLeafDate}
      />
      <McpApprovalCard surfaceId={canvasId} />
      {notesSide === 'right' && notesPane}
      <EmPanel
        canvasId={canvasId}
        surfaceId={canvasId}
        variant={emVariant}
        defaultOpen={emDefaultOpen}
        boardReady={boardReady}
      />
    </div>
  )
}

function ProductCanvas({ persistenceKey, canvasId, showPageTabs = false, dailyLeafDate }) {
  return (
    <CanvasShell
      persistenceKey={persistenceKey}
      canvasId={canvasId}
      showPageTabs={showPageTabs}
      emVariant="dock"
      dailyLeafDate={dailyLeafDate}
    />
  )
}

/** The board stored as Home (`canvases/home.json`); the window calls it Inbox. Home itself is the Desk at `/`. */
function InboxPage() {
  return <ProductCanvas persistenceKey="a6-home" canvasId="home" />
}

function DailyPage() {
  const { date } = useParams()
  return <ProductCanvas persistenceKey={`a6-daily-${date}`} canvasId={`daily-${date}`} dailyLeafDate={date} />
}

function ProjectPage() {
  const { id } = useParams()
  const slug = productProjectSlug(id)
  // Mount the tab bar so legacy multi-page boards keep an escape hatch.
  // NativePageTabBar hides itself on single-page boards (flag off).
  return <ProductCanvas persistenceKey={`a6-project-${slug}`} canvasId={`project-${slug}`} showPageTabs />
}

/** /settings/em or /settings/em.openrouterKey: open that page over Home. */
function SettingsRedirect() {
  const { target } = useParams()
  return <Navigate to="/" replace state={{ openSettings: target || true }} />
}

function BenchPage() {
  const [searchParams] = useSearchParams()
  const persist = searchParams.get('persist') === '1' || searchParams.get('cloud') === '1'
  const canvasId = searchParams.get('canvasId') || 'canvas-bench'
  const stress = Number(searchParams.get('stress') || 0)
  const testMode = isCanvasBenchTestMode(`?${searchParams.toString()}`)
  const skipFixtures = persist || testMode
  // Stress benches must not share IndexedDB with the default fixture board.
  // A 120ms timer used to lose to snapshot restore and leave ~19 leftover shapes.
  const persistenceKey = stress > 0 ? `a6-${canvasId}-stress-${stress}` : `a6-${canvasId}`

  const applyBenchFixtures = useCallback(() => {
    if (skipFixtures) return
    const store = useCanvasStore.getState()
    if (stress > 0) applyStressFixtures(store, stress)
    else applyFixtures(store)
  }, [skipFixtures, stress])

  // Apply fixtures once CanvasRoot finishes IndexedDB restore (right before
  // data-canvas-ready="true" commits). A fixed 120ms mount timer used to fire
  // after fast specs mutated the store and wipe their shapes mid-assertion.
  const handleReady = useCallback((ready) => {
    if (ready) applyBenchFixtures()
  }, [applyBenchFixtures])

  useEffect(() => {
    window.__resetCanvas = () => {
      const store = useCanvasStore.getState()
      store.reset()
      store.setCurrentTool('select')
      if (!skipFixtures) {
        setTimeout(() => applyBenchFixtures(), 50)
      }
    }
    window.__canvasStore = () => useCanvasStore.getState()
    window.__a6BenchStats = () => ({
      shapeCount: window.__a6ShapeCount ?? Object.keys(useCanvasStore.getState().shapes).length,
      visibleCount: window.__a6VisibleShapeCount ?? null,
    })
    const removeDevHooks = installCanvasBenchDevHooks()
    return () => {
      delete window.__resetCanvas
      delete window.__canvasStore
      delete window.__a6BenchStats
      removeDevHooks()
    }
  }, [skipFixtures, applyBenchFixtures])

  return (
    <CanvasShell
      persistenceKey={persistenceKey}
      canvasId={canvasId}
      isDemo={!persist}
      onReadyChange={handleReady}
    />
  )
}

export default function App() {
  return (
    <ToastProvider>
      <TooltipProvider delayDuration={400}>
        <BrowserRouter>
          <Routes>
            <Route element={<AppLayout />}>
              <Route path="/" element={<HomeDesk />} />
              <Route path="/home" element={<InboxPage />} />
              <Route path="/canvas/:date" element={<DailyPage />} />
              <Route path="/project/:id" element={<ProjectPage />} />
              <Route path="/settings" element={<Navigate to="/" replace state={{ openSettings: true }} />} />
              <Route path="/settings/:target" element={<SettingsRedirect />} />
            </Route>
            {import.meta.env.VITE_A6_PACKAGED !== '1' && <Route path="/canvas-bench" element={<BenchPage />} />}
          </Routes>
        </BrowserRouter>
      </TooltipProvider>
    </ToastProvider>
  )
}
