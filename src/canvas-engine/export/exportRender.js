/**
 * A6 Canvas Engine — Export Render
 *
 * Turns an export board (see exportScene.js) into a standalone SVG document
 * and a PNG. The SVG carries every computed style inline, the web fonts it
 * uses as embedded @font-face data, and every image as a data URL, so it opens
 * the same in a browser, Preview, Keynote or Slides as it looks on the canvas.
 * The PNG is that same SVG drawn by the browser at the asked scale.
 */
import { buildExportBoard, EXPORT_BACKGROUND, EXPORT_PADDING } from './exportScene'
import { embeddedFontCss } from './exportFonts'

async function screenshotLib() {
  return import('modern-screenshot')
}

function appendStyle(svg, cssText) {
  if (!cssText) return
  const style = svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'style')
  style.textContent = cssText
  svg.insertBefore(style, svg.firstChild)
}

/**
 * Computed styles are copied with every CSS variable of the app theme on
 * every element (~6 KB each), though the copied values already hold them
 * resolved. Drop the variables; the picture does not change.
 */
function pruneCustomProperties(svg) {
  for (const el of svg.querySelectorAll('[style]')) {
    const style = el.style
    for (let i = style.length - 1; i >= 0; i -= 1) {
      const name = style[i]
      if (name.startsWith('--')) style.removeProperty(name)
    }
  }
}

/**
 * A marker inherits -webkit-text-fill-color from its <li>, and ::marker
 * cannot set that property, so the bullet paints in the text color. Give
 * each tagged item a currentcolor fill and its children the item's fill.
 */
function freeMarkerFill(svg) {
  for (const li of svg.querySelectorAll('[data-a6-marker]')) {
    const fill = li.style.getPropertyValue('-webkit-text-fill-color') || li.style.getPropertyValue('color')
    // currentcolor inherits as a keyword, so the marker resolves it to its own color.
    li.style.setProperty('-webkit-text-fill-color', 'currentcolor')
    if (!fill) continue
    for (const child of li.children) {
      if (!child.style.getPropertyValue('-webkit-text-fill-color')) child.style.setProperty('-webkit-text-fill-color', fill)
    }
  }
}

function finishSvg(svg, extraCss) {
  pruneCustomProperties(svg)
  freeMarkerFill(svg)
  appendStyle(svg, extraCss)
}

/**
 * Images from other sites often refuse a cross-origin read; fetch those
 * through the image proxy (as Em's glance does). Same-origin vault assets
 * load directly.
 */
async function fetchCrossOrigin(url) {
  if (!/^https?:/i.test(url) || new URL(url, location.href).origin === location.origin) return false
  try {
    const { fetchImageSafe } = await import('../../utils/imageCompression.js')
    return (await fetchImageSafe(url, { returnBase64: true }))?.dataUrl || false
  } catch {
    return false
  }
}

/** Options shared by SVG and PNG so both draw the same picture. */
async function renderOptions(built, background, scale = 1) {
  const fontCss = await embeddedFontCss(built.board)
  return {
    // Only the faces this board draws with; never every weight and script.
    font: fontCss ? { cssText: fontCss } : false,
    onCreateForeignObjectSvg: (svg) => finishSvg(svg, built.extraCss),
    width: built.width,
    height: built.height,
    scale,
    backgroundColor: background,
    timeout: 15000,
    fetchFn: fetchCrossOrigin,
    fetch: { requestInit: { cache: 'force-cache' } },
  }
}

function svgDocument(svgEl) {
  // The embedder notes where each image came from (a local app URL); a shared
  // file should not carry that.
  svgEl.querySelectorAll('[data-original-src]').forEach(el => el.removeAttribute('data-original-src'))
  const svg = new XMLSerializer().serializeToString(svgEl)
  return `<?xml version="1.0" encoding="UTF-8"?>\n${svg}`
}

/**
 * Render the selection as a standalone SVG string ('' when nothing resolves).
 */
export async function renderSelectionAsSvg(selectedIds, { background = EXPORT_BACKGROUND, padding = EXPORT_PADDING } = {}) {
  const built = await buildExportBoard(selectedIds, { background, padding })
  if (!built.board) return ''
  try {
    const { domToForeignObjectSvg } = await screenshotLib()
    return svgDocument(await domToForeignObjectSvg(built.board, await renderOptions(built, background)))
  } finally {
    built.dispose()
  }
}

/**
 * Render the selection as a PNG blob at `scale` image pixels per board unit.
 */
export async function renderSelectionAsPng(selectedIds, { scale = 2, background = EXPORT_BACKGROUND, padding = EXPORT_PADDING } = {}) {
  const built = await buildExportBoard(selectedIds, { background, padding })
  if (!built.board) return null
  try {
    const { domToBlob } = await screenshotLib()
    return await domToBlob(built.board, { ...(await renderOptions(built, background, scale)), type: 'image/png' })
  } finally {
    built.dispose()
  }
}
