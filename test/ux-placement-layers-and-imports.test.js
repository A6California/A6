// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearSpotInView,
  obstacleRects,
  visibleBoardArea,
} from '../src/canvas-engine/utils/clearPlacement.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { postBoardView } from '../src/canvas-engine/core/boardView.js'
import { PageSurfaceLayer } from '../src/canvas-engine/rendering/PageSurfaceLayer.jsx'
import {
  ClusterHullLayer,
  HIGHLIGHT_REGIONS_EVENT,
} from '../src/canvas-engine/rendering/ClusterHullLayer.jsx'
import {
  convertSrtToVtt,
  isTranscriptFile,
  readTranscriptFile,
} from '../src/canvas-engine/utils/transcriptFileReader.js'
import {
  importedDocumentContent,
  importedDocumentTitle,
  isMarkdownImport,
} from '../src/canvas-engine/utils/markdownFileImport.js'
import { formatReadableDate } from '../src/utils/dateUtils.js'
import {
  applyCalendarDotsFromCanvases,
  syncCalendarDots,
} from '../src/utils/storage.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeMemoryStorage() {
  const map = new Map()
  return {
    map,
    api: {
      getItem: (key) => (map.has(key) ? map.get(key) : null),
      setItem: (key, value) => map.set(key, String(value)),
      removeItem: (key) => map.delete(key),
      clear: () => map.clear(),
      key: (index) => Array.from(map.keys())[index] ?? null,
      get length() {
        return map.size
      },
    },
  }
}

let mountedRoots = []

function renderComponent(element) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => {
    root.render(element)
  })
  mountedRoots.push({ root, host })
  return {
    host,
    rerender(nextElement) {
      act(() => {
        root.render(nextElement)
      })
    },
  }
}

afterEach(() => {
  for (const { root, host } of mountedRoots.splice(0)) {
    act(() => root.unmount())
    host.remove()
  }
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('UX-122: clearPlacement cross-page, hidden, and zoom-scaled insets', () => {
  it('filters obstacles by currentPageId and skips a6-hidden journals and collapsed mind-node descendants', () => {
    const shapes = {
      p1: { id: 'p1', type: 'note', pageId: 'page-1', x: 100, y: 100, w: 120, h: 80 },
      p2: { id: 'p2', type: 'note', pageId: 'page-2', x: 200, y: 200, w: 120, h: 80 },
      journal: { id: 'journal', type: 'document', pageId: 'a6-hidden', x: 0, y: 0, w: 400, h: 500 },
      mmRoot: {
        id: 'mmRoot',
        type: 'mindnode',
        pageId: 'page-2',
        x: 300,
        y: 300,
        w: 140,
        h: 40,
        meta: { mindmap: { mapId: 'm1', parentId: null, collapsed: true } },
      },
      mmChild: {
        id: 'mmChild',
        type: 'mindnode',
        pageId: 'page-2',
        x: 500,
        y: 300,
        w: 140,
        h: 40,
        meta: { mindmap: { mapId: 'm1', parentId: 'mmRoot', collapsed: false } },
      },
      mmGrandchild: {
        id: 'mmGrandchild',
        type: 'mindnode',
        pageId: 'page-2',
        x: 700,
        y: 300,
        w: 140,
        h: 40,
        meta: { mindmap: { mapId: 'm1', parentId: 'mmChild', collapsed: false } },
      },
    }

    const page2Rects = obstacleRects(shapes, 'page-2')
    expect(page2Rects).toEqual([
      { x: 200, y: 200, w: 120, h: 80 },
      { x: 300, y: 300, w: 140, h: 40 },
    ])

    const allVisibleRects = obstacleRects(shapes)
    expect(allVisibleRects).toEqual([
      { x: 100, y: 100, w: 120, h: 80 },
      { x: 200, y: 200, w: 120, h: 80 },
      { x: 300, y: 300, w: 140, h: 40 },
    ])
  })

  it('clearSpotInView ignores obstacles sitting on another page', () => {
    const store = {
      currentPageId: 'page-2',
      shapes: {
        otherPage: { id: 'otherPage', type: 'note', pageId: 'page-1', x: 400, y: 350, w: 200, h: 100 },
      },
      camera: { z: 1 },
      getViewport: () => ({ x: 0, y: 0, w: 1000, h: 800 }),
      getViewportCenter: () => ({ x: 500, y: 400 }),
    }
    expect(clearSpotInView(store, { w: 200, h: 100 })).toEqual({ x: 400, y: 350 })
  })

  it('visibleBoardArea scales every edge inset by zoom and never returns negative dimensions', () => {
    const zoomed = visibleBoardArea({
      camera: { z: 8 },
      getViewport: () => ({ x: 0, y: 0, w: 30, h: 25 }),
    })
    expect(zoomed).toEqual({ x: 2, y: 2, w: 26, h: 11 })

    const tiny = visibleBoardArea({
      camera: { z: 1 },
      getViewport: () => ({ x: 0, y: 0, w: 20, h: 80 }),
    })
    expect(tiny.w).toBeGreaterThanOrEqual(0)
    expect(tiny.h).toBeGreaterThanOrEqual(0)
  })
})

describe('UX-123: focusOnShape guards zero/missing dimensions and narrow viewports', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    useCanvasStore.getState().setCamera({ x: 0, y: 0, z: 1 })
  })

  it('frames zero-height, zero-width, and missing-dimension shapes with finite clamped zoom', () => {
    const root = document.createElement('div')
    root.className = 'nce-root'
    root.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0 })
    document.body.appendChild(root)

    const animateSpy = vi.spyOn(useCanvasStore.getState(), 'animateCameraTo').mockImplementation(() => {})
    const adapter = createCanvasAdapter(null)

    useCanvasStore.setState({
      shapes: {
        hLine: { id: 'hLine', type: 'line', pageId: 'page-1', x: 100, y: 200, w: 300, h: 0 },
        vLine: { id: 'vLine', type: 'line', pageId: 'page-1', x: 150, y: 100, w: 0, h: 200 },
        noDims: { id: 'noDims', type: 'note', pageId: 'page-1', x: 50, y: 75 },
      },
    })

    for (const id of ['hLine', 'vLine', 'noDims']) {
      animateSpy.mockClear()
      adapter.focusOnShape(id, { duration: 100 })
      expect(animateSpy).toHaveBeenCalledTimes(1)
      const [cam] = animateSpy.mock.calls[0]
      expect(Number.isFinite(cam.x)).toBe(true)
      expect(Number.isFinite(cam.y)).toBe(true)
      expect(Number.isFinite(cam.z)).toBe(true)
      expect(cam.z).toBeGreaterThanOrEqual(0.05)
      expect(cam.z).toBeLessThanOrEqual(8)
    }

    animateSpy.mockClear()
    adapter.focusOnShape('hLine', { duration: 100 })
    const [hCam] = animateSpy.mock.calls[0]
    expect(800 / 2 / hCam.z - hCam.x).toBeCloseTo(250, 3)
    expect(600 / 2 / hCam.z - hCam.y).toBeCloseTo(200, 3)
  })

  it('clamps narrow viewport padding so zoom stays finite and positive', () => {
    const root = document.createElement('div')
    root.className = 'nce-root'
    root.getBoundingClientRect = () => ({ left: 0, top: 0, right: 180, bottom: 180, width: 180, height: 180, x: 0, y: 0 })
    document.body.appendChild(root)

    const animateSpy = vi.spyOn(useCanvasStore.getState(), 'animateCameraTo').mockImplementation(() => {})
    useCanvasStore.setState({
      shapes: {
        dot: { id: 'dot', type: 'note', pageId: 'page-1', x: 10, y: 20, w: 1, h: 1 },
      },
    })

    createCanvasAdapter(null).focusOnShape('dot', { padding: 120 })
    expect(animateSpy).toHaveBeenCalledTimes(1)
    const [cam] = animateSpy.mock.calls[0]
    expect(Number.isFinite(cam.z)).toBe(true)
    expect(cam.z).toBeCloseTo(1, 5)
  })

  it('bails cleanly without calling animateCameraTo when zoom or coordinates are non-finite', () => {
    const root = document.createElement('div')
    root.className = 'nce-root'
    root.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0 })
    document.body.appendChild(root)

    const animateSpy = vi.spyOn(useCanvasStore.getState(), 'animateCameraTo').mockImplementation(() => {})
    useCanvasStore.setState({
      shapes: {
        card: { id: 'card', type: 'note', pageId: 'page-1', x: 10, y: 20, w: 100, h: 100 },
        bad: { id: 'bad', type: 'note', pageId: 'page-1', x: Number.NaN, y: 20, w: 100, h: 100 },
      },
    })

    const adapter = createCanvasAdapter(null)
    adapter.focusOnShape('card', { zoom: Number.NaN })
    adapter.focusOnShape('bad')
    expect(animateSpy).not.toHaveBeenCalled()
  })
})

describe('UX-124: postBoardView serializes writes and survives errors', () => {
  it('waits for the previous POST fetch to settle before starting the next one', async () => {
    const first = deferred()
    const events = []
    const fetchMock = vi.fn((_url, init) => {
      const payload = JSON.parse(init.body)
      events.push(`start:${payload.background}`)
      if (payload.background === 'dots') {
        return first.promise
      }
      events.push(`done:${payload.background}`)
      return Promise.resolve({ ok: true })
    })
    vi.stubGlobal('fetch', fetchMock)

    const p1 = postBoardView('daily-2026-10-01', { background: 'dots' })
    const p2 = postBoardView('daily-2026-10-01', { background: 'pages' })

    await Promise.resolve()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(events).toEqual(['start:dots'])

    first.resolve({ ok: true })
    expect(await p1).toBe(true)
    expect(await p2).toBe(true)
    expect(events).toEqual(['start:dots', 'start:pages', 'done:pages'])
  })

  it('keeps the write queue alive after a rejected or synchronously thrown fetch', async () => {
    let calls = 0
    const fetchMock = vi.fn(() => {
      calls += 1
      if (calls === 1) return Promise.reject(new Error('network down'))
      if (calls === 2) throw new Error('sync failure')
      return Promise.resolve({ ok: true })
    })
    vi.stubGlobal('fetch', fetchMock)

    const r1 = postBoardView('home', { background: 'dots' })
    const r2 = postBoardView('home', { background: 'page' })
    const r3 = postBoardView('home', { background: 'cells' })

    expect(await r1).toBe(false)
    expect(await r2).toBe(false)
    expect(await r3).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
})

describe('UX-125: PageSurfaceLayer labels, rx clamping, and stable keys', () => {
  it('hides page labels below MIN_ZOOM_FOR_LABELS (0.25) and shows them at or above it', () => {
    const view = renderComponent(createElement(PageSurfaceLayer, {
      camera: { x: 0, y: 0, z: 0.2 },
      viewportW: 1280,
      viewportH: 800,
      layout: 'pages',
    }))
    expect(view.host.querySelectorAll('.nce-page-surface__rect').length).toBeGreaterThan(0)
    expect(view.host.querySelectorAll('.nce-page-surface__label').length).toBe(0)

    view.rerender(createElement(PageSurfaceLayer, {
      camera: { x: 0, y: 0, z: 0.25 },
      viewportW: 1280,
      viewportH: 800,
      layout: 'pages',
    }))
    expect(view.host.querySelectorAll('.nce-page-surface__label').length).toBeGreaterThan(0)

    view.rerender(createElement(PageSurfaceLayer, {
      camera: { x: 0, y: 0, z: 1 },
      viewportW: 1280,
      viewportH: 800,
      layout: 'page',
    }))
    expect(view.host.querySelectorAll('.nce-page-surface__label').length).toBe(1)
  })

  it('clamps rect rx to a finite non-negative value within half of the smaller side', () => {
    for (const z of [-2, 0, Number.NaN, 0.001]) {
      const view = renderComponent(createElement(PageSurfaceLayer, {
        camera: { x: 0, y: 0, z },
        viewportW: 2000,
        viewportH: 2000,
        layout: 'page',
      }))
      const rect = view.host.querySelector('.nce-page-surface__rect')
      expect(rect).not.toBeNull()
      const rx = Number(rect.getAttribute('rx'))
      const width = Number(rect.getAttribute('width'))
      const height = Number(rect.getAttribute('height'))
      expect(Number.isFinite(rx)).toBe(true)
      expect(rx).toBeGreaterThanOrEqual(0)
      expect(rx).toBeLessThanOrEqual(Math.min(width, height) / 2 + 1e-9)
    }
  })

  it('keeps the same DOM <g> node for page 02 when page 01 pans out of view', () => {
    const view = renderComponent(createElement(PageSurfaceLayer, {
      camera: { x: 0, y: 0, z: 1 },
      viewportW: 2400,
      viewportH: 1400,
      layout: 'pages',
    }))
    const groupsBefore = Array.from(view.host.querySelectorAll('g'))
    const page02Before = groupsBefore.find((g) => g.textContent === '02')
    expect(page02Before).toBeDefined()

    // Pan left so page 01 (x=80..880) leaves viewport while page 02 (x=960..1760) remains visible.
    view.rerender(createElement(PageSurfaceLayer, {
      camera: { x: -900, y: 0, z: 1 },
      viewportW: 1400,
      viewportH: 1400,
      layout: 'pages',
    }))
    const groupsAfter = Array.from(view.host.querySelectorAll('g'))
    const page02After = groupsAfter.find((g) => g.textContent === '02')
    expect(page02After).toBe(page02Before)
  })
})

describe('UX-126: ClusterHullLayer page filtering and clearing on page switch', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    useCanvasStore.setState({
      currentPageId: 'page-1',
      camera: { x: 0, y: 0, z: 1 },
      shapes: {
        a: { id: 'a', type: 'note', pageId: 'page-1', x: 100, y: 120, w: 150, h: 100 },
        b: { id: 'b', type: 'note', pageId: 'page-2', x: 900, y: 800, w: 200, h: 200 },
        h: { id: 'h', type: 'document', pageId: 'a6-hidden', x: 1200, y: 1200, w: 300, h: 400 },
      },
    })
  })

  it('excludes off-page and a6-hidden shapes from hull bounds', () => {
    const view = renderComponent(createElement(ClusterHullLayer, { camera: { x: 0, y: 0, z: 1 } }))

    act(() => {
      window.dispatchEvent(new CustomEvent(HIGHLIGHT_REGIONS_EVENT, {
        detail: { regions: [{ id: 'r1', memberIds: ['a', 'b', 'h'], label: 'Group' }] },
      }))
    })
    const hull = view.host.querySelector('.nce-cluster-hull')
    expect(hull).not.toBeNull()
    expect(parseFloat(hull.style.left)).toBe(84)
    expect(parseFloat(hull.style.top)).toBe(104)
    expect(parseFloat(hull.style.width)).toBe(182)
    expect(parseFloat(hull.style.height)).toBe(132)

    act(() => {
      window.dispatchEvent(new CustomEvent(HIGHLIGHT_REGIONS_EVENT, {
        detail: { regions: [{ id: 'r2', memberIds: ['b'], label: 'Other page' }] },
      }))
    })
    expect(view.host.querySelector('.nce-cluster-hull')).toBeNull()
  })

  it('clears active hulls on currentPageId switch and does not resurrect them when switching back', () => {
    vi.useFakeTimers()
    const view = renderComponent(createElement(ClusterHullLayer, { camera: { x: 0, y: 0, z: 1 } }))

    act(() => {
      window.dispatchEvent(new CustomEvent(HIGHLIGHT_REGIONS_EVENT, {
        detail: { regions: [{ id: 'r1', memberIds: ['a'], label: 'Stay?' }], ttlMs: 10_000 },
      }))
    })
    expect(view.host.querySelector('.nce-cluster-hull')).not.toBeNull()

    act(() => {
      useCanvasStore.setState({ currentPageId: 'page-2' })
    })
    expect(view.host.querySelector('.nce-cluster-hull')).toBeNull()

    act(() => {
      useCanvasStore.setState({ currentPageId: 'page-1' })
    })
    expect(view.host.querySelector('.nce-cluster-hull')).toBeNull()
  })
})

describe('UX-127: transcriptFileReader .markdown support and SRT cue stripping', () => {
  it('accepts .markdown files with empty MIME type and normalizes format to md', async () => {
    const file = new File(['# Heading\n\nBody'], 'notes.markdown', { type: '' })
    expect(isTranscriptFile(file)).toBe(true)
    const result = await readTranscriptFile(file)
    expect(result).toEqual({
      text: '# Heading\n\nBody',
      fileName: 'notes.markdown',
      format: 'md',
    })
  })

  it('strips numeric cue indices only before timestamps and preserves spoken numbers', () => {
    const srt = [
      '1',
      '00:00:01,000 --> 00:00:03,000',
      '2026',
      '',
      '2',
      '00:00:04,500 --> 00:00:06,250',
      'The answer is:',
      '42',
    ].join('\r\n')
    const vtt = convertSrtToVtt(srt)
    expect(vtt).toBe([
      'WEBVTT',
      '',
      '00:00:01.000 --> 00:00:03.000',
      '2026',
      '',
      '00:00:04.500 --> 00:00:06.250',
      'The answer is:',
      '42',
    ].join('\n'))
  })
})

describe('UX-128: markdownFileImport balanced HTML comment stripping outside fences', () => {
  it('accepts format markdown and strips .markdown extension from title', () => {
    expect(isMarkdownImport({ format: 'markdown', text: 'hi', fileName: 'doc.markdown' })).toBe(true)
    expect(importedDocumentTitle({ format: 'markdown', text: 'hi', fileName: 'doc.markdown' })).toBe('doc')
  })

  it('preserves content after an unclosed <!-- and keeps comments inside fenced code blocks', () => {
    const raw = [
      '# Start',
      '',
      '<!-- real comment -->',
      '',
      'Before <!-- unclosed comment starts here',
      '',
      '## Must survive',
      '',
      '```html',
      '<!-- keep in backtick fence -->',
      '```',
      '',
      '~~~html',
      '<!-- keep in tilde fence -->',
      '~~~',
      '',
      'After fence.',
    ].join('\n')
    const html = importedDocumentContent({ format: 'md', fileName: 'notes.md', text: raw })
    expect(html).toContain('<h2>Must survive</h2>')
    expect(html).not.toContain('real comment')
    expect(html).toContain('&lt;!-- keep in backtick fence --&gt;')
    expect(html).toContain('&lt;!-- keep in tilde fence --&gt;')
    expect(html).toContain('After fence.')
  })

  it('does not swallow a fenced code block containing --> after an unclosed <!--', () => {
    const raw = [
      'Literal <!-- opener in prose',
      '',
      '```html',
      '<div>kept</div> <!-- closed in fence -->',
      '```',
      '',
      'Trailing paragraph.',
    ].join('\n')
    const html = importedDocumentContent({ format: 'md', fileName: 'fence.md', text: raw })
    expect(html).toContain('kept')
    expect(html).toContain('Trailing paragraph.')
  })

  it('closes CRLF-delimited fenced code blocks and strips balanced comments after them', () => {
    const raw = [
      '```html',
      '<!-- keep in crlf fence -->',
      '```',
      '',
      '<!-- strip after crlf fence -->',
      '',
      '## After CRLF fence',
    ].join('\r\n')
    const html = importedDocumentContent({ format: 'md', fileName: 'crlf.md', text: raw })
    expect(html).toContain('&lt;!-- keep in crlf fence --&gt;')
    expect(html).not.toContain('strip after crlf fence')
    expect(html).toContain('<h2>After CRLF fence</h2>')
  })
})

describe('UX-129: formatReadableDate rejects invalid and rolled-over dates', () => {
  it('formats valid calendar dates including leap days', () => {
    expect(formatReadableDate('2026-09-12')).toBe('12 September 2026')
    expect(formatReadableDate('2024-02-29')).toBe('29 February 2024')
  })

  it('returns raw input string for invalid or rolled-over dates', () => {
    expect(formatReadableDate('2026-13-40')).toBe('2026-13-40')
    expect(formatReadableDate('2026-02-31')).toBe('2026-02-31')
    expect(formatReadableDate('2026-02-29')).toBe('2026-02-29')
    expect(formatReadableDate('2026-00-10')).toBe('2026-00-10')
    expect(formatReadableDate('not-a-date')).toBe('not-a-date')
    expect(formatReadableDate('')).toBe('')
    expect(formatReadableDate(null)).toBe('')
    expect(formatReadableDate(undefined)).toBe('')
  })
})

describe('UX-130: calendar dot reconciliation', () => {
  it('removes stale dots for the user from authoritative lists while preserving other users and partial lists', () => {
    const storage = makeMemoryStorage()
    storage.map.set('a6:has-content:local:2026-10-08', 'true')
    storage.map.set('a6:has-content:local:2026-10-09', 'true')
    storage.map.set('a6:has-content:other:2026-10-09', 'true')
    storage.map.set('a6:session', '{"userId":"local"}')
    vi.stubGlobal('localStorage', storage.api)

    // Default (additive) and explicit partial list both keep existing local dots.
    expect(applyCalendarDotsFromCanvases('local', [{ canvasId: 'daily-2026-10-08' }])).toBe(0)
    expect(storage.map.get('a6:has-content:local:2026-10-09')).toBe('true')
    expect(applyCalendarDotsFromCanvases('local', [{ canvasId: 'daily-2026-10-08' }], { authoritative: false })).toBe(0)
    expect(storage.map.get('a6:has-content:local:2026-10-09')).toBe('true')

    // Explicit authoritative list removes stale local key and preserves other user / session.
    expect(applyCalendarDotsFromCanvases('local', [{ canvasId: 'daily-2026-10-08' }], { authoritative: true })).toBe(0)
    expect(storage.map.has('a6:has-content:local:2026-10-09')).toBe(false)
    expect(storage.map.get('a6:has-content:local:2026-10-08')).toBe('true')
    expect(storage.map.get('a6:has-content:other:2026-10-09')).toBe('true')
    expect(storage.map.get('a6:session')).toBe('{"userId":"local"}')

    // Non-array input does not wipe existing dots.
    expect(applyCalendarDotsFromCanvases('local', null)).toBe(0)
    expect(storage.map.get('a6:has-content:local:2026-10-08')).toBe('true')
  })

  it('syncCalendarDots dispatches projects-refresh when stale dots are removed even if none were added', async () => {
    const storage = makeMemoryStorage()
    storage.map.set('a6:has-content:local:2026-10-08', 'true')
    storage.map.set('a6:has-content:local:2026-10-09', 'true')
    vi.stubGlobal('localStorage', storage.api)
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ canvases: [{ canvasId: 'daily-2026-10-08' }] }),
    })))

    let refreshes = 0
    const onRefresh = () => { refreshes += 1 }
    window.addEventListener('projects-refresh', onRefresh)
    try {
      await syncCalendarDots('local')
      expect(storage.map.has('a6:has-content:local:2026-10-09')).toBe(false)
      expect(refreshes).toBe(1)
    } finally {
      window.removeEventListener('projects-refresh', onRefresh)
    }
  })
})
