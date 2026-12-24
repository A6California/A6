/**
 * A6 Canvas Engine — Mind-Map D2 Serialization
 *
 * D2 is the canonical text representation of a map (PLAN.md M2): how Em and
 * any external agent reads structure. We use D2's nested-containment form —
 * the most legible shape for an LLM ("Strategy contains Positioning, Pricing").
 *
 * Scope: D2 encodes STRUCTURE + LABELS only (hierarchy + sibling order). That is
 * exactly the round-trip guarantee in the brief ("export → import reproduces the
 * same structure; layout may re-derive"). Runtime state (author, pinned,
 * collapsed) is NOT part of the canonical text — it travels beside the D2 as a
 * key→node table (see `d2KeyTable`), which M3's read_map returns so Em can map
 * a legible key back to a real node id.
 *
 * Keys are deterministic ordinals (n0, n1, … in DFS order) so export is stable
 * and round-trips byte-for-byte. We ship a tiny purpose-built serializer/parser
 * for this D2 subset rather than pulling the full D2 toolchain.
 */
import { mm, labelOf, getRoots, childrenOf } from './graphCore.js'

function asMap(shapes) {
  if (!Array.isArray(shapes)) return shapes
  const m = {}
  for (const s of shapes) m[s.id] = s
  return m
}

function quote(label) {
  return `"${String(label).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`
}

const UNESCAPE = { n: '\n', '"': '"', '\\': '\\' }

function unquote(s) {
  return s.replace(/\\([n"\\])/g, (_, ch) => UNESCAPE[ch])
}

/**
 * Depth-first walk of a map (or a subtree), assigning stable ordinal keys.
 * @returns {Array<{ key, id, label, depth, parentKey, hasChildren }>}
 */
export function walkMap(shapes, mapId, opts = {}) {
  const map = asMap(shapes)
  const roots = opts.rootId ? [map[opts.rootId]].filter(Boolean) : getRoots(map, mapId)
  const effMapId = opts.rootId && map[opts.rootId] ? mm(map[opts.rootId]).mapId : mapId
  const out = []
  let n = 0
  const walk = (node, depth, parentKey) => {
    const key = `n${n++}`
    const kids = childrenOf(map, effMapId, node.id)
    out.push({ key, id: node.id, label: labelOf(node), depth, parentKey, hasChildren: kids.length > 0 })
    for (const c of kids) walk(c, depth + 1, key)
  }
  for (const r of roots) walk(r, 0, null)
  return out
}

/**
 * Export a map (or subtree via opts.rootId) to canonical D2 text.
 * @returns {string}
 */
export function exportD2(shapes, mapId, opts = {}) {
  const map = asMap(shapes)
  const roots = opts.rootId ? [map[opts.rootId]].filter(Boolean) : getRoots(map, mapId)
  if (!roots.length) return ''
  const effMapId = opts.rootId && map[opts.rootId] ? mm(map[opts.rootId]).mapId : mapId

  // Header is a stable marker only — the mapId is A6-internal identity, not part
  // of the canonical structure, so it's kept out of the text (read_map supplies
  // it out-of-band). This makes export deterministic and round-trips exact.
  const lines = ['# A6 mind-map']
  let n = 0
  const walk = (node, depth) => {
    const indent = '  '.repeat(depth)
    const key = `n${n++}`
    const label = quote(labelOf(node))
    const kids = childrenOf(map, effMapId, node.id)
    if (kids.length) {
      lines.push(`${indent}${key}: ${label} {`)
      for (const c of kids) walk(c, depth + 1)
      lines.push(`${indent}}`)
    } else {
      lines.push(`${indent}${key}: ${label}`)
    }
  }
  for (const r of roots) walk(r, 0)
  return lines.join('\n') + '\n'
}

/**
 * Human-friendly indented outline of a map (no keys/braces) — the natural text
 * form for "copy as text" and for plain-text snapshots. Collapsed subtrees are
 * still included (text export shows everything).
 * @returns {string}
 */
export function exportOutline(shapes, mapId, opts = {}) {
  const rows = walkMap(shapes, mapId, opts)
  const bullet = opts.bullet ?? '- '
  return rows
    .map(r => `${'  '.repeat(r.depth)}${bullet}${r.label}`)
    .join('\n')
}

/**
 * Key→node table aligned with exportD2's ordinal keys (same DFS order). Lets a
 * caller (read_map) hand Em legible keys plus the metadata + real ids needed
 * to act on specific nodes.
 * @returns {Array<{ key, id, label, author, pinned, collapsed, parentKey }>}
 */
export function d2KeyTable(shapes, mapId, opts = {}) {
  const map = asMap(shapes)
  return walkMap(map, mapId, opts).map(({ key, id, label, parentKey }) => {
    const meta = mm(map[id]) || {}
    return {
      key,
      id,
      label,
      author: meta.author,
      pinned: !!meta.pinned,
      collapsed: !!meta.collapsed,
      parentKey,
    }
  })
}

/**
 * Parse the D2 subset into a nested tree of `{ label, children }`. Unrecognized
 * lines (comments, blanks, anything outside the subset) are ignored so external
 * D2 that uses connection syntax won't hard-fail — it simply yields whatever
 * declarations it can read.
 * @returns {Array<{ label: string, children: [] }>} root nodes
 */
export function parseD2(text) {
  const roots = []
  const stack = [{ children: roots }]
  const lineRe = /^([^:{}]+):\s*"((?:[^"\\]|\\.)*)"\s*(\{)?\s*$/
  for (const raw of String(text).split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    if (line === '}') {
      if (stack.length > 1) stack.pop()
      continue
    }
    const m = line.match(lineRe)
    if (!m) continue
    const node = { label: unquote(m[2]), children: [] }
    stack[stack.length - 1].children.push(node)
    if (m[3] === '{') stack.push(node)
  }
  return roots
}
