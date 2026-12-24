// Card-level diff for sync v2 (A6-564), kept in step with HawkHill
// server/boards/v2/records.js (fieldsOf, diffFields, sameCardData).
//
// A card is one shape or page. Its fields are the top-level keys, except
// `props` and `meta`, which split one level deep (`props.text`). The server
// merges changes field by field, so the Mac must describe them the same way.

const NESTED_FIELDS = new Set(['props', 'meta'])

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

function sameValue(a, b) {
  return stableJson(a) === stableJson(b)
}

export function cardKey(kind, id) {
  return `${kind}:${id}`
}

/** Field paths of one card body: `x`, `type`, `props.text`, `meta.foo`. */
export function fieldsOf(data) {
  const out = new Map()
  if (!isPlainObject(data)) return out
  for (const [key, value] of Object.entries(data)) {
    if (key === 'id' || value === undefined) continue
    if (NESTED_FIELDS.has(key) && isPlainObject(value)) {
      for (const [sub, subValue] of Object.entries(value)) {
        if (subValue !== undefined) out.set(`${key}.${sub}`, subValue)
      }
      continue
    }
    out.set(key, value)
  }
  return out
}

/** Field changes that turn `before` into `after`, as a patch body. */
export function diffFields(before, after) {
  const a = fieldsOf(before)
  const b = fieldsOf(after)
  const set = {}
  const unset = []
  for (const [path, value] of b) {
    if (!a.has(path) || !sameValue(a.get(path), value)) set[path] = value
  }
  for (const path of a.keys()) if (!b.has(path)) unset.push(path)
  return { set, unset }
}

/** Same content, key order and `id` aside. */
export function sameCardData(a, b) {
  return sameValue({ ...a, id: undefined }, { ...b, id: undefined })
}

/** A board snapshot as cards: key → { kind, id, data }. */
export function cardsOfSnapshot(snapshot) {
  const out = new Map()
  for (const [kind, items] of [['page', snapshot?.pages], ['shape', snapshot?.shapes]]) {
    for (const [id, data] of Object.entries(items ?? {})) {
      if (isPlainObject(data)) out.set(cardKey(kind, id), { kind, id, data })
    }
  }
  return out
}
