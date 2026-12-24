/**
 * A board snapshot as short text: what the items say, and how many of each.
 *
 * The background watcher reads this to tell what changed on a board (a typo
 * fixed, a placeholder added) and to word what it noticed. It used to be a
 * stub that returned '', so every board read as having no words.
 *
 * Reads native boards (`shapes`, keyed by id or as a list) and tldraw stores
 * (`store` records whose id starts with `shape:`). Returns:
 *   summary     one line per item with words, in reading order (top to bottom, left to right)
 *   items       [{ id, type, text }] for the same items
 *   totalShapes every shape, with or without words
 *   counts      { notes, text, images, frames, shapes } where above zero
 *   imageUrls   web addresses of images (inline pictures are left out)
 *   isEmpty     true when the board has no shapes
 */

const COUNT_KEYS = {
  note: 'notes',
  sticky: 'notes',
  text: 'text',
  document: 'text',
  image: 'images',
  frame: 'frames',
}

function shapeRecords(snapshot) {
  const store = snapshot?.store || snapshot?.document?.store
  if (store && typeof store === 'object') {
    return Object.values(store).filter((record) => record?.id?.startsWith?.('shape:'))
  }
  const shapes = snapshot?.shapes
  if (Array.isArray(shapes)) return shapes.filter(Boolean)
  if (shapes && typeof shapes === 'object') return Object.values(shapes).filter(Boolean)
  return []
}

function richTextToString(value) {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  if (typeof value.text === 'string') return value.text
  if (Array.isArray(value.content)) return value.content.map(richTextToString).join(' ')
  return ''
}

function plainWords(value) {
  return String(value || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const TEXT_PROPS = ['text', 'content', 'richText', 'html', 'label', 'title', 'name']

function shapeText(shape, maxTextLen) {
  const props = shape?.props || {}
  for (const key of TEXT_PROPS) {
    const words = plainWords(richTextToString(props[key]))
    if (words) return words.slice(0, maxTextLen)
  }
  return ''
}

function readingOrder(a, b) {
  const ay = Number(a?.y || 0)
  const by = Number(b?.y || 0)
  if (ay !== by) return ay - by
  return Number(a?.x || 0) - Number(b?.x || 0)
}

function countShapes(shapes) {
  const counts = {}
  const imageUrls = []
  for (const shape of shapes) {
    const key = COUNT_KEYS[shape?.type] || 'shapes'
    counts[key] = (counts[key] || 0) + 1
    const src = shape?.props?.src || shape?.props?.url
    if (shape?.type === 'image' && typeof src === 'string' && /^https?:\/\//.test(src)) imageUrls.push(src)
  }
  return { counts, imageUrls }
}

export function snapshotToText(snapshot, { maxItems = 80, maxTextLen = 700 } = {}) {
  const shapes = shapeRecords(snapshot)
  const { counts, imageUrls } = countShapes(shapes)
  const items = [...shapes]
    .sort(readingOrder)
    .map((shape) => ({ id: shape?.id, type: shape?.type || 'shape', text: shapeText(shape, maxTextLen) }))
    .filter((item) => item.text)
    .slice(0, maxItems)

  return {
    summary: items.map((item) => `- ${item.text}`).join('\n'),
    items,
    totalShapes: shapes.length,
    counts,
    imageUrls,
    isEmpty: shapes.length === 0,
  }
}
