/**
 * Single-click hyperlink activation for canvas documents.
 *
 * A document that is not in edit mode has `pointer-events: none` on its ProseMirror
 * subtree so that drag, marquee-select and double-click-to-edit all hit the shape shell
 * instead of the prose. That also made every hyperlink dead: you had to double-click into
 * the document first, which reads as clunky in a research report dense with citations.
 *
 * CSS re-enables hit testing on `a[href]` alone. This module decides whether a click on
 * one of those anchors is a genuine activation or just the tail of a shape drag, and opens
 * it in a new tab. Anchor `href`s are re-validated here even though the server sanitizes
 * report HTML — documents are editable, so a hand-pasted `javascript:` URL must not
 * become executable by being clicked.
 *
 * Double-click on a link opens it and must not also enter edit / word-select.
 * While editing, a plain click places the caret; ⌘/Ctrl-click still opens.
 */

/** Pointer travel, in CSS px, still counted as a click rather than a drag. */
export const LINK_DRAG_TOLERANCE_PX = 4

const OPENABLE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

/**
 * The anchor an event landed on, if it is inside `root`.
 * Text nodes are climbed to their parent element first — `closest` is element-only.
 */
export function findLinkAnchor(node, root) {
  if (!node || !root) return null
  const el = node.nodeType === 1 ? node : node.parentElement
  if (!el?.closest) return null
  const anchor = el.closest('a[href]')
  if (!anchor || !root.contains(anchor)) return null
  return anchor
}

/** True when the event landed on a hyperlink (no root required — for edit-gesture guards). */
export function isLinkTarget(node) {
  if (!node) return false
  const el = node.nodeType === 1 ? node : node.parentElement
  return Boolean(el?.closest?.('a[href]'))
}

/** Element under a client point — used when `event.target` is a capturing ancestor. */
export function elementAtClientPoint(clientX, clientY) {
  if (typeof document === 'undefined') return null
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null
  return document.elementFromPoint(clientX, clientY)
}

/**
 * The node a press actually hit: the event target if it is a link, otherwise
 * whatever sits under the cursor. Viewport pointer-capture makes `event.target`
 * the canvas root even when the user pressed an `<a>`.
 */
export function pressTarget(event) {
  if (isLinkTarget(event?.target)) return event.target
  return elementAtClientPoint(event?.clientX, event?.clientY)
}

/** Safe href for a press that landed on a link, or null. */
export function hrefFromTarget(node, base) {
  if (!node) return null
  const el = node.nodeType === 1 ? node : node.parentElement
  const anchor = el?.closest?.('a[href]')
  return anchor ? safeHref(anchor, base) : null
}

export function isLinkPress(event) {
  return isLinkTarget(pressTarget(event))
}

export function hrefFromPress(event, base) {
  return hrefFromTarget(pressTarget(event), base)
}

/** True when the pointer stayed put between press and release. */
export function isActivationClick(down, up, tolerance = LINK_DRAG_TOLERANCE_PX) {
  if (!down || !up) return false
  return Math.abs(up.x - down.x) <= tolerance && Math.abs(up.y - down.y) <= tolerance
}

/**
 * Absolute href for an anchor, or null when the protocol is not one we will open.
 * Anything relative resolves against the app origin, so a stray `/settings` cannot
 * masquerade as an external link.
 */
export function safeHref(anchor, base) {
  const raw = anchor?.getAttribute?.('href')?.trim()
  if (!raw) return null
  const origin = base || (typeof window !== 'undefined' ? window.location.href : undefined)
  try {
    const url = new URL(raw, origin)
    return OPENABLE_PROTOCOLS.has(url.protocol) ? url.href : null
  } catch {
    return null
  }
}

function openInNewTab(href) {
  if (typeof window === 'undefined') return
  window.open(href, '_blank', 'noopener,noreferrer')
}

/**
 * Wire link activation onto a document, note, or text shape's root element.
 *
 * @param {HTMLElement} root      element enclosing the prose (the shape wrapper)
 * @param {object}      options
 * @param {() => boolean} options.isEditing  read live — editing state changes under us
 * @param {(href: string) => void} [options.openLink]
 * @param {number} [options.tolerance]
 * @returns {() => void} cleanup
 */
export function attachDocumentLinkActivation(root, options = {}) {
  if (!root?.addEventListener) return () => {}
  const { isEditing, openLink = openInNewTab, tolerance = LINK_DRAG_TOLERANCE_PX } = options

  // Press point, recorded only when the press landed on an anchor. A press that starts
  // elsewhere and releases over a link is a drag, not a click.
  let down = null

  const onPointerDown = (e) => {
    down = findLinkAnchor(e.target, root) ? { x: e.clientX, y: e.clientY } : null
    // Deliberately not stopping propagation: the viewport's pointerdown is what selects
    // and drags the shape, and links must not opt out of that.
  }

  const onClick = (e) => {
    const anchor = findLinkAnchor(e.target, root)
    if (!anchor) return
    // A canvas must never navigate itself away, whatever we decide below.
    e.preventDefault()
    const editing = Boolean(isEditing?.())
    const modified = e.metaKey || e.ctrlKey
    // View mode: click opens. Edit mode: caret wins unless ⌘/Ctrl-click.
    if (editing && !modified) return
    if (!isActivationClick(down, { x: e.clientX, y: e.clientY }, tolerance)) return
    const href = safeHref(anchor)
    if (!href) return
    e.stopPropagation()
    openLink(href)
  }

  const onDblClick = (e) => {
    const anchor = findLinkAnchor(e.target, root)
    if (!anchor) return
    e.preventDefault()
    if (isEditing?.()) return
    // Two fast clicks on a link must not also trip double-click-to-edit / word-select.
    e.stopPropagation()
  }

  // Anchors are natively draggable; without this, grabbing a link starts an HTML5 drag
  // instead of moving the shape.
  const onDragStart = (e) => {
    if (findLinkAnchor(e.target, root)) e.preventDefault()
  }

  root.addEventListener('pointerdown', onPointerDown)
  root.addEventListener('click', onClick)
  root.addEventListener('dblclick', onDblClick)
  root.addEventListener('dragstart', onDragStart)

  return () => {
    root.removeEventListener('pointerdown', onPointerDown)
    root.removeEventListener('click', onClick)
    root.removeEventListener('dblclick', onDblClick)
    root.removeEventListener('dragstart', onDragStart)
  }
}
