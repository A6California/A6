/**
 * @vitest-environment jsdom
 *
 * Unit tests for PortalShape activation (UX-49):
 * - Case-insensitive http(s) URL resolution & safe internal route validation
 * - Stationary mouse click activation (surviving .nce-root pointer capture)
 * - Drag-move suppression (dragged portal card does not activate)
 * - Keyboard Enter / Space activation
 */
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { transientKeys } from '../utils/transientKeys.js'
import { PortalShape, resolvePortalAction } from './PortalShape.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host = null
let root = null

function mountPortal(shape, initialPath = '/home') {
  host = document.createElement('div')
  document.body.appendChild(host)
  let currentPath = initialPath

  function LocationSpy() {
    currentPath = useLocation().pathname
    return null
  }

  root = createRoot(host)
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [initialPath] },
        createElement(LocationSpy),
        createElement(PortalShape, { shape }),
      ),
    )
  })

  return {
    el: host.querySelector('.nce-portal'),
    getPath: () => currentPath,
  }
}

beforeEach(() => {
  useCanvasStore.getState().reset()
  transientKeys.spacePan = false
  transientKeys.alt = false
})

afterEach(() => {
  if (root) {
    act(() => root.unmount())
    root = null
  }
  if (host) {
    host.remove()
    host = null
  }
  vi.restoreAllMocks()
})

describe('resolvePortalAction', () => {
  it('resolves http(s) URLs case-insensitively when type is url', () => {
    expect(resolvePortalAction('HTTPS://Example.com/docs', 'url')).toEqual({
      kind: 'external',
      url: 'HTTPS://Example.com/docs',
    })
    expect(resolvePortalAction('  Http://example.com  ', 'URL')).toEqual({
      kind: 'external',
      url: 'Http://example.com',
    })
  })

  it('resolves safe internal A6 routes and blocks unsafe schemes or protocol-relative URLs', () => {
    expect(resolvePortalAction('/project/design-sprint', 'project')).toEqual({
      kind: 'internal',
      path: '/project/design-sprint',
    })
    expect(resolvePortalAction('/canvas/2026-12-19', 'daily')).toEqual({
      kind: 'internal',
      path: '/canvas/2026-12-19',
    })
    expect(resolvePortalAction('javascript:alert(1)', 'url')).toBeNull()
    expect(resolvePortalAction('data:text/html,<h1>x</h1>', 'url')).toBeNull()
    expect(resolvePortalAction('//evil.example/phish', 'url')).toBeNull()
    expect(resolvePortalAction('https://evil.example', 'project')).toBeNull()
    expect(resolvePortalAction('   ', 'url')).toBeNull()
  })
})

describe('PortalShape interaction', () => {
  it('activates internal board route on stationary pointerdown + window pointerup without double firing on click', () => {
    const shape = {
      id: 'portal-1',
      type: 'portal',
      x: 100,
      y: 100,
      w: 220,
      h: 72,
      props: { label: 'Sprint Board', href: '/project/sprint', type: 'project' },
    }
    const { el, getPath } = mountPortal(shape)
    expect(getPath()).toBe('/home')

    act(() => {
      el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 120, clientY: 120 }))
      // Simulate .nce-root pointer capture: pointerup lands on window, not on `.nce-portal`.
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 121, clientY: 121 }))
    })
    expect(getPath()).toBe('/project/sprint')
  })

  it('opens external URLs once on stationary click even when synthetic click also fires', () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const shape = {
      id: 'portal-url',
      type: 'portal',
      x: 100,
      y: 100,
      w: 220,
      h: 72,
      props: { label: 'Docs', href: 'HTTPS://a6.example/guide', type: 'url' },
    }
    const { el } = mountPortal(shape)

    act(() => {
      el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 50, clientY: 50 }))
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 50, clientY: 50 }))
      el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(openSpy).toHaveBeenCalledWith('HTTPS://a6.example/guide', '_blank', 'noopener,noreferrer')
  })

  it('does not activate when dragged past the slop threshold or when shift-clicked', () => {
    const shape = {
      id: 'portal-drag',
      type: 'portal',
      x: 100,
      y: 100,
      w: 220,
      h: 72,
      props: { label: 'Sprint Board', href: '/project/sprint', type: 'project' },
    }
    const { el, getPath } = mountPortal(shape)

    act(() => {
      el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 100, clientY: 100 }))
      window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 120, clientY: 100 }))
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 120, clientY: 100 }))
      el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(getPath()).toBe('/home')

    act(() => {
      el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, shiftKey: true, clientX: 100, clientY: 100 }))
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, shiftKey: true, clientX: 100, clientY: 100 }))
    })
    expect(getPath()).toBe('/home')
  })

  it('does not swallow the next click after pointercancel', () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const shape = {
      id: 'portal-cancel',
      type: 'portal',
      x: 0,
      y: 0,
      w: 220,
      h: 72,
      props: { label: 'Site', href: 'https://a6.example', type: 'url' },
    }
    const { el } = mountPortal(shape)

    act(() => {
      el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }))
      window.dispatchEvent(new MouseEvent('pointercancel', { bubbles: true }))
    })
    expect(openSpy).not.toHaveBeenCalled()

    act(() => {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(openSpy).toHaveBeenCalledTimes(1)
  })

  it('activates on keyboard Enter and Space and ignores modified or repeated keys', () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const shape = {
      id: 'portal-kbd',
      type: 'portal',
      x: 0,
      y: 0,
      w: 220,
      h: 72,
      props: { label: 'External', href: 'https://a6.example/kbd', type: 'url' },
    }
    const { el } = mountPortal(shape)

    act(() => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true }))
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }))
    })
    expect(openSpy).not.toHaveBeenCalled()

    const enterEv = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    act(() => { el.dispatchEvent(enterEv) })
    expect(enterEv.defaultPrevented).toBe(true)
    expect(openSpy).toHaveBeenCalledTimes(1)

    const spaceEv = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    act(() => { el.dispatchEvent(spaceEv) })
    expect(spaceEv.defaultPrevented).toBe(true)
    expect(openSpy).toHaveBeenCalledTimes(2)
  })
})
