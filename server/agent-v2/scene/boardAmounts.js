/**
 * Money on the board, added up in code.
 *
 * Em Policy P7: facts are checked in code. Asked for the total of nine expense
 * notes, Em added them in her head and was $65 off; asked for a subtotal per
 * column, she wrote one onto a frame that counted an item twice (test run
 * 2026-11-21, S10). A model adding numbers is a guess. So the board itself
 * says what its amounts add up to:
 *
 * - `describeBoardAmounts`: lines for the live scene. Every item that shows
 *   one amount, the sum, and the sum inside each frame.
 * - `findSumProblems`: an edit's problems. A frame whose label names one
 *   amount that is not what its items add up to, or a "total" item that is
 *   not what the items beside it add up to.
 *
 * Only items with exactly one amount count: a table or a note that lists
 * several numbers is not one expense. Currencies are added up apart.
 */

const CODES = '(?<![A-Za-z])(?:kr\\.?|NOK|SEK|DKK|USD|EUR|GBP)(?![A-Za-z])'
const SYMBOLS = '[$€£¥]'
const CURRENCY = `(?:${SYMBOLS}|${CODES})`
const NUMBER = '\\d{1,3}(?:[, ]\\d{3})+(?:[.,]\\d{1,2})?(?!\\d)|\\d+(?:[.,]\\d+)?'
const AMOUNT = new RegExp(`(${CURRENCY})\\s?(${NUMBER})|(${NUMBER})\\s?(${CURRENCY})`, 'gi')
const TOTAL_WORDS = /\b(?:sub-?total|total|sum)\b/i

const CURRENCY_NAMES = { usd: '$', eur: '€', gbp: '£', nok: 'kr', sek: 'kr', dkk: 'kr', kr: 'kr', 'kr.': 'kr' }
const NOT_ITEMS = new Set(['arrow', 'line', 'connector', 'image', 'draw', 'frame'])

export const AMOUNT_LIMITS = Object.freeze({ items: 30, frames: 8, text: 40 })

function currencyOf(raw) {
  const key = String(raw).toLowerCase()
  return CURRENCY_NAMES[key] || raw
}

/** "1,200.50" → 1200.5; "85,50" → 85.5; "1 200" → 1200. */
export function parseNumber(raw) {
  const text = String(raw).replace(/\s/g, '')
  if (text.includes(',') && text.includes('.')) return Number(text.replace(/,/g, ''))
  if (/,\d{3}(?:,\d{3})*$/.test(text)) return Number(text.replace(/,/g, ''))
  return Number(text.replace(',', '.'))
}

/** Every amount with a currency in a piece of text. */
export function amountsInText(text) {
  const out = []
  for (const match of String(text || '').matchAll(AMOUNT)) {
    const value = parseNumber(match[2] ?? match[3])
    if (Number.isFinite(value)) out.push({ value, currency: currencyOf(match[1] ?? match[4]) })
  }
  return out
}

const plain = value => String(value ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim()

/** The words a person reads on an item: its body, else its label or title. */
export function itemWords(shape) {
  const props = shape?.props || {}
  const body = props.content || props.text || props.htmlContent
  return plain(body || props.label || props.title || props.name || shape?.label || shape?.content || '')
}

function frameWords(shape) {
  const props = shape?.props || {}
  return plain(props.label || props.title || props.name || shape?.meta?.name || '')
}

const listOf = shapes => (Array.isArray(shapes) ? shapes : Object.values(shapes || {})).filter(s => s && s.id)

/** Items that show exactly one amount: { id, parentId, value, currency, text, total }. */
export function amountItems(shapes) {
  const out = []
  for (const shape of listOf(shapes)) {
    if (NOT_ITEMS.has(shape.type)) continue
    const text = itemWords(shape)
    const found = amountsInText(text)
    if (found.length !== 1) continue
    out.push({ id: shape.id, parentId: shape.parentId || null, ...found[0], text, total: TOTAL_WORDS.test(text) })
  }
  return out
}

const cents = value => Math.round(value * 100)

export function formatAmount(value, currency) {
  const fixed = Math.abs(cents(value)) % 100 === 0 ? 0 : 2
  const number = value.toLocaleString('en-US', { minimumFractionDigits: fixed, maximumFractionDigits: 2 })
  return currency === 'kr' ? `${number} kr` : `${currency}${number}`
}

function sumOf(items) {
  return items.reduce((acc, item) => acc + cents(item.value), 0) / 100
}

function byCurrency(items) {
  const groups = new Map()
  for (const item of items) {
    if (!groups.has(item.currency)) groups.set(item.currency, [])
    groups.get(item.currency).push(item)
  }
  return groups
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

function frameLines(items, shapesById, currency) {
  const parents = [...new Set(items.map(item => item.parentId))]
  if (parents.length < 2 && parents[0] == null) return []
  return parents.slice(0, AMOUNT_LIMITS.frames).map((parentId) => {
    const inside = items.filter(item => item.parentId === parentId)
    const name = parentId && shapesById.get(parentId) ? frameWords(shapesById.get(parentId)) : ''
    const where = parentId == null ? 'Not in a frame' : `In ${name ? `"${clip(name, AMOUNT_LIMITS.text)}"` : 'an unnamed frame'}`
    return `${where}: ${inside.length} item${inside.length === 1 ? '' : 's'}, ${formatAmount(sumOf(inside), currency)}.`
  })
}

/**
 * Lines for the live scene, or [] when fewer than two items show an amount in
 * the same currency. Items that call themselves a total are listed but not
 * added in.
 */
export function describeBoardAmounts(shapes) {
  const list = listOf(shapes)
  const shapesById = new Map(list.map(s => [s.id, s]))
  const lines = []
  for (const [currency, all] of byCurrency(amountItems(list))) {
    const items = all.filter(item => !item.total)
    if (items.length < 2) continue
    const shown = items.slice(0, AMOUNT_LIMITS.items).map(item => clip(item.text, AMOUNT_LIMITS.text))
    const more = items.length > shown.length ? `; +${items.length - shown.length} more` : ''
    lines.push(`${items.length} items show one amount each, ${formatAmount(sumOf(items), currency)} in all: ${shown.join('; ')}${more}.`)
    lines.push(...frameLines(items, shapesById, currency))
    for (const total of all.filter(item => item.total)) {
      lines.push(`"${clip(total.text, AMOUNT_LIMITS.text)}" calls itself a total; it is not added in.`)
    }
  }
  return lines.length ? ['### Amounts on the board (added up by A6)', ...lines] : []
}

function frameSumProblems(list, items) {
  const out = []
  for (const frame of list) {
    const label = amountsInText(frameWords(frame))
    if (label.length !== 1) continue
    const inside = items.filter(item => item.parentId === frame.id && item.currency === label[0].currency && !item.total)
    if (!inside.length || cents(sumOf(inside)) === cents(label[0].value)) continue
    out.push({
      rule: 'sum',
      ids: [frame.id, ...inside.map(item => item.id)],
      message: `${frame.id} "${clip(frameWords(frame), AMOUNT_LIMITS.text)}" says ${formatAmount(label[0].value, label[0].currency)}, but the ${inside.length} amount${inside.length === 1 ? '' : 's'} inside it add up to ${formatAmount(sumOf(inside), label[0].currency)}`,
    })
  }
  return out
}

function totalItemProblems(items) {
  const out = []
  for (const total of items.filter(item => item.total)) {
    const beside = items.filter(item => !item.total && item.id !== total.id && item.parentId === total.parentId && item.currency === total.currency)
    if (beside.length < 2 || cents(sumOf(beside)) === cents(total.value)) continue
    out.push({
      rule: 'sum',
      ids: [total.id, ...beside.map(item => item.id)],
      message: `${total.id} "${clip(total.text, AMOUNT_LIMITS.text)}" says ${formatAmount(total.value, total.currency)}, but the ${beside.length} amounts beside it add up to ${formatAmount(sumOf(beside), total.currency)}`,
    })
  }
  return out
}

/** Sums the board states that its own items contradict. */
export function findSumProblems(shapes) {
  const list = listOf(shapes)
  const items = amountItems(list)
  if (!items.length) return []
  return [...frameSumProblems(list, items), ...totalItemProblems(items)]
}
