// @vitest-environment jsdom
/**
 * Links in a non-editing canvas document must open on a single click, without stealing
 * the press that selects and drags the shape.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  attachDocumentLinkActivation,
  findLinkAnchor,
  hrefFromPress,
  hrefFromTarget,
  isActivationClick,
  isLinkPress,
  isLinkTarget,
  pressTarget,
  safeHref,
} from './documentLinkActivation.js'

function mount(html) {
  const root = document.createElement('div')
  root.innerHTML = html
  document.body.appendChild(root)
  return root
}

/** PointerEvent is not implemented in jsdom; MouseEvent carries everything we read. */
function press(el, { x = 10, y = 10 } = {}) {
  el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: x, clientY: y }))
}

function click(el, { x = 10, y = 10 } = {}) {
  const e = new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y })
  el.dispatchEvent(e)
  return e
}

describe('findLinkAnchor', () => {
  it('finds the anchor a nested element sits inside', () => {
    const root = mount('<p><a href="https://a.example"><sup class="a6-cite">1</sup></a></p>')
    const sup = root.querySelector('sup')
    expect(findLinkAnchor(sup, root)).toBe(root.querySelector('a'))
  })

  it('climbs from a text node to its parent element', () => {
    const root = mount('<p><a href="https://a.example">source</a></p>')
    const text = root.querySelector('a').firstChild
    expect(text.nodeType).toBe(3)
    expect(findLinkAnchor(text, root)).toBe(root.querySelector('a'))
  })

  it('ignores anchors without an href, and non-anchor targets', () => {
    const root = mount('<p><a name="x">anchor</a><span>plain</span></p>')
    expect(findLinkAnchor(root.querySelector('a'), root)).toBeNull()
    expect(findLinkAnchor(root.querySelector('span'), root)).toBeNull()
  })

  it('hrefFromTarget returns a safe href from an anchor or its text', () => {
    const root = mount('<p><a href="https://a.example/x">source</a><span>plain</span></p>')
    expect(hrefFromTarget(root.querySelector('a'))).toBe('https://a.example/x')
    expect(hrefFromTarget(root.querySelector('a').firstChild)).toBe('https://a.example/x')
    expect(hrefFromTarget(root.querySelector('span'))).toBeNull()
  })

  it('isLinkTarget is true for anchors and their text, false otherwise', () => {
    const root = mount('<p><a href="https://a.example">source</a><span>plain</span></p>')
    expect(isLinkTarget(root.querySelector('a'))).toBe(true)
    expect(isLinkTarget(root.querySelector('a').firstChild)).toBe(true)
    expect(isLinkTarget(root.querySelector('span'))).toBe(false)
  })

  it('pressTarget falls back to the element under the cursor when target is not a link', () => {
    const root = mount('<p><a href="https://a.example/x">source</a><span>plain</span></p>')
    const a = root.querySelector('a')
    const span = root.querySelector('span')
    const fromPoint = vi.fn(() => a)
    document.elementFromPoint = fromPoint
    expect(isLinkPress({ target: span, clientX: 12, clientY: 18 })).toBe(true)
    expect(hrefFromPress({ target: span, clientX: 12, clientY: 18 })).toBe('https://a.example/x')
    fromPoint.mockClear()
    expect(pressTarget({ target: a, clientX: 12, clientY: 18 })).toBe(a)
    expect(fromPoint).not.toHaveBeenCalled()
  })

  it('isLinkPress is false when neither the target nor the point is a link', () => {
    const root = mount('<p><a href="https://a.example">source</a><span>plain</span></p>')
    document.elementFromPoint = vi.fn(() => root.querySelector('span'))
    expect(isLinkPress({ target: root.querySelector('p'), clientX: 4, clientY: 4 })).toBe(false)
    expect(hrefFromPress({ target: root.querySelector('p'), clientX: 4, clientY: 4 })).toBeNull()
  })

  it('ignores an anchor outside the given root', () => {
    const root = mount('<p>inside</p>')
    const outside = mount('<a href="https://b.example">out</a>').querySelector('a')
    expect(findLinkAnchor(outside, root)).toBeNull()
  })
})

describe('isActivationClick', () => {
  it('accepts a press and release within tolerance', () => {
    expect(isActivationClick({ x: 10, y: 10 }, { x: 12, y: 13 })).toBe(true)
  })

  it('rejects a drag', () => {
    expect(isActivationClick({ x: 10, y: 10 }, { x: 60, y: 10 })).toBe(false)
  })

  it('rejects when there was no press on a link', () => {
    expect(isActivationClick(null, { x: 10, y: 10 })).toBe(false)
  })
})

describe('safeHref', () => {
  const base = 'https://a-6.org/canvas/2026-07-30'
  const withHref = (href) => mount(`<a href="${href}">x</a>`).querySelector('a')

  it('passes http, https and mailto through', () => {
    expect(safeHref(withHref('https://x.example/a?b=1&c=2'), base)).toBe('https://x.example/a?b=1&c=2')
    expect(safeHref(withHref('http://x.example/'), base)).toBe('http://x.example/')
    expect(safeHref(withHref('mailto:hi@x.example'), base)).toBe('mailto:hi@x.example')
  })

  it('refuses javascript: — documents are editable, so hrefs are not trusted', () => {
    expect(safeHref(withHref('javascript:alert(1)'), base)).toBeNull()
  })

  it('refuses other exotic protocols', () => {
    expect(safeHref(withHref('data:text/html,<script>x</script>'), base)).toBeNull()
    expect(safeHref(withHref('file:///etc/passwd'), base)).toBeNull()
  })

  it('resolves a relative href against the app origin rather than treating it as external', () => {
    expect(safeHref(withHref('/settings'), base)).toBe('https://a-6.org/settings')
  })

  it('returns null for an empty or missing href', () => {
    expect(safeHref(withHref('   '), base)).toBeNull()
    expect(safeHref(null, base)).toBeNull()
  })
})

describe('attachDocumentLinkActivation', () => {
  let root
  let openLink
  let editing
  let detach

  beforeEach(() => {
    document.body.innerHTML = ''
    editing = false
    openLink = vi.fn()
    root = mount(
      '<div class="prose"><p>Body <a href="https://src.example/1">source</a> text.</p></div>'
    )
    detach = attachDocumentLinkActivation(root, { isEditing: () => editing, openLink })
  })

  const anchor = () => root.querySelector('a')

  it('opens the link on a single click', () => {
    press(anchor())
    click(anchor())
    expect(openLink).toHaveBeenCalledWith('https://src.example/1')
  })

  it('never lets the anchor navigate the canvas away', () => {
    press(anchor())
    expect(click(anchor()).defaultPrevented).toBe(true)
  })

  it('does not open when the pointer dragged between press and release', () => {
    press(anchor(), { x: 10, y: 10 })
    click(anchor(), { x: 90, y: 40 })
    expect(openLink).not.toHaveBeenCalled()
  })

  it('does not open when the press started off the link (drag ending over it)', () => {
    press(root.querySelector('p'))
    click(anchor())
    expect(openLink).not.toHaveBeenCalled()
  })

  it('places the caret instead of opening while editing', () => {
    editing = true
    press(anchor())
    click(anchor())
    expect(openLink).not.toHaveBeenCalled()
  })

  it('opens with ⌘/Ctrl-click while editing', () => {
    editing = true
    press(anchor())
    const e = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      clientX: 10,
      clientY: 10,
      metaKey: true,
    })
    anchor().dispatchEvent(e)
    expect(openLink).toHaveBeenCalledWith('https://src.example/1')
  })

  it('stops a double-click on a link from bubbling (so the shape does not enter edit)', () => {
    const seen = vi.fn()
    document.body.addEventListener('dblclick', seen)
    press(anchor())
    click(anchor())
    const dbl = new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
    anchor().dispatchEvent(dbl)
    expect(dbl.defaultPrevented).toBe(true)
    expect(seen).not.toHaveBeenCalled()
    document.body.removeEventListener('dblclick', seen)
  })

  it('reads editing state live, not at attach time', () => {
    editing = true
    press(anchor())
    click(anchor())
    editing = false
    press(anchor())
    click(anchor())
    expect(openLink).toHaveBeenCalledTimes(1)
  })

  it('lets the press through so the viewport can still select and drag the shape', () => {
    const seen = vi.fn()
    document.body.addEventListener('pointerdown', seen)
    press(anchor())
    expect(seen).toHaveBeenCalled()
    document.body.removeEventListener('pointerdown', seen)
  })

  it('leaves clicks on non-link prose alone', () => {
    const seen = vi.fn()
    document.body.addEventListener('click', seen)
    const p = root.querySelector('p')
    press(p)
    const e = click(p)
    expect(openLink).not.toHaveBeenCalled()
    expect(e.defaultPrevented).toBe(false)
    expect(seen).toHaveBeenCalled()
  })

  it('blocks the native link drag so grabbing a citation still moves the shape', () => {
    const e = new MouseEvent('dragstart', { bubbles: true, cancelable: true })
    anchor().dispatchEvent(e)
    expect(e.defaultPrevented).toBe(true)
  })

  it('stops listening after detach', () => {
    detach()
    press(anchor())
    click(anchor())
    expect(openLink).not.toHaveBeenCalled()
  })

  it('is a no-op on a missing root', () => {
    expect(() => attachDocumentLinkActivation(null)()).not.toThrow()
  })
})
