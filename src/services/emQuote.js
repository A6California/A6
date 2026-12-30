/**
 * A passage the person picked out of Em's reply, carried as a Markdown quote
 * at the top of their next message. Em reads it as a quote; the chat shows
 * it as a quiet line above what they wrote.
 */

/** Longest quote kept, in characters. A whole reply is what Put on board under the reply is for. */
export const QUOTE_MAX = 1200

/** Tidy picked text: no blank runs, no trailing space, capped. */
export function cleanQuote(text) {
  const tidy = String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return tidy.length > QUOTE_MAX ? `${tidy.slice(0, QUOTE_MAX - 1).trimEnd()}…` : tidy
}

/** The message Em gets: the quote as Markdown, then what the person wrote. */
export function quoteMessage(quote, text) {
  const body = String(text || '').trim()
  const clean = cleanQuote(quote)
  if (!clean) return body
  const quoted = clean.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n')
  return body ? `${quoted}\n\n${body}` : quoted
}

/** Split a sent message back into its leading quote and the rest, for showing it in the chat. */
export function splitQuote(message) {
  const text = String(message || '')
  const lines = text.split('\n')
  let n = 0
  while (n < lines.length && /^>( |$)/.test(lines[n])) n += 1
  if (!n) return { quote: '', rest: text }
  const quote = lines.slice(0, n).map((line) => line.replace(/^> ?/, '')).join('\n').trim()
  const rest = lines.slice(n).join('\n').replace(/^\n+/, '')
  return { quote, rest }
}

/** What Put on board sends: Em reads the board and picks the kind of item and its place. */
export const PUT_ON_BOARD_ASK = 'Put this on the board.'
