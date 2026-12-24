/**
 * Clean a drawn picture (SVG text) before it is set as markup in the page.
 *
 * The Home thumbnails are built by joining strings, and a board file can carry
 * a "colour" such as `#fff"><img onerror=…>` that breaks out of an attribute.
 * This reads the picture as XML, which runs nothing, keeps only drawing
 * elements and plain attributes, and writes it out again. A picture that is
 * not well-formed (the usual result of such a break-out) becomes no picture.
 */

const SVG_NS = 'http://www.w3.org/2000/svg'
// Drawing only. No foreignObject, style, script, a, animate or use: nothing that can run, link or load.
const ELEMENTS = new Set(['svg', 'g', 'defs', 'clipPath', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'text', 'tspan', 'image'])
const LOCAL_IMAGE_RE = /^(\/a6-asset\/|data:image\/(png|jpeg|webp|gif);|https?:\/\/)[^"'<>\s]*$/i
const LOCAL_REF_RE = /^url\(#[\w-]+\)$/

function keepAttribute(el, attr) {
  const name = attr.name.toLowerCase()
  if (name.startsWith('on') || name === 'style') return false
  if (name === 'href' || name === 'xlink:href') return el.localName === 'image' && LOCAL_IMAGE_RE.test(attr.value)
  if (/url\s*\(/i.test(attr.value)) return LOCAL_REF_RE.test(attr.value.trim())
  return true
}

function cleanElement(el) {
  for (const child of [...el.children]) {
    if (child.namespaceURI !== SVG_NS || !ELEMENTS.has(child.localName)) child.remove()
    else cleanElement(child)
  }
  for (const attr of [...el.attributes]) {
    if (!keepAttribute(el, attr)) el.removeAttributeNode(attr)
  }
}

/**
 * @param {string} svg picture markup
 * @returns {string} the cleaned markup, or '' when it cannot be read or there is no DOM to read it with
 */
export function inlineSafeSvg(svg) {
  if (!svg || typeof DOMParser === 'undefined' || typeof XMLSerializer === 'undefined') return ''
  let root
  try {
    root = new DOMParser().parseFromString(String(svg), 'image/svg+xml').documentElement
  } catch {
    return ''
  }
  if (!root || root.namespaceURI !== SVG_NS || root.localName !== 'svg') return ''
  cleanElement(root)
  return new XMLSerializer().serializeToString(root)
}
