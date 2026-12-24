/**
 * Measure exact page-space geometry for phrases inside a rendered text, note,
 * card, or document shape using live DOM Range.getClientRects(), with a
 * deterministic text-offset fallback when DOM nodes are not mounted.
 */

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
}

function round3(v) {
  return Math.round(v * 1000) / 1000
}

function shapeRectOf(shape) {
  return {
    x: Number(shape?.x ?? 0),
    y: Number(shape?.y ?? 0),
    w: Math.max(1, Number(shape?.w ?? shape?.props?.w ?? 300)),
    h: Math.max(1, Number(shape?.h ?? shape?.props?.h ?? 120)),
  }
}

function normalizeQuery(entry) {
  if (typeof entry === 'string') return { phrase: entry.trim(), occurrence: 1 }
  if (!entry || typeof entry !== 'object') return null
  const phrase = String(entry.phrase ?? entry.text ?? entry.query ?? '').trim()
  const occ = Number.isInteger(entry.occurrence) && entry.occurrence >= 1 ? entry.occurrence : 1
  return phrase ? { phrase, occurrence: occ } : null
}

function stripHtml(raw) {
  return String(raw || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\u00a0/g, ' ')
}

function findNormalizedSpan(haystack, needle, occurrence = 1) {
  const norm = collapseWithMap(haystack)
  const target = needle.replace(/\s+/g, ' ').trim()
  if (!target) return null
  const span = findNth(norm.text, target, occurrence)
    || findNth(norm.text.toLowerCase(), target.toLowerCase(), occurrence)
  if (!span) return null
  const startRaw = norm.map[span.start]
  const endRaw = norm.map[span.end - 1] + 1
  return { start: startRaw, end: endRaw }
}

function collapseWithMap(text) {
  let out = ''
  const map = []
  let prevSpace = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    const isWs = /\s/.test(ch)
    if (isWs) {
      if (!prevSpace && out.length > 0) {
        out += ' '
        map.push(i)
      }
      prevSpace = true
    } else {
      out += ch
      map.push(i)
      prevSpace = false
    }
  }
  return { text: out, map }
}

function findNth(haystack, needle, occurrence) {
  let pos = 0
  let seen = 0
  while (pos <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, pos)
    if (idx === -1) return null
    seen += 1
    if (seen === occurrence) return { start: idx, end: idx + needle.length }
    pos = idx + 1
  }
  return null
}

const BLOCK_TAGS = new Set([
  'P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'BLOCKQUOTE', 'PRE', 'TR', 'TD', 'TH', 'UL', 'OL', 'HR',
  'SECTION', 'ARTICLE', 'HEADER', 'FOOTER',
])

function closestBlockElement(node, root) {
  let el = node?.parentElement || node?.parentNode || null
  if (!el) return null
  while (el && el !== root) {
    const tag = el.tagName ? String(el.tagName).toUpperCase() : ''
    if (BLOCK_TAGS.has(tag)) return el
    el = el.parentElement || el.parentNode || null
  }
  return root
}

function isLineBreakElement(node) {
  if (node?.nodeType !== 1) return false
  const tag = node.tagName ? String(node.tagName).toUpperCase() : ''
  return tag === 'BR' || tag === 'HR'
}

function shouldInsertSeparator(nodes, sawBreak, block, prevBlock) {
  return nodes.length > 0 && (sawBreak || (block != null && prevBlock != null && block !== prevBlock))
}

function collectTextNodes(root) {
  const doc = root.ownerDocument
  if (!doc?.createTreeWalker) return { nodes: [], fullText: '' }
  const walker = doc.createTreeWalker(root, 5 /* SHOW_ELEMENT | SHOW_TEXT */)
  const nodes = []
  const parts = []
  let offset = 0
  let prevBlock = null
  let sawBreak = false
  let node
  while ((node = walker.nextNode())) {
    if (isLineBreakElement(node)) {
      sawBreak = true
      continue
    }
    if (node.nodeType !== undefined && node.nodeType !== 3) continue
    const value = node.nodeValue || ''
    if (!value) continue
    const block = closestBlockElement(node, root)
    if (shouldInsertSeparator(nodes, sawBreak, block, prevBlock)) {
      parts.push('\n')
      offset += 1
    }
    nodes.push({ node, start: offset, end: offset + value.length })
    parts.push(value)
    offset += value.length
    sawBreak = false
    prevBlock = block
  }
  return { nodes, fullText: parts.join('') }
}

function rangeForOffsets(doc, nodes, start, end) {
  let startNode = null
  let startOffset = 0
  let endNode = null
  let endOffset = 0
  for (const item of nodes) {
    if (!startNode && start < item.end) {
      startNode = item.node
      startOffset = Math.max(0, start - item.start)
    }
    if (end <= item.end) {
      endNode = item.node
      endOffset = Math.max(0, end - item.start)
      break
    }
  }
  if (!startNode || !endNode) return null
  const range = doc.createRange()
  range.setStart(startNode, startOffset)
  range.setEnd(endNode, endOffset)
  return range
}

function clipClientRect(r, clipRect) {
  if (!clipRect) return r
  const left = Math.max(r.left, clipRect.left)
  const top = Math.max(r.top, clipRect.top)
  const right = Math.min(r.left + r.width, clipRect.left + clipRect.width)
  const bottom = Math.min(r.top + r.height, clipRect.top + clipRect.height)
  const width = right - left
  const height = bottom - top
  return width >= 0.5 && height >= 0.5 ? { left, top, width, height } : null
}

function rotatedHostDimensions(shapeBox, rotation = 0) {
  const deg = Number(rotation) || 0
  if (!deg) return { rotW: shapeBox.w, rotH: shapeBox.h }
  const rad = (deg * Math.PI) / 180
  const absCos = Math.abs(Math.cos(rad))
  const absSin = Math.abs(Math.sin(rad))
  return {
    rotW: shapeBox.w * absCos + shapeBox.h * absSin,
    rotH: shapeBox.w * absSin + shapeBox.h * absCos,
  }
}

function toPageRects(clientRects, shapeBox, hostRect, { rotation = 0, clipRect = null } = {}) {
  const { rotW, rotH } = rotatedHostDimensions(shapeBox, rotation)
  const scaleX = hostRect.width > 0 ? rotW / hostRect.width : 1
  const scaleY = hostRect.height > 0 ? rotH / hostRect.height : 1
  const shapeCx = shapeBox.x + shapeBox.w / 2
  const shapeCy = shapeBox.y + shapeBox.h / 2
  const hostCx = hostRect.left + hostRect.width / 2
  const hostCy = hostRect.top + hostRect.height / 2
  const out = []
  for (const raw of clientRects) {
    if (raw.width < 0.5 || raw.height < 0.5) continue
    const r = clipClientRect(raw, clipRect)
    if (!r) continue
    out.push({
      x: Math.round(shapeCx + (r.left - hostCx) * scaleX),
      y: Math.round(shapeCy + (r.top - hostCy) * scaleY),
      w: Math.max(2, Math.round(r.width * scaleX)),
      h: Math.max(8, Math.round(r.height * scaleY)),
    })
  }
  return out
}

function unionRects(rects) {
  const x = Math.min(...rects.map((r) => r.x))
  const y = Math.min(...rects.map((r) => r.y))
  const right = Math.max(...rects.map((r) => r.x + r.w))
  const bottom = Math.max(...rects.map((r) => r.y + r.h))
  return { x, y, w: Math.max(2, right - x), h: Math.max(8, bottom - y) }
}

const WORD_SIDE_GAP = 12
const WORD_TOP_GAP = 6
const WORD_BOTTOM_GAP = 5

/**
 * Four typographic anchor ports around the word/phrase box (plus lastLineRight
 * for wrapped phrases), offset outward so pointers imply direction with clean
 * editorial breathing room and never touch or obstruct glyphs.
 */
function wordTypographicAnchors(lineRects, rect, shapeBox) {
  const first = lineRects[0] || rect
  const last = lineRects[lineRects.length - 1] || first
  const rx = (px) => round3(clamp((px - shapeBox.x) / shapeBox.w, -0.2, 1.2))
  const ry = (py) => round3(clamp((py - shapeBox.y) / shapeBox.h, -0.2, 1.2))
  const firstMidY = first.y + first.h / 2
  const lastMidY = last.y + last.h / 2
  return {
    left: { rx: rx(first.x - WORD_SIDE_GAP), ry: ry(firstMidY) },
    right: { rx: rx(first.x + first.w + WORD_SIDE_GAP), ry: ry(firstMidY) },
    lastLineRight: { rx: rx(last.x + last.w + WORD_SIDE_GAP), ry: ry(lastMidY) },
    top: { rx: rx(first.x + first.w / 2), ry: ry(first.y - WORD_TOP_GAP) },
    bottom: { rx: rx(last.x + last.w / 2), ry: ry(last.y + last.h + WORD_BOTTOM_GAP) },
  }
}

function buildAnchorRecord(shapeId, phrase, occurrence, rect, lineRects, shapeBox, source) {
  const firstLine = lineRects[0] || rect
  const midY = firstLine.y + firstLine.h / 2
  const edgeT = round3(clamp((midY - shapeBox.y) / shapeBox.h, 0.03, 0.97))
  const wordAnchors = wordTypographicAnchors(lineRects, rect, shapeBox)
  return {
    id: `${shapeId}:text:${slug(phrase)}-${occurrence}`,
    sourceShapeId: shapeId,
    kind: 'text',
    phrase,
    label: phrase,
    occurrence,
    source,
    rect,
    lineRects,
    wordAnchors,
    leftAnchor: { side: 'w', t: edgeT, gap: 10 },
    rightAnchor: { side: 'e', t: edgeT, gap: 10 },
    interiorAnchor: wordAnchors.bottom,
    interiorEndAnchor: wordAnchors.right,
  }
}

function slug(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'phrase'
}

function estimateOneQuery(shape, shapeBox, body, totalLen, q) {
  const span = findNormalizedSpan(body, q.phrase, q.occurrence)
  if (!span) return { missing: q.phrase }
  const fontSize = shape?.props?.fontSize || 16
  const lineHeight = shape?.props?.lineHeight || 1.45
  const lineH = Math.max(16, Math.round(fontSize * lineHeight))
  const ratioY = clamp((span.start + (span.end - span.start) / 2) / totalLen, 0.05, 0.95)
  const y = Math.round(shapeBox.y + ratioY * Math.max(1, shapeBox.h - lineH))
  const estW = Math.min(shapeBox.w - 16, Math.max(24, q.phrase.length * 8))
  const rect = { x: Math.round(shapeBox.x + 8), y, w: Math.round(estW), h: lineH }
  return { anchor: buildAnchorRecord(shape.id, q.phrase, q.occurrence, rect, [rect], shapeBox, 'estimated') }
}

/** Deterministic fallback when the shape is not mounted in a live browser DOM. */
export function estimateTextAnchors(shape, rawQueries = []) {
  const shapeBox = shapeRectOf(shape)
  const props = shape?.props || {}
  const body = stripHtml(props.htmlContent || props.content || '')
  const queries = (Array.isArray(rawQueries) ? rawQueries : []).map(normalizeQuery).filter(Boolean)
  const anchors = []
  const missing = []
  const totalLen = Math.max(1, body.length)

  for (const q of queries) {
    const hit = estimateOneQuery(shape, shapeBox, body, totalLen, q)
    if (hit.anchor) anchors.push(hit.anchor)
    else missing.push(hit.missing)
  }
  return { shapeId: shape.id, shapeBounds: shapeBox, anchors, missing, source: 'estimated' }
}

function findShapeDomElement(shapeId, doc) {
  if (!doc?.querySelector || !shapeId) return null
  const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(shapeId)
    : String(shapeId).replace(/"/g, '\\"')
  return doc.querySelector(`.nce-shape[data-id="${escaped}"]`)
}

function findTextContentRoot(shapeEl) {
  return (
    shapeEl.querySelector('.nce-text__content')
    || shapeEl.querySelector('.nce-note__body')
    || shapeEl.querySelector('.text-document-content')
    || shapeEl.querySelector('.ProseMirror')
    || shapeEl
  )
}

function resolveScrollClipRect(shapeEl) {
  const scrollEl = shapeEl?.querySelector?.('.nce-document__scroll')
  const rect = scrollEl?.getBoundingClientRect?.()
  return rect && rect.width >= 1 && rect.height >= 1 ? rect : null
}

function resolveMeasuredDomContext(shape, rootEl, doc) {
  const documentRef = doc || (typeof document !== 'undefined' ? document : null)
  const shapeEl = rootEl || findShapeDomElement(shape?.id, documentRef)
  const hostRect = shapeEl?.getBoundingClientRect?.()
  if (!hostRect || hostRect.width < 1 || hostRect.height < 1) return null
  const contentEl = findTextContentRoot(shapeEl)
  const { nodes, fullText } = collectTextNodes(contentEl)
  if (!fullText) return null
  const scrollRect = resolveScrollClipRect(shapeEl)
  return { hostRect, contentEl, nodes, fullText, scrollRect }
}

function measureOneQuery(shape, shapeBox, dom, q) {
  const span = findNormalizedSpan(dom.fullText, q.phrase, q.occurrence)
  if (!span) return { missing: q.phrase }
  const range = rangeForOffsets(dom.contentEl.ownerDocument, dom.nodes, span.start, span.end)
  const rawRects = range ? [...range.getClientRects()].filter((r) => r.width >= 0.5 && r.height >= 0.5) : []
  if (!rawRects.length) {
    const est = estimateTextAnchors(shape, [q]).anchors[0]
    return est ? { anchor: est } : { missing: q.phrase }
  }
  const lineRects = toPageRects(rawRects, shapeBox, dom.hostRect, {
    rotation: shape?.rotation || 0,
    clipRect: dom.scrollRect,
  })
  if (!lineRects.length) return { missing: q.phrase }
  const union = unionRects(lineRects)
  return { anchor: buildAnchorRecord(shape.id, q.phrase, q.occurrence, union, lineRects, shapeBox, 'measured') }
}

/**
 * Measure exact phrase boxes for `queries` inside `shape` in page coordinates.
 * Falls back to `estimateTextAnchors` if the DOM node is unavailable or has no layout boxes.
 */
export function measureTextAnchors(shape, rawQueries = [], { rootEl = null, doc = null } = {}) {
  const shapeBox = shapeRectOf(shape)
  const dom = resolveMeasuredDomContext(shape, rootEl, doc)
  if (!dom) return estimateTextAnchors(shape, rawQueries)

  const queries = (Array.isArray(rawQueries) ? rawQueries : []).map(normalizeQuery).filter(Boolean)
  const anchors = []
  const missing = []
  for (const q of queries) {
    const hit = measureOneQuery(shape, shapeBox, dom, q)
    if (hit.anchor) anchors.push(hit.anchor)
    else missing.push(hit.missing)
  }

  return { shapeId: shape.id, shapeBounds: shapeBox, anchors, missing, source: 'measured' }
}
