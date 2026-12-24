/**
 * Coerce Em-supplied list payloads into one string per item.
 *
 * Models often pass checklist HTML, a bullet string, a JSON array literal, or
 * a single object keyed by the card title. The canvas program used to treat
 * anything that was not already `string[]` as a hard error — which blocked
 * "one sticky per todo" before any notes landed.
 */

const LIST_MARK_RE = /^(?:[-*+•]|\d+[.)]|[-*+]\s*\[[ xX-]\])\s+/
const ENTITY_MAP = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
}

export function parseFontSize(value) {
  if (value == null || value === '') return null
  if (typeof value === 'number' && Number.isFinite(value)) {
    return clampFont(value)
  }
  const match = String(value).trim().match(/^(\d+(?:\.\d+)?)\s*(pt|px)?$/i)
  if (!match) return null
  return clampFont(Number(match[1]))
}

function clampFont(n) {
  return Math.max(8, Math.min(72, Math.round(n)))
}

export function decodeEntities(text) {
  return String(text || '').replace(/&nbsp;|&amp;|&lt;|&gt;|&quot;|&#39;/gi, (m) => (
    ENTITY_MAP[m.toLowerCase()] || m
  ))
}

export function stripTags(html) {
  return decodeEntities(String(html || ''))
    .replace(/<label[\s\S]*?<\/label>/gi, '')
    .replace(/<input[^>]*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|li)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function stripListMarker(line) {
  return String(line || '').trim().replace(LIST_MARK_RE, '').trim()
}

function isListLine(line) {
  return LIST_MARK_RE.test(String(line || '').trim())
}

function extractFromHtmlList(html) {
  if (!/<li\b/i.test(html)) return []
  const items = []
  const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi
  let match
  while ((match = liRe.exec(html))) {
    const text = stripTags(match[1])
    if (text) items.push(text)
  }
  return items
}

/**
 * Turn a raw payload (HTML checklist, markdown list, JSON array, or plain
 * newline list) into one trimmed string per item.
 */
export function extractListItems(raw) {
  if (raw == null) return []
  if (Array.isArray(raw)) {
    return raw.flatMap((item) => {
      if (item == null) return []
      if (typeof item === 'string') return extractListItems(item)
      if (typeof item === 'object') {
        const text = item.text ?? item.content ?? item.title ?? item.label
        return text != null ? extractListItems(text) : []
      }
      const text = String(item).trim()
      return text ? [text] : []
    })
  }
  if (typeof raw === 'object') {
    const text = raw.text ?? raw.content ?? raw.title ?? raw.label
    return text != null ? extractListItems(text) : []
  }

  const text = String(raw).trim()
  if (!text) return []

  if ((text.startsWith('[') && text.endsWith(']')) || (text.startsWith('{') && text.endsWith('}'))) {
    try {
      const parsed = JSON.parse(text)
      const fromJson = extractListItems(parsed)
      if (fromJson.length) return fromJson
    } catch {
      /* not JSON — keep going */
    }
  }

  if (/<li\b/i.test(text)) {
    const fromHtml = extractFromHtmlList(text)
    if (fromHtml.length) return fromHtml
  }

  const normalized = stripTags(text)
  const lines = normalized.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const listish = lines.filter(isListLine).map(stripListMarker).filter(Boolean)
  if (listish.length >= 2) {
    // A heading sitting above a marked list is not itself a todo.
    return listish
  }
  if (listish.length === 1 && lines.length === 1) return listish

  // Unmarked short rows are one item each. Do not drop the first line as a
  // "title" — that ate the first todo on dumped checklists ("Read book").
  if (lines.length >= 2) return lines
  return normalized ? [normalized] : []
}

/**
 * Normalize `content` for createNotesAroundAnchors: a flat string[], or a
 * { anchor: string[] } map. Returns null when nothing usable is present.
 */
export function coerceProgramContent(content) {
  if (content == null) return null
  if (typeof content === 'string') {
    const trimmed = content.trim()
    if (!trimmed) return null
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return coerceProgramContent(JSON.parse(trimmed))
      } catch {
        /* fall through to list parse */
      }
    }
    const items = extractListItems(trimmed)
    return items.length ? items : null
  }
  if (Array.isArray(content)) {
    const items = extractListItems(content)
    return items.length ? items : null
  }
  if (typeof content === 'object') {
    const next = {}
    for (const [key, value] of Object.entries(content)) {
      const items = extractListItems(value)
      if (items.length) next[key] = items
    }
    return Object.keys(next).length ? next : null
  }
  return null
}

/**
 * Normalize `items` for stageArtifacts. Expands a dumped checklist string (or
 * a single item that is itself a list of 3+ rows) into one artifact per row.
 */
export function coerceTrayItems(rawItems) {
  if (rawItems == null) return []
  if (typeof rawItems === 'string') {
    return extractListItems(rawItems).map((text) => ({ kind: 'note', text }))
  }
  if (!Array.isArray(rawItems)) {
    if (typeof rawItems === 'object') {
      const items = extractListItems(rawItems)
      return items.map((text) => ({ kind: 'note', text }))
    }
    return []
  }

  if (rawItems.length === 1 && rawItems[0] && typeof rawItems[0] === 'object' && !rawItems[0].adoptId) {
    const only = rawItems[0]
    const extracted = extractListItems(only.text ?? only.content ?? only.title)
    if (extracted.length >= 3) {
      return extracted.map((text) => ({
        kind: only.kind || 'note',
        color: only.color,
        fontSize: only.fontSize,
        section: only.section,
        text,
      }))
    }
  }

  return rawItems.flatMap((raw) => {
    if (raw == null) return []
    if (typeof raw === 'string') {
      const items = extractListItems(raw)
      if (items.length >= 3) return items.map((text) => ({ kind: 'note', text }))
      return raw.trim() ? [{ kind: 'note', text: raw.trim() }] : []
    }
    return [raw]
  })
}

export function shapeListSource(shape) {
  if (!shape) return ''
  const props = shape.props || {}
  const html = typeof props.htmlContent === 'string' && props.htmlContent
    ? props.htmlContent
    : (typeof props.content === 'string' && /<li\b/i.test(props.content) ? props.content : '')
  return html || props.content || props.text || shape.content || ''
}

export function extractItemsFromShape(shape) {
  return extractListItems(shapeListSource(shape))
}

export function resolveListSourceShape(step = {}, storeState = null) {
  const shapes = storeState?.shapes || {}
  const explicitId = step.fromShapeId || step.sourceShapeId || step.splitFrom
  if (explicitId) return shapes[explicitId] || null

  const selectedIds = Array.isArray(storeState?.selectedIds) ? storeState.selectedIds : []
  if (selectedIds.length !== 1) return null
  const selected = shapes[selectedIds[0]]
  if (!selected || !['note', 'document', 'text'].includes(selected.type)) return null
  return selected
}
