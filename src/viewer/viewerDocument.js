/**
 * A6 board viewer: the board document, made ready to show.
 *
 * The viewer never asks a server for anything, so every image address is
 * settled here, before the board reaches the canvas store. A vault address
 * (`a6-asset://{sha256}`) means nothing outside the Mac app: the host page maps
 * it with `resolveAssetSrc`, and one it does not map is dropped, so the canvas
 * never turns it into a request for `/a6-asset/...` on the host's own origin.
 */

const VAULT_ASSET = /a6-asset:\/\/[A-Za-z0-9._-]+/g
const FALLBACK_PAGE = { id: 'page-1', name: 'Page 1', index: 0 }

function resolved(resolveAssetSrc, src, shape) {
  const answer = typeof resolveAssetSrc === 'function' ? resolveAssetSrc(src, shape) : null
  if (typeof answer === 'string' && !answer.startsWith('a6-asset://')) return answer
  return src.startsWith('a6-asset://') ? '' : src
}

/** One prop value with its vault addresses mapped: an image's `src` whole, any other text in place. */
function resolveProp(key, value, shape, resolveAssetSrc) {
  if (typeof value !== 'string' || !value) return value
  if (shape.type === 'image' && key === 'src') return resolved(resolveAssetSrc, value, shape)
  if (!value.includes('a6-asset://')) return value
  return value.replace(VAULT_ASSET, (src) => resolved(resolveAssetSrc, src, shape))
}

function resolveShape(shape, resolveAssetSrc) {
  if (!shape?.props) return shape
  const props = {}
  for (const [key, value] of Object.entries(shape.props)) {
    props[key] = resolveProp(key, value, shape, resolveAssetSrc)
  }
  return { ...shape, props }
}

function shapesById(shapes) {
  if (Array.isArray(shapes)) return Object.fromEntries(shapes.filter((s) => s?.id).map((s) => [s.id, s]))
  return shapes && typeof shapes === 'object' ? shapes : {}
}

function pagesOf(document) {
  const pages = document.pages
  if (pages && typeof pages === 'object' && Object.keys(pages).length) return pages
  return { [FALLBACK_PAGE.id]: FALLBACK_PAGE }
}

/** The pages of a board in tab order. */
export function orderedPages(pages) {
  return Object.values(pages || {}).sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
}

/**
 * A stored board document as a snapshot the canvas store loads. The camera is
 * left out on purpose: the viewer fits each page to its own window.
 */
export function prepareViewerSnapshot(document, resolveAssetSrc) {
  if (!document || typeof document !== 'object') throw new TypeError('mountViewer needs a board document')
  const shapes = {}
  for (const [id, shape] of Object.entries(shapesById(document.shapes))) {
    if (shape && typeof shape === 'object') shapes[id] = resolveShape(shape, resolveAssetSrc)
  }
  const pages = pagesOf(document)
  const first = orderedPages(pages)[0].id
  const currentPageId = pages[document.currentPageId] ? document.currentPageId : first
  return { version: 2, shapes, pages, currentPageId }
}

/** The camera that shows `bounds` whole in a `w` × `h` window, never enlarged past 100%. */
export function cameraToFit(bounds, w, h, padding = 48) {
  if (!bounds || !(bounds.w > 0) || !(bounds.h > 0)) return { x: 0, y: 0, z: 1 }
  const room = (side) => Math.max(1, side - padding * 2)
  const z = Math.min(1, room(w) / bounds.w, room(h) / bounds.h)
  return {
    x: w / 2 / z - (bounds.x + bounds.w / 2),
    y: h / 2 / z - (bounds.y + bounds.h / 2),
    z,
  }
}
