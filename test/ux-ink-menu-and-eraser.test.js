// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Pencil, Hand, MousePointer2, StickyNote, Square } from 'lucide-react'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import {
  DEFAULT_NATIVE_COLOR_PALETTE,
  updateStoredNativeColorPaletteSlot,
  writeStoredNativeColorPalette,
} from '../src/canvas-engine/utils/nativeColorPalette.js'
import { InkQuickMenu } from '../src/canvas-engine/rendering/InkQuickMenu.jsx'
import { LineShape } from '../src/canvas-engine/shapes/LineShape.jsx'
import { PointerToolMenu } from '../src/canvas-engine/rendering/PointerToolMenu.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function mount(element) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => {
    root.render(element)
  })
  return {
    host,
    rerender: (next) => {
      act(() => {
        root.render(next)
      })
    },
    unmount: () => {
      act(() => {
        root.unmount()
      })
      host.remove()
    },
  }
}

function firePointerDown(target) {
  const event = new MouseEvent('pointerdown', { bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

function fireKey(target, key) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

beforeEach(() => {
  window.localStorage.clear()
  writeStoredNativeColorPalette(DEFAULT_NATIVE_COLOR_PALETTE)
  useCanvasStore.getState().reset()
  useCanvasStore.getState().setCurrentTool('select')
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('UX-11: InkQuickMenu palette reactivity, black swatch match, and Escape', () => {
  it('highlights #1F1F1F swatch when draw tool uses default #1a1a1a color', () => {
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)
    expect(useCanvasStore.getState().toolStyles.draw.color).toBe('#1a1a1a')

    const view = mount(
      createElement(InkQuickMenu, {
        toolId: 'draw',
        anchorRef: { current: anchor },
        onSelectTool: vi.fn(),
        onClose: vi.fn(),
      }),
    )

    const blackSwatch = view.host.querySelector('button[aria-label="Color #1F1F1F"]')
    expect(blackSwatch).not.toBeNull()
    expect(blackSwatch.getAttribute('aria-pressed')).toBe('true')
    expect(blackSwatch.classList.contains('nce-ink-quick-menu__swatch--active')).toBe(true)
    view.unmount()
  })

  it('matches pen swatch color case-insensitively', () => {
    useCanvasStore.getState().setToolStyle('draw', { color: '#6e9ac9' })
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)

    const view = mount(
      createElement(InkQuickMenu, {
        toolId: 'draw',
        anchorRef: { current: anchor },
        onSelectTool: vi.fn(),
        onClose: vi.fn(),
      }),
    )

    const swatch = view.host.querySelector('button[aria-label="Color #6E9AC9"]')
    expect(swatch).not.toBeNull()
    expect(swatch.getAttribute('aria-pressed')).toBe('true')
    view.unmount()
  })

  it('updates swatches live when native color palette changes', () => {
    const anchor = document.createElement('button')
    document.body.appendChild(anchor)

    const view = mount(
      createElement(InkQuickMenu, {
        toolId: 'draw',
        anchorRef: { current: anchor },
        onSelectTool: vi.fn(),
        onClose: vi.fn(),
      }),
    )

    expect(view.host.querySelector('button[aria-label="Color #C8553D"]')).toBeNull()

    act(() => {
      updateStoredNativeColorPaletteSlot(2, '#C8553D')
    })

    expect(view.host.querySelector('button[aria-label="Color #C8553D"]')).not.toBeNull()
    view.unmount()
  })

  it('dismisses on Escape without wiping canvas selection and focuses anchor control', () => {
    const anchorWrap = document.createElement('div')
    const anchorBtn = document.createElement('button')
    anchorWrap.appendChild(anchorBtn)
    document.body.appendChild(anchorWrap)

    useCanvasStore.getState().addShape({
      id: 'n1',
      type: 'note',
      x: 10,
      y: 10,
      w: 120,
      h: 80,
      props: { content: 'Keep selected' },
    })
    useCanvasStore.getState().setSelection(['n1'])

    const onClose = vi.fn()
    const downstreamEscape = vi.fn(() => {
      useCanvasStore.getState().clearSelection()
    })

    const view = mount(
      createElement(InkQuickMenu, {
        toolId: 'draw',
        anchorRef: { current: anchorWrap },
        onSelectTool: vi.fn(),
        onClose,
      }),
    )
    // Register downstream listener after mount (mirrors CanvasRoot/other listeners)
    window.addEventListener('keydown', downstreamEscape)

    try {
      act(() => {
        fireKey(view.host.querySelector('[data-testid="native-toolbar-ink-menu-draw"]'), 'Escape')
      })
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(downstreamEscape).not.toHaveBeenCalled()
      expect(useCanvasStore.getState().selectedIds.has('n1')).toBe(true)
      expect(document.activeElement).toBe(anchorBtn)
    } finally {
      window.removeEventListener('keydown', downstreamEscape)
      view.unmount()
    }
  })
})

describe('UX-07 (line side): LineShape disables hit interception outside select tool', () => {
  const sampleLine = {
    id: 'line-1',
    type: 'line',
    x: 0,
    y: 0,
    w: 200,
    h: 10,
    props: {
      points: [{ x: 0, y: 5 }, { x: 200, y: 5 }],
      spline: 'line',
      color: '#2A2928',
      strokeWidth: 2,
      dash: 'solid',
    },
  }

  it('keeps hitOnly interactive in select mode', () => {
    const onBodyStart = vi.fn()
    const parentPointerDown = vi.fn()
    useCanvasStore.getState().setCurrentTool('select')

    const view = mount(
      createElement(
        'svg',
        { onPointerDown: parentPointerDown },
        createElement(LineShape, { shape: sampleLine, hitOnly: true, onBodyStart, zoom: 1 }),
      ),
    )

    const hitPath = view.host.querySelector('path[stroke="transparent"]')
    expect(hitPath).not.toBeNull()
    expect(hitPath.style.cursor).toBe('move')
    expect(hitPath.style.pointerEvents).toBe('stroke')

    act(() => {
      firePointerDown(hitPath)
    })
    expect(onBodyStart).toHaveBeenCalledTimes(1)
    expect(parentPointerDown).not.toHaveBeenCalled()
    view.unmount()
  })

  it('disables move cursor and pointer events on hitOnly for non-select tools', () => {
    const nonSelectTools = [
      'draw', 'highlight', 'eraser', 'hand', 'comment',
      'note', 'sticky', 'text', 'document', 'frame', 'arrow', 'line', 'primitive-rect',
    ]

    for (const tool of nonSelectTools) {
      const onBodyStart = vi.fn()
      const parentPointerDown = vi.fn()
      useCanvasStore.getState().setCurrentTool(tool)

      const view = mount(
        createElement(
          'svg',
          { onPointerDown: parentPointerDown },
          createElement(LineShape, { shape: sampleLine, hitOnly: true, onBodyStart, zoom: 1 }),
        ),
      )

      const hitPath = view.host.querySelector('path[stroke="transparent"]')
      expect(hitPath, `tool=${tool}`).not.toBeNull()
      expect(hitPath.style.pointerEvents, `tool=${tool}`).toBe('none')
      expect(hitPath.style.cursor, `tool=${tool}`).not.toBe('move')

      act(() => {
        firePointerDown(hitPath)
      })
      expect(onBodyStart, `tool=${tool}`).not.toHaveBeenCalled()
      expect(parentPointerDown, `tool=${tool}`).toHaveBeenCalledTimes(1)
      view.unmount()
    }
  })

  it('disables handlesOnly body and endpoint hit targets for draw/eraser/placement tools', () => {
    const onBodyStart = vi.fn()
    const onEndpointStart = vi.fn()

    useCanvasStore.getState().setCurrentTool('draw')
    const view = mount(
      createElement(
        'svg',
        null,
        createElement(LineShape, {
          shape: sampleLine,
          selected: true,
          handlesOnly: true,
          onBodyStart,
          onEndpointStart,
          zoom: 1,
        }),
      ),
    )

    const bodyPath = view.host.querySelector('path[stroke="transparent"]')
    const hitCircles = [...view.host.querySelectorAll('circle[fill="transparent"]')]
    expect(bodyPath.style.pointerEvents).toBe('none')
    expect(bodyPath.style.cursor).not.toBe('move')
    expect(hitCircles).toHaveLength(2)
    for (const c of hitCircles) {
      expect(c.style.pointerEvents).toBe('none')
      expect(c.style.cursor).not.toBe('crosshair')
    }

    act(() => {
      firePointerDown(bodyPath)
      firePointerDown(hitCircles[0])
      firePointerDown(hitCircles[1])
    })
    expect(onBodyStart).not.toHaveBeenCalled()
    expect(onEndpointStart).not.toHaveBeenCalled()

    // Re-enabled when returning to select
    act(() => {
      useCanvasStore.getState().setCurrentTool('select')
    })
    expect(bodyPath.style.pointerEvents).toBe('stroke')
    expect(hitCircles[0].style.pointerEvents).toBe('all')
    act(() => {
      firePointerDown(bodyPath)
      firePointerDown(hitCircles[0])
    })
    expect(onBodyStart).toHaveBeenCalledTimes(1)
    expect(onEndpointStart).toHaveBeenCalledTimes(1)
    view.unmount()
  })
})

describe('UX-97 (menu side): PointerToolMenu initial focus and focus restoration', () => {
  const pointerTools = [
    { id: 'select', icon: MousePointer2, label: 'Pointer', shortcut: 'V' },
    { id: 'hand', icon: Hand, label: 'Hand', shortcut: 'H' },
  ]
  const markTools = [
    { id: 'note', icon: Square, label: 'Card', shortcut: 'N' },
    { id: 'sticky', icon: StickyNote, label: 'Sticky', shortcut: 'S' },
    { id: 'draw', icon: Pencil, label: 'Pen', shortcut: 'D' },
  ]

  it('moves focus to the first item when opened from another tool group (activeId=null) and supports Arrow keys', () => {
    const anchor = document.createElement('div')
    const chevron = document.createElement('button')
    anchor.appendChild(chevron)
    document.body.appendChild(anchor)
    chevron.focus()

    const view = mount(
      createElement(PointerToolMenu, {
        tools: markTools,
        activeId: null,
        anchorRef: { current: anchor },
        onPick: vi.fn(),
        onClose: vi.fn(),
        testIdPrefix: 'marks-menu',
      }),
    )

    const noteBtn = view.host.querySelector('[data-testid="marks-menu-note"]')
    const stickyBtn = view.host.querySelector('[data-testid="marks-menu-sticky"]')
    expect(document.activeElement).toBe(noteBtn)

    act(() => {
      fireKey(noteBtn, 'ArrowDown')
    })
    expect(document.activeElement).toBe(stickyBtn)

    act(() => {
      fireKey(stickyBtn, 'ArrowUp')
    })
    expect(document.activeElement).toBe(noteBtn)
    view.unmount()
  })

  it('moves focus to active item when activeId matches', () => {
    const anchor = document.createElement('div')
    document.body.appendChild(anchor)

    const view = mount(
      createElement(PointerToolMenu, {
        tools: pointerTools,
        activeId: 'hand',
        anchorRef: { current: anchor },
        onPick: vi.fn(),
        onClose: vi.fn(),
      }),
    )

    expect(document.activeElement).toBe(view.host.querySelector('[data-testid="native-toolbar-pointer-menu-hand"]'))
    view.unmount()
  })

  it('restores focus to opener button on Enter and Space keyboard picks', () => {
    for (const key of ['Enter', ' ']) {
      const anchor = document.createElement('div')
      const mainBtn = document.createElement('button')
      const chevronBtn = document.createElement('button')
      anchor.append(mainBtn, chevronBtn)
      document.body.appendChild(anchor)
      chevronBtn.focus()

      let view
      const onPick = vi.fn(() => {
        view.unmount()
      })

      view = mount(
        createElement(PointerToolMenu, {
          tools: pointerTools,
          activeId: null,
          anchorRef: { current: anchor },
          onPick,
          onClose: vi.fn(),
        }),
      )

      const firstItem = view.host.querySelector('[data-testid="native-toolbar-pointer-menu-select"]')
      expect(document.activeElement).toBe(firstItem)

      act(() => {
        fireKey(firstItem, key)
      })
      expect(onPick).toHaveBeenCalledWith('select')
      expect(document.activeElement).toBe(chevronBtn)
      expect(document.activeElement).not.toBe(document.body)
      anchor.remove()
    }
  })

  it('closes on Escape without propagating to selection clear and restores focus to opener button', () => {
    const anchor = document.createElement('div')
    const mainBtn = document.createElement('button')
    const chevronBtn = document.createElement('button')
    anchor.append(mainBtn, chevronBtn)
    document.body.appendChild(anchor)
    chevronBtn.focus()

    let view
    const onClose = vi.fn(() => {
      view.unmount()
    })
    const downstreamEscape = vi.fn()

    view = mount(
      createElement(PointerToolMenu, {
        tools: pointerTools,
        activeId: 'select',
        anchorRef: { current: anchor },
        onPick: vi.fn(),
        onClose,
      }),
    )
    window.addEventListener('keydown', downstreamEscape)

    try {
      act(() => {
        fireKey(document.activeElement, 'Escape')
      })
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(downstreamEscape).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(chevronBtn)
      expect(document.activeElement).not.toBe(document.body)
    } finally {
      window.removeEventListener('keydown', downstreamEscape)
      anchor.remove()
    }
  })
})
