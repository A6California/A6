/**
 * A6 Canvas Engine — Export Fonts
 *
 * An exported SVG must carry the web fonts it draws with (Inter ships with
 * the app, not with the viewer's computer), but only those: every Inter
 * weight × script subset would make a small board several megabytes. This
 * picks the @font-face rules whose family, style, weight and unicode-range
 * the board's text actually uses, and embeds those files as data URLs.
 * System fonts (Georgia, the SF stack) have no @font-face and are left to
 * the viewer, exactly as the canvas leaves them to the browser.
 */

const GENERIC_FAMILIES = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-sans-serif', 'ui-serif', 'ui-monospace', '-apple-system', 'blinkmacsystemfont'])

function familyList(value) {
  return String(value || '')
    .split(',')
    .map(f => f.trim().replace(/^["']|["']$/g, '').toLowerCase())
    .filter(f => f && !GENERIC_FAMILIES.has(f))
}

function faceKey(family, style, weight) {
  return `${family}|${style}|${weight}`
}

function normalStyle(style) {
  return style === 'italic' || style === 'oblique' ? 'italic' : 'normal'
}

/** Every element that paints text, with the characters it paints. */
function textRuns(root) {
  const runs = []
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue
    if (!text || !text.trim() || !node.parentElement) continue
    runs.push({ el: node.parentElement, text })
  }
  // List bullets and numbers are text too, drawn in their own font.
  root.querySelectorAll('li').forEach(el => runs.push({ el, text: '•0123456789.' }))
  return runs
}

/**
 * The faces the board's text asks for: Map of family|style|weight → Set of
 * code points. Every family in each stack is listed, so the face the
 * browser actually lands on is among them.
 */
export function usedFontFaces(root) {
  const used = new Map()
  const view = root.ownerDocument.defaultView
  for (const { el, text } of textRuns(root)) {
    const cs = view.getComputedStyle(el)
    const style = normalStyle(cs.fontStyle)
    const weight = Number.parseInt(cs.fontWeight, 10) || 400
    for (const family of familyList(cs.fontFamily)) {
      const key = faceKey(family, style, weight)
      let points = used.get(key)
      if (!points) { points = new Set(); used.set(key, points) }
      for (const ch of text) points.add(ch.codePointAt(0))
    }
  }
  return used
}

/** [[from, to], ...] code point ranges of a unicode-range descriptor. */
export function parseUnicodeRange(value) {
  if (!value) return [[0, 0x10ffff]]
  return String(value).split(',').map(part => {
    const token = part.trim().replace(/^u\+/i, '')
    if (token.includes('?')) {
      return [parseInt(token.replace(/\?/g, '0'), 16), parseInt(token.replace(/\?/g, 'f'), 16)]
    }
    const [a, b] = token.split('-')
    const from = parseInt(a, 16)
    return [from, b ? parseInt(b, 16) : from]
  }).filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b))
}

function coversAny(ranges, points) {
  for (const p of points) {
    for (const [a, b] of ranges) if (p >= a && p <= b) return true
  }
  return false
}

/** [min, max] of a font-weight descriptor ("400", "100 900", "bold"). */
function weightRange(value) {
  const named = { normal: 400, bold: 700 }
  const parts = String(value || '400').trim().split(/\s+/).map(v => named[v] ?? Number.parseInt(v, 10))
  const min = Number.isFinite(parts[0]) ? parts[0] : 400
  const max = Number.isFinite(parts[1]) ? parts[1] : min
  return [min, max]
}

function weightDistance(range, weight) {
  if (weight >= range[0] && weight <= range[1]) return 0
  return Math.min(Math.abs(range[0] - weight), Math.abs(range[1] - weight))
}

function* fontFaceRules(doc) {
  for (const sheet of doc.styleSheets) {
    let rules
    try { rules = sheet.cssRules } catch { continue } // cross-origin sheet
    if (!rules) continue
    for (const rule of rules) {
      if (rule.type === 5 /* CSSRule.FONT_FACE_RULE */) yield { rule, base: sheet.href || doc.baseURI }
    }
  }
}

function describeRule({ rule, base }) {
  const s = rule.style
  return {
    rule,
    base,
    family: familyList(s.getPropertyValue('font-family'))[0] || '',
    style: normalStyle(s.getPropertyValue('font-style').trim()),
    weight: weightRange(s.getPropertyValue('font-weight')),
    ranges: parseUnicodeRange(s.getPropertyValue('unicode-range')),
  }
}

/**
 * The @font-face rules the board needs: for each used face and each
 * unicode-range subset that holds one of its characters, the rule with the
 * nearest weight — the same pick the browser's font matching makes.
 */
export function pickFontFaceRules(used, doc = document) {
  const faces = [...fontFaceRules(doc)].map(describeRule).filter(f => f.family)
  const picked = new Set()
  for (const [key, points] of used) {
    const [family, style, weightText] = key.split('|')
    const weight = Number(weightText)
    const candidates = faces.filter(f => f.family === family && coversAny(f.ranges, points))
    if (!candidates.length) continue
    // One pick per subset (unicode-range), preferring the asked style.
    const bySubset = new Map()
    for (const face of candidates) {
      const subset = JSON.stringify(face.ranges)
      const score = (face.style === style ? 0 : 1000) + weightDistance(face.weight, weight)
      const best = bySubset.get(subset)
      if (!best || score < best.score) bySubset.set(subset, { face, score })
    }
    for (const { face } of bySubset.values()) picked.add(face)
  }
  return [...picked]
}

const URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)\s*(?:format\(\s*['"]?([\w-]+)['"]?\s*\))?/g

/** The best source of a face: woff2 first, then anything else. */
function bestSource(face) {
  const src = face.rule.style.getPropertyValue('src')
  const sources = [...src.matchAll(URL_RE)].map(m => ({ url: m[2], format: m[3] || '' }))
  if (!sources.length) return null
  const chosen = sources.find(s => s.format === 'woff2' || /\.woff2(\?|$)/.test(s.url)) || sources[0]
  try {
    return new URL(chosen.url, face.base).href
  } catch {
    return null
  }
}

function blobToDataUrl(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
    reader.onerror = () => resolve(null)
    reader.readAsDataURL(blob)
  })
}

const fontDataCache = new Map()

async function fontDataUrl(url) {
  if (url.startsWith('data:')) return url
  if (!fontDataCache.has(url)) {
    fontDataCache.set(url, fetch(url)
      .then(res => (res.ok ? res.blob() : null))
      .then(blob => (blob ? blobToDataUrl(blob) : null))
      .catch(() => null))
  }
  return fontDataCache.get(url)
}

function faceCss(face, dataUrl) {
  const s = face.rule.style
  const lines = [
    `font-family: ${s.getPropertyValue('font-family')}`,
    `font-style: ${s.getPropertyValue('font-style') || 'normal'}`,
    `font-weight: ${s.getPropertyValue('font-weight') || '400'}`,
    `src: url(${dataUrl})`,
  ]
  const range = s.getPropertyValue('unicode-range')
  if (range) lines.push(`unicode-range: ${range}`)
  return `@font-face { ${lines.join('; ')}; }`
}

/**
 * @font-face CSS, fonts embedded as data URLs, for exactly the web fonts this
 * board draws with. '' when the board uses only system fonts.
 */
export async function embeddedFontCss(root) {
  const faces = pickFontFaceRules(usedFontFaces(root), root.ownerDocument)
  const css = await Promise.all(faces.map(async (face) => {
    const url = bestSource(face)
    const dataUrl = url ? await fontDataUrl(url) : null
    return dataUrl ? faceCss(face, dataUrl) : ''
  }))
  return css.filter(Boolean).join('\n')
}
