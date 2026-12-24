/**
 * A6-585 phase 3: tools take a part's name wherever they take its id.
 *
 * Names are set when a part is built (meta.name, see layout/composeLayout.js)
 * and are unique on a page. A value that is already an id is left alone. A
 * value that matches one name becomes that part's id. A value that matches
 * several is refused with the candidates, the same rule the mind map uses for
 * idea names. When no name matches, a short text item (text, note, shape
 * label) that says exactly that value counts, under the same rule. Anything
 * else is passed on unchanged, so the tool reports it as it always has.
 */

const SINGLE_KEYS = ['id', 'parentId', 'from', 'to', 'shapeId', 'after', 'before', 'within']
const LIST_KEYS = ['ids', 'targets']
// Keys inside a change_board change that name an item on the board.
const CHANGE_ITEM_KEYS = ['from', 'to', 'beside', 'anchor']
// Where a change_board item goes. The words that mean "off every frame" are not names (OUT_OF_FRAME in changeBoard.js).
const FRAME_KEYS = ['into', 'frame', 'inside']
const OFF_FRAME_WORDS = new Set(['board', 'none', 'null', 'canvas', 'out'])

const norm = value => String(value).replace(/\s+/g, ' ').trim().toLowerCase()

function nameIndex(shapes) {
  const index = new Map()
  for (const shape of Object.values(shapes || {})) {
    const name = shape?.meta?.name
    if (typeof name !== 'string' || !name.trim()) continue
    const key = norm(name)
    if (!index.has(key)) index.set(key, [])
    index.get(key).push(shape)
  }
  return index
}

const TEXT_TYPES = new Set(['text', 'note', 'primitive', 'mindnode'])

function plainText(shape) {
  const props = shape?.props || {}
  const raw = shape.type === 'primitive' ? props.label : (props.content ?? props.text)
  if (typeof raw !== 'string') return ''
  return raw.replace(/<[^>]*>/g, ' ')
}

/** Short text items by what they say, for when no name matches. */
function textIndex(shapes) {
  const index = new Map()
  for (const shape of Object.values(shapes || {})) {
    if (!TEXT_TYPES.has(shape?.type)) continue
    const text = plainText(shape)
    if (!text.trim() || text.length > 120) continue
    const key = norm(text)
    if (!index.has(key)) index.set(key, [])
    index.get(key).push(shape)
  }
  return index
}

function describe(shape, shapes) {
  const parent = shape.parentId ? shapes[shape.parentId] : null
  return {
    id: shape.id,
    ...(shape.meta?.name ? { name: shape.meta.name } : { text: plainText(shape).trim().slice(0, 60) }),
    type: shape.type,
    ...(parent ? { in: parent.meta?.name || parent.props?.label || parent.id } : {}),
  }
}

/**
 * @returns {{ args: object, renamed: Array<{ name, id }> } | { error, code, candidates }}
 */
export function resolveNamedArgs(args, shapes) {
  if (!args || typeof args !== 'object' || !shapes || !Object.keys(shapes).length) return { args, renamed: [] }
  let index = null
  let texts = null
  const renamed = []
  let refusal = null

  const resolve = (value, { wantsText = false } = {}) => {
    if (typeof value !== 'string' || !value.trim() || shapes[value]) return value
    index ||= nameIndex(shapes)
    texts ||= textIndex(shapes)
    let matches = index.get(norm(value)) || []
    // No part has that name: a short text item that says exactly that. A
    // change to the words themselves also means the text, not the box named
    // after it ("retitle High impact, low effort").
    const said = texts.get(norm(value)) || []
    if (!matches.length || (wantsText && said.length)) matches = said
    if (matches.length === 1) {
      renamed.push({ name: value, id: matches[0].id })
      return matches[0].id
    }
    if (matches.length > 1 && !refusal) {
      refusal = {
        error: `"${value}" names ${matches.length} parts. Use one of these ids.`,
        code: 'ambiguous_name',
        candidates: matches.slice(0, 12).map(shape => describe(shape, shapes)),
      }
    }
    return value
  }

  const out = { ...args }
  const editsWords = set => Boolean(set && typeof set === 'object' && ['content', 'text', 'htmlContent'].some(key => key in set))
  if ('id' in out) out.id = resolve(out.id, { wantsText: editsWords(out.props) })
  for (const key of SINGLE_KEYS) if (key !== 'id' && key in out) out[key] = resolve(out[key])
  for (const key of LIST_KEYS) if (Array.isArray(out[key])) out[key] = out[key].map(resolve)
  if (Array.isArray(out.changes)) {
    // change_board: a ref given earlier in the same call is that new item, never a part with the same name.
    const refs = new Set(out.changes.map(change => change?.ref).filter(ref => typeof ref === 'string' && ref))
    const item = value => (refs.has(value) ? value : resolve(value))
    // "into": "board" (or "none", "out") takes items out of their frame; it is not a part's name.
    const frameItem = value => (typeof value === 'string' && OFF_FRAME_WORDS.has(value.toLowerCase().trim()) ? value : item(value))
    out.changes = out.changes.map(change => {
      if (!change || typeof change !== 'object') return change
      // update_shape's changes carry the patch in set (or props); change_board's update carries it on the change.
      const wantsText = editsWords(change.set ?? change.props ?? (change.op === 'update' ? change : null))
      return {
        ...change,
        ...('target' in change ? { target: resolve(change.target, { wantsText }) } : {}),
        ...('id' in change ? { id: refs.has(change.id) ? change.id : resolve(change.id, { wantsText }) } : {}),
        ...('parentId' in change ? { parentId: frameItem(change.parentId) } : {}),
        ...(Array.isArray(change.ids) ? { ids: change.ids.map(item) } : {}),
        ...CHANGE_ITEM_KEYS.reduce((keys, key) => (key in change ? { ...keys, [key]: item(change[key]) } : keys), {}),
        ...FRAME_KEYS.reduce((keys, key) => (key in change ? { ...keys, [key]: frameItem(change[key]) } : keys), {}),
      }
    })
  }
  if (refusal) return refusal
  return { args: out, renamed }
}
