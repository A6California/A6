/**
 * parseMermaid — read the flowchart part of Mermaid into a plain graph.
 *
 * Em writes diagrams as Mermaid because it is short, familiar and says only
 * what connects to what. A6 never renders the Mermaid itself: this reads the
 * nodes, edges and groups, and the diagram layouts draw them as native,
 * editable shapes in the page's style.
 *
 * Supported: `flowchart`/`graph` with TD, TB, LR, RL, BT; node shapes
 * [box] (round) ([stadium]) ((circle)) {diamond} {{hex}} [[sub]] [(db)];
 * edges --> --- -.-> ==> <--> with |labels| or `-- label -->`; chains and
 * `&`; `subgraph … end`; `:::focus` or `class A focus` to mark a focal node;
 * `fa:fa-rocket` or `icon:rocket` at the start of a label puts an icon in the box.
 * Styling lines (classDef, style, linkStyle, click) are ignored: the style
 * card owns the look. Unknown lines become warnings, never errors.
 */

export const DIRECTIONS = ['TB', 'TD', 'LR', 'RL', 'BT']

const MAX_NODES = 24
const MAX_EDGES = 40
const LABEL_MAX = 80

// Longest openers first so `([` wins over `(` and `[[` over `[`.
const SHAPES = [
  { open: '([', close: '])', shape: 'stadium' },
  { open: '((', close: '))', shape: 'circle' },
  { open: '[[', close: ']]', shape: 'box' },
  { open: '[(', close: ')]', shape: 'box' },
  { open: '{{', close: '}}', shape: 'hexagon' },
  { open: '[/', close: '/]', shape: 'box' },
  { open: '[\\', close: '\\]', shape: 'box' },
  { open: '[', close: ']', shape: 'box' },
  { open: '(', close: ')', shape: 'round' },
  { open: '{', close: '}', shape: 'diamond' },
  { open: '>', close: ']', shape: 'box' },
]

const ID_RE = /^\s*([\p{L}\p{N}_]+)/u
// A model sometimes writes bare words as a node ("Big decision --> Today").
const FREE_RE = /^\s*([^\s[\](){}<>|&;=\-.:][^[\](){}<>|&;=:]*?)(?=\s*(?:<?-[-.]|<?==|&|$))/u
const EDGE_TEXT_RE = /^\s*(<?)(--|==|-\.)\s+([^|]+?)\s+(-{2,}|={2,}|\.-+)(>|o|x)?/
const EDGE_RE = /^\s*(<?)(-{2,}|={2,}|-\.+-?)(>|o|x)?\s*(?:\|([^|]*)\|)?/

function cleanLabel(raw) {
  let text = String(raw || '').trim()
  if (/^".*"$/s.test(text)) text = text.slice(1, -1)
  return text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .split('\n').map(line => line.trim()).filter(Boolean).join('\n')
    .slice(0, LABEL_MAX)
}

// Mermaid's `fa:fa-rocket Launch`, or `icon:rocket Launch`: an icon above the label.
const ICON_RE = /^(?:fa:fa-|icon:)([a-z0-9-]{1,40})\s*/i

function splitIcon(label) {
  const m = ICON_RE.exec(label || '')
  if (!m) return { label, icon: null }
  return { label: label.slice(m[0].length).trim() || m[1].replace(/-/g, ' '), icon: m[1].toLowerCase() }
}

function slug(text) {
  return String(text).trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_|_$/g, '').slice(0, 40) || 'n'
}

/** Read one node reference at the start of `src`. Returns { ref, rest } or null. */
function readNode(src) {
  let m = ID_RE.exec(src)
  let id
  let rest
  let label = null
  let icon = null
  let shape = 'box'
  if (m) {
    id = m[1]
    rest = src.slice(m[0].length)
    const after = rest.replace(/^\s+/, '')
    const kind = SHAPES.find(s => after.startsWith(s.open))
    if (kind) {
      const body = after.slice(kind.open.length)
      const end = body.indexOf(kind.close)
      if (end >= 0) {
        ;({ label, icon } = splitIcon(cleanLabel(body.slice(0, end))))
        shape = kind.shape
        rest = body.slice(end + kind.close.length)
      }
    } else if (/^[\p{L}\p{N}_]/u.test(after) && !/^(-|=|&)/.test(after)) {
      // "Big decision" — more words follow the id: read as one free label.
      m = null
    }
  }
  if (!m) {
    const free = FREE_RE.exec(src)
    if (!free) return null
    const text = cleanLabel(free[1])
    if (!text) return null
    ;({ label, icon } = splitIcon(text))
    id = slug(label)
    rest = src.slice(free[0].length)
  }
  let cls = null
  const clsMatch = /^:::([\w-]+)/.exec(rest)
  if (clsMatch) {
    cls = clsMatch[1]
    rest = rest.slice(clsMatch[0].length)
  }
  return { ref: { id, label, shape, cls, icon }, rest }
}

/** Read a group of nodes joined by `&`. */
function readNodeGroup(src) {
  const refs = []
  let rest = src
  for (;;) {
    const got = readNode(rest)
    if (!got) return refs.length ? { refs, rest } : null
    refs.push(got.ref)
    rest = got.rest
    const amp = /^\s*&/.exec(rest)
    if (!amp) return { refs, rest }
    rest = rest.slice(amp[0].length)
  }
}

function readEdge(src) {
  let m = EDGE_TEXT_RE.exec(src)
  if (m) {
    const line = m[2] === '==' ? 'thick' : m[2] === '-.' ? 'dotted' : 'solid'
    return { edge: { label: cleanLabel(m[3]), line, head: m[5] || null, both: m[1] === '<' }, rest: src.slice(m[0].length) }
  }
  m = EDGE_RE.exec(src)
  if (!m) return null
  const op = m[2]
  const line = op.startsWith('=') ? 'thick' : op.includes('.') ? 'dotted' : 'solid'
  return { edge: { label: cleanLabel(m[4] || ''), line, head: m[3] || null, both: m[1] === '<' }, rest: src.slice(m[0].length) }
}

/**
 * Parse Mermaid flowchart text.
 * @returns {{ ok: boolean, direction: string|null, nodes: Array, edges: Array, groups: Array, warnings: string[], error?: string }}
 */
export function parseMermaid(source) {
  const warnings = []
  const nodes = new Map()
  const edges = []
  const groups = []
  let direction = null
  const stack = []

  const touch = (ref) => {
    const existing = nodes.get(ref.id)
    if (existing) {
      if (ref.label != null && (existing.label === existing.id || existing.implicit)) {
        existing.label = ref.label
        existing.shape = ref.shape
        existing.implicit = false
      }
      if (ref.icon && !existing.icon) existing.icon = ref.icon
      if (ref.cls) existing.classes.add(ref.cls)
      return existing
    }
    if (nodes.size >= MAX_NODES) return null
    const node = {
      id: ref.id,
      label: ref.label ?? ref.id.replace(/_/g, ' '),
      shape: ref.shape,
      classes: new Set(ref.cls ? [ref.cls] : []),
      order: nodes.size,
      implicit: ref.label == null,
      icon: ref.icon || null,
    }
    nodes.set(ref.id, node)
    if (stack.length) stack[stack.length - 1].members.push(ref.id)
    return node
  }

  const text = String(source || '').replace(/\r\n?/g, '\n').slice(0, 6000)
  const statements = text.split('\n').flatMap(line => line.split(';'))
  for (const rawLine of statements) {
    const line = rawLine.replace(/%%.*$/, '').trim()
    if (!line) continue
    let m = /^(?:flowchart|graph)\b\s*(\w+)?/i.exec(line)
    if (m) {
      const dir = String(m[1] || '').toUpperCase()
      direction = DIRECTIONS.includes(dir) ? (dir === 'TD' ? 'TB' : dir) : direction
      continue
    }
    m = /^direction\s+(\w+)/i.exec(line)
    if (m) {
      const dir = m[1].toUpperCase()
      if (!stack.length && DIRECTIONS.includes(dir)) direction = dir === 'TD' ? 'TB' : dir
      continue
    }
    m = /^subgraph\s+(.+)$/i.exec(line)
    if (m) {
      const head = m[1].trim()
      const titled = /^([\p{L}\p{N}_]+)\s*\[(.*)\]$/u.exec(head)
      stack.push({ id: titled ? titled[1] : slug(head), title: cleanLabel(titled ? titled[2] : head), members: [] })
      continue
    }
    if (/^end$/i.test(line)) {
      const g = stack.pop()
      if (g && g.members.length) groups.push(g)
      continue
    }
    m = /^class\s+([\w,\s]+?)\s+([\w-]+)$/i.exec(line)
    if (m) {
      for (const id of m[1].split(',').map(s => s.trim())) nodes.get(id)?.classes.add(m[2])
      continue
    }
    if (/^(classDef|style|linkStyle|click|accTitle|accDescr|title)\b/i.test(line)) continue
    if (/^(sequenceDiagram|mindmap|timeline|stateDiagram|erDiagram|journey|gantt|pie|classDiagram)\b/i.test(line)) {
      return { ok: false, direction, nodes: [], edges: [], groups: [], warnings, error: `Only Mermaid flowcharts are drawn as styled diagrams; "${line.split(/\s/)[0]}" is not supported. Write it as a flowchart.` }
    }

    // A statement: group (edge group)*
    let got = readNodeGroup(line)
    if (!got) {
      warnings.push(`Skipped a line Mermaid flowchart syntax does not cover: "${line.slice(0, 60)}"`)
      continue
    }
    let prev = got.refs.map(touch).filter(Boolean)
    let rest = got.rest
    while (rest.trim()) {
      const e = readEdge(rest)
      if (!e) {
        warnings.push(`Ignored trailing text: "${rest.trim().slice(0, 40)}"`)
        break
      }
      got = readNodeGroup(e.rest)
      if (!got) {
        warnings.push(`An edge has no target: "${line.slice(0, 60)}"`)
        break
      }
      const next = got.refs.map(touch).filter(Boolean)
      for (const a of prev) {
        for (const b of next) {
          if (edges.length >= MAX_EDGES) break
          edges.push({ from: a.id, to: b.id, label: e.edge.label, line: e.edge.line, head: e.edge.head === '>' || e.edge.head === 'x' || e.edge.head === 'o' ? e.edge.head : null, both: e.edge.both })
        }
      }
      prev = next
      rest = got.rest
    }
  }
  while (stack.length) {
    const g = stack.pop()
    if (g.members.length) groups.push(g)
  }

  if (nodes.size === 0) return { ok: false, direction, nodes: [], edges: [], groups: [], warnings, error: 'The Mermaid text has no nodes.' }
  if (nodes.size >= MAX_NODES) warnings.push(`Diagrams keep at most ${MAX_NODES} nodes; split the rest onto another page.`)
  return {
    ok: true,
    direction,
    nodes: [...nodes.values()].map(n => ({ id: n.id, label: n.label, shape: n.shape, focus: n.classes.has('focus') || n.classes.has('focal') || n.classes.has('highlight'), order: n.order, ...(n.icon ? { icon: n.icon } : {}) })),
    edges,
    groups,
    warnings,
  }
}
