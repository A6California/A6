/** Tiny TOML subset: key = "string" | number | true/false. No tables of tables. */

export function parseToml(text) {
  const out = {}
  for (const raw of String(text).split(/\r?\n/)) {
    if (raw.trim().startsWith('#')) continue
    const eq = raw.indexOf('=')
    if (eq < 1) continue
    const key = raw.slice(0, eq).trim()
    // A quoted value is read whole, so a `#` inside it (a URL fragment) is kept.
    const quoted = raw.slice(eq + 1).trim().match(/^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/)
    if (quoted) {
      out[key] = quoted[1].replace(/\\n/g, '\n').replace(/\\"/g, '"')
      continue
    }
    const value = raw.slice(eq + 1).replace(/#.*$/, '').trim()
    if (!key || !value) continue
    if (value === 'true') { out[key] = true; continue }
    if (value === 'false') { out[key] = false; continue }
    if (/^-?\d+$/.test(value)) { out[key] = Number(value); continue }
    out[key] = value
  }
  return out
}

export function stringifyToml(obj, header = '') {
  const lines = []
  if (header) lines.push(header, '')
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value === 'string') {
      // One value is one line: a line break in it would start a new key.
      lines.push(`${key} = "${value.replace(/[\r\n]+/g, ' ').replace(/"/g, '\\"')}"`)
    } else if (typeof value === 'boolean' || typeof value === 'number') {
      lines.push(`${key} = ${value}`)
    }
  }
  return lines.join('\n') + '\n'
}
