export function formatSettingsError(error) {
  const text = String(error || '').trim()
  if (!text) return ''
  if (/cannot find module/i.test(text) || /\.asar\b/i.test(text)) {
    return 'This A6.app build is missing a packaged file, so Save cannot run. Quit A6.app and any a6 serve on port 7340, then from a checkout: npm install && npm run desktop.'
  }
  return text
}

const RAW_INTERNAL_ERROR_RE = /\b(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError)\b|\bis not iterable\b|\bCannot read propert|\n\s*at\s+\S+/i

export function formatEmError(error) {
  const raw = String(error || '').trim()
  const humanized = formatSettingsError(raw)
  if (!raw) return 'Em ran into an issue. The board is unchanged.'
  if (humanized !== raw) return humanized
  if (raw.length > 160 || /\/(Users|Applications|node_modules|app\.asar)\b/i.test(raw) || RAW_INTERNAL_ERROR_RE.test(raw)) {
    return 'Em ran into an issue. The board is unchanged. Try again, or check Settings.'
  }
  return humanized
}

function namedInputValue(form, name) {
  if (!form || typeof form.elements?.namedItem !== 'function') return ''
  const el = form.elements.namedItem(name)
  if (el && typeof el.value === 'string' && el.value.trim()) return el.value
  return ''
}

function formDataValue(form, name) {
  let data = null
  if (form instanceof FormData) data = form
  else if (form) {
    try { data = new FormData(form) } catch { data = null }
  }
  const raw = data?.get?.(name)
  return raw != null && String(raw).trim() ? String(raw) : ''
}

/**
 * The key a secret field holds when it is saved. A password manager can fill
 * the input without React seeing it, so the live input wins over state.
 */
export function secretFromForm(form, name, draft = '') {
  return String(namedInputValue(form, name) || formDataValue(form, name) || draft || '').trim()
}
