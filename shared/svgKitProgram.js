/**
 * The construction-kit program saved inside an SVG graphic's source
 * (shared/svgKit.js writes it; see stage()). No imports, so the canvas can
 * read it too: the kit itself needs `fs` and stays on the runtime side.
 *
 *   <metadata id="a6-kit" data-drawn="fnv1a:…"><![CDATA[ …the script… ]]></metadata>
 *
 * data-drawn fingerprints the markup the program drew. When a person edits the
 * markup by hand afterwards, the fingerprint no longer matches, and Em is told
 * before she re-runs the program over their work.
 */

const OPEN = /<metadata id="a6-kit"(?: data-drawn="([^"]*)")?><!\[CDATA\[/
export const KIT_PROGRAM_CLOSE = ']]></metadata>'
const SPLIT_CDATA_END = ']]]]><![CDATA[>'

/** Stable non-cryptographic fingerprint (the same recipe as computedObject.js). */
export function fingerprint(text) {
  let hash = 2166136261
  const value = String(text ?? '')
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `fnv1a:${(hash >>> 0).toString(16).padStart(8, '0')}`
}

function locate(svg) {
  const text = String(svg ?? '')
  const open = OPEN.exec(text)
  if (!open) return null
  const bodyFrom = open.index + open[0].length
  const to = text.indexOf(KIT_PROGRAM_CLOSE, bodyFrom)
  return to < 0 ? null : { text, from: open.index, bodyFrom, to, drawn: open[1] || null }
}

/** The source without its saved program: what is drawn, measured and copied out. */
export function withoutProgram(svg) {
  const found = locate(svg)
  if (!found) return String(svg ?? '')
  return `${found.text.slice(0, found.from).replace(/\n$/, '')}${found.text.slice(found.to + KIT_PROGRAM_CLOSE.length)}`
}

/**
 * The saved program, or null when the source was not drawn with the kit.
 * @returns {{ program: string, editedByHand: boolean } | null}
 */
export function readProgram(svg) {
  const found = locate(svg)
  if (!found) return null
  return {
    program: found.text.slice(found.bodyFrom, found.to).split(SPLIT_CDATA_END).join(']]>'),
    editedByHand: Boolean(found.drawn) && found.drawn !== fingerprint(withoutProgram(svg)),
  }
}

/** Markup with a program saved inside it, fingerprinted. The kit carries its own copy of this (a test pins them equal). */
export function withProgram(markup, program) {
  const clean = withoutProgram(markup)
  const at = clean.lastIndexOf('</svg>')
  if (at < 0) return clean
  const block = `<metadata id="a6-kit" data-drawn="${fingerprint(clean)}"><![CDATA[${String(program).split(']]>').join(SPLIT_CDATA_END)}${KIT_PROGRAM_CLOSE}`
  return `${clean.slice(0, at)}${block}\n${clean.slice(at)}`
}

// ── Named values: what a person can tweak without reading the program ──────

const DECLARATOR = /(\b[A-Za-z_$][\w$]*)\s*=\s*(-?\d+(?:\.\d+)?|'[^'\n\\]*'|"[^"\n\\]*")\s*(?=,|;|$)/g
const HEX_COLOUR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i

/**
 * The named values a kit program declares at its top level: every
 * `const name = <number or 'text'>` written at the start of a line. These are
 * the sizes, weights and colours Em put a name to so they can be changed.
 * @returns {{ name: string, kind: 'number'|'colour'|'text', value: number|string, at: number, length: number }[]}
 *   `at` and `length` locate the literal in the program text.
 */
export function kitValues(program) {
  const text = String(program ?? '')
  const values = []
  const seen = new Set()
  let offset = 0
  for (const line of text.split('\n')) {
    const head = /^const\s+/.exec(line)
    if (head) {
      for (const m of line.slice(head[0].length).matchAll(DECLARATOR)) {
        if (seen.has(m[1])) continue
        seen.add(m[1])
        const raw = m[2]
        const quoted = raw[0] === "'" || raw[0] === '"'
        const value = quoted ? raw.slice(1, -1) : Number(raw)
        values.push({
          name: m[1],
          kind: !quoted ? 'number' : HEX_COLOUR.test(value) ? 'colour' : 'text',
          value,
          at: offset + head[0].length + m.index + m[0].indexOf(raw),
          length: raw.length,
        })
      }
    }
    offset += line.length + 1
  }
  return values
}

/** The program with one named value changed, or unchanged when there is no such value or the new one does not fit its kind. */
export function setKitValue(program, name, value) {
  const text = String(program ?? '')
  const found = kitValues(text).find(entry => entry.name === name)
  if (!found) return text
  let literal
  if (found.kind === 'number') {
    if (!Number.isFinite(Number(value)) || String(value).trim() === '') return text
    literal = String(Number(value))
  } else {
    const clean = String(value)
    if (/['"\\\n]/.test(clean) || (found.kind === 'colour' && !HEX_COLOUR.test(clean))) return text
    literal = `'${clean}'`
  }
  return `${text.slice(0, found.at)}${literal}${text.slice(found.at + found.length)}`
}

const unescapeXml = text => text.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

/**
 * The intended design saved in a kit-drawn graphic: one line for the whole
 * (`part: null`) and one per part that has one, in drawing order. These say
 * what each part is and what must stay true through an edit.
 * @param {string} markup
 * @returns {{ part: string | null, intent: string }[]}
 */
export function kitIntents(markup) {
  const out = []
  for (const tag of String(markup || '').match(/<(?:svg|path|text)\b[^>]*\sdata-intent="[^"]*"[^>]*>/g) || []) {
    const intent = unescapeXml(tag.match(/\sdata-intent="([^"]*)"/)[1])
    const id = tag.startsWith('<svg') ? null : (tag.match(/\sid="([^"]*)"/) || [])[1] || null
    out.push({ part: id, intent })
  }
  return out
}
