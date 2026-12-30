/**
 * A6 board viewer: a read-only view of one board, for a page that is not the app.
 *
 *   import { mountViewer } from './a6-viewer.js'   // plus a6-viewer.css
 *   const viewer = mountViewer(element, { document, resolveAssetSrc })
 *   viewer.unmount()
 *
 * `document` is a board as the vault stores it: `{ version, shapes, pages,
 * currentPageId }`. `resolveAssetSrc(src, shape)` maps an image address the
 * host knows (a vault `a6-asset://{sha256}`) to one a browser can load; an
 * unmapped vault address draws as a missing image.
 *
 * The viewer makes no request of its own and saves nothing: it never imports
 * the engine's CanvasRoot, persistence or comments. The canvas store is one
 * per bundle, so one viewer shows at a time: a second mountViewer replaces
 * the first.
 */
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/inter/400.css'
import '@fontsource/inter/400-italic.css'
import '@fontsource/inter/500.css'
import '@fontsource/inter/500-italic.css'
import '@fontsource/inter/600.css'
import '@fontsource/inter/600-italic.css'
import '@fontsource/inter/700.css'
import '@fontsource/inter/700-italic.css'
import '../styles/tokens.css'
import '../canvas-engine/canvas-engine.css'
import '../canvas-engine/canvas-chrome.css'
import './viewer.css'
import { useCanvasStore } from '../canvas-engine/core/store'
import { history } from '../canvas-engine/core/history'
import { BoardViewer } from './BoardViewer.jsx'
import { prepareViewerSnapshot } from './viewerDocument'

let active = null

function showBoard(snapshot) {
  const store = useCanvasStore.getState()
  store.reset()
  store.loadSnapshot(snapshot)
  // The engine's own switch: cards that check it (diagrams, frame and shape labels) stay shut.
  useCanvasStore.setState({ readonly: true })
  history.clear()
}

function clearBoard() {
  useCanvasStore.getState().reset()
  useCanvasStore.setState({ readonly: false })
  history.clear()
}

/**
 * @param {HTMLElement} element   an element with a size; the viewer fills it
 * @param {{ document: object, resolveAssetSrc?: (src: string, shape: object) => string | null | undefined }} options
 * @returns {{ unmount: () => void }}
 */
export function mountViewer(element, { document: boardDocument, resolveAssetSrc } = {}) {
  if (!element || typeof element.appendChild !== 'function') throw new TypeError('mountViewer needs an element to draw in')
  const snapshot = prepareViewerSnapshot(boardDocument, resolveAssetSrc)
  active?.unmount()
  showBoard(snapshot)

  const container = element.ownerDocument.createElement('div')
  container.className = 'a6-viewer-host'
  element.appendChild(container)
  const root = createRoot(container)
  root.render(createElement(BoardViewer))

  const viewer = {
    unmount() {
      if (active !== viewer) return
      active = null
      root.unmount()
      container.remove()
      clearBoard()
    },
  }
  active = viewer
  return viewer
}
