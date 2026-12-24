import { useEffect, useState } from 'react'
import { isA6DesktopApp } from '../lib/desktop-shell.js'
import { dragHoleRects } from '../lib/drag-hole-rects.js'

const MENU = '[data-drag-hole]'

function readMenus() {
  return [...document.querySelectorAll(MENU)].map((el) => {
    const rect = el.getBoundingClientRect()
    return {
      id: el.getAttribute('data-drag-hole') || 'menu',
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
    }
  })
}

function sameHoles(a, b) {
  if (a.length !== b.length) return false
  return a.every((hole, i) => {
    const next = b[i]
    return hole.id === next.id
      && Math.abs(hole.left - next.left) < 0.5
      && Math.abs(hole.top - next.top) < 0.5
      && Math.abs(hole.width - next.width) < 0.5
      && Math.abs(hole.height - next.height) < 0.5
  })
}

function nodeTouchesDragHole(node) {
  if (!(node instanceof Element)) return false
  return node.matches(MENU) || Boolean(node.querySelector(MENU))
}

function mutationTouchesDragHole(mutations) {
  for (const mutation of mutations) {
    if (mutation.type === 'attributes' && mutation.attributeName === 'data-drag-hole') return true
    for (const node of mutation.addedNodes) {
      if (nodeTouchesDragHole(node)) return true
    }
    for (const node of mutation.removedNodes) {
      if (nodeTouchesDragHole(node)) return true
    }
  }
  return false
}

/**
 * One owner for every contextual menu that overlaps the desktop title row.
 * Menus opt in with data-drag-hole. This draws a no-drag rectangle inside the
 * header for each overlap, and removes it when the menu moves clear or closes.
 */
export function WindowDragHoles({ headerRef }) {
  const [holes, setHoles] = useState([])

  useEffect(() => {
    if (!isA6DesktopApp()) return undefined
    const header = headerRef.current
    if (!header) return undefined

    let frame = 0
    let alive = true

    const publish = () => {
      const box = header.getBoundingClientRect()
      const next = dragHoleRects(
        { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
        readMenus(),
      )
      setHoles((prev) => (sameHoles(prev, next) ? prev : next))
    }

    const schedule = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (alive) publish()
      })
    }

    const observedHoles = new Set()
    const attrObserver = new MutationObserver(schedule)
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null
    resizeObserver?.observe(header)
    if (header.parentElement) resizeObserver?.observe(header.parentElement)

    const syncHoleObservers = () => {
      const current = new Set(document.querySelectorAll(MENU))
      let changed = false
      for (const el of [...observedHoles]) {
        if (current.has(el)) continue
        resizeObserver?.unobserve(el)
        observedHoles.delete(el)
        changed = true
      }
      for (const el of current) {
        if (observedHoles.has(el)) continue
        resizeObserver?.observe(el)
        observedHoles.add(el)
        changed = true
      }
      if (!changed) return
      attrObserver.disconnect()
      for (const el of observedHoles) {
        attrObserver.observe(el, { attributes: true, attributeFilter: ['style', 'class'] })
      }
    }

    const bodyObserver = new MutationObserver((mutations) => {
      if (!mutationTouchesDragHole(mutations)) return
      syncHoleObservers()
      schedule()
    })
    bodyObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-drag-hole'],
    })
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    syncHoleObservers()
    schedule()

    return () => {
      alive = false
      bodyObserver.disconnect()
      attrObserver.disconnect()
      resizeObserver?.disconnect()
      observedHoles.clear()
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [headerRef])

  return holes.map((hole) => (
    <div
      key={hole.id}
      className="app-chrome__drag-hole"
      data-testid="window-drag-hole"
      style={{ left: hole.left, top: hole.top, width: hole.width, height: hole.height }}
    />
  ))
}
