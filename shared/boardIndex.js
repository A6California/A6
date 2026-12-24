/**
 * A compact, comparable fingerprint of a board: one entry per shape with its
 * type, position, a short label and a content hash. Browser-safe (no node
 * crypto) because the client builds it when Em's turn ends and the runtime
 * builds it again from the next turn's canvas context. Same input, same index.
 */

export const BOARD_INDEX_MAX_SHAPES = 2000
const LABEL_CHARS = 320

function plain(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
}

function shapeText(shape) {
  const props = shape?.props || {}
  return plain(
    props.content
    || props.text
    || props.title
    || props.label
    || props.name
    || props.htmlContent
    || props.alt
    || shape?.meta?.visualSummary
    || shape?.text
    || shape?.title
    || '',
  )
}

function excerpt(text) {
  if (text.length <= LABEL_CHARS) return text
  return `${text.slice(0, LABEL_CHARS - 1).trimEnd()}…`
}

function srcKey(src) {
  if (typeof src !== 'string' || !src) return ''
  return `${src.length}:${src.slice(0, 120)}:${src.slice(-80)}`
}

function bindingId(binding) {
  if (!binding) return ''
  if (typeof binding === 'string') return binding.slice(0, 200)
  const id = binding.shapeId || binding.boundShapeId
  return typeof id === 'string' ? id.slice(0, 200) : ''
}

function size(value) {
  const n = Math.round(Number(value) || 0)
  return n > 0 ? Math.min(n, 1e6) : 0
}

/**
 * Where a shape sits, for "in frame …" / "near …" and connector ends. Only
 * the fields a shape actually has, so marks stay small and old marks (which
 * have none of them) still compare.
 */
export function placeFields(record) {
  const out = {}
  const w = size(record?.w)
  const h = size(record?.h)
  if (w) out.w = w
  if (h) out.h = h
  if (typeof record?.parentId === 'string' && record.parentId) out.parentId = record.parentId.slice(0, 200)
  const from = bindingId(record?.from)
  const to = bindingId(record?.to)
  if (from) out.from = from
  if (to) out.to = to
  return out
}

/** FNV-1a, 32-bit. Enough to tell "rewritten" from "untouched". */
function hash(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

// Props that are the shape's words or picture, already in contentHash.
const CONTENT_PROPS = new Set(['content', 'htmlContent', 'text', 'label', 'title', 'src'])

/**
 * How the shape looks, apart from its words: colour, font, size, opacity,
 * rotation and the like. A glance of a restyled board is a new picture.
 * Long arrays (pen points) count by length, so ink stays cheap to index.
 */
function lookHash(shape) {
  const props = shape.props || {}
  const look = {}
  for (const key of Object.keys(props).sort()) {
    if (CONTENT_PROPS.has(key)) continue
    const value = props[key]
    look[key] = Array.isArray(value) && value.length > 32 ? `[${value.length}]` : value
  }
  let json = ''
  try { json = JSON.stringify([shape.rotation || 0, shape.opacity ?? null, look]) } catch { json = String(Object.keys(look)) }
  return hash(json)
}

/**
 * @param {{ shapes?: object, selectedIds?: string[] }} storeState see buildStoreState
 * @returns {{ shapes: Record<string, {type, x, y, label, words, contentHash, lookHash, w?, h?, parentId?, from?, to?}>, selectedIds: string[] }}
 */
export function buildBoardIndex(storeState) {
  const shapes = {}
  const list = Object.values(storeState?.shapes || {}).slice(0, BOARD_INDEX_MAX_SHAPES)
  for (const shape of list) {
    if (!shape?.id) continue
    const text = shapeText(shape)
    const props = shape.props || {}
    shapes[String(shape.id)] = {
      type: String(shape.type || 'shape'),
      x: Math.round(Number(shape.x) || 0),
      y: Math.round(Number(shape.y) || 0),
      label: excerpt(text),
      words: text ? text.split(' ').length : 0,
      contentHash: hash(`${text}\u0000${srcKey(props.src)}`),
      lookHash: lookHash(shape),
      ...placeFields({
        w: shape.w ?? props.w,
        h: shape.h ?? props.h,
        parentId: shape.parentId,
        from: props.startBinding,
        to: props.endBinding,
      }),
    }
  }
  const selectedIds = (Array.isArray(storeState?.selectedIds) ? storeState.selectedIds : [])
    .map(String)
    .filter((id) => shapes[id])
  return { shapes, selectedIds }
}
