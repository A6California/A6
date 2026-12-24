// Characters that print as nothing but are not `\s` in JavaScript.
const INVISIBLE = /[​-‍⁠]/g

/**
 * A message with nothing to read: empty, whitespace, or invisible characters
 * only. Such a message never becomes an Em turn (client or server).
 */
export function isBlankMessage(text) {
  if (typeof text !== 'string') return !text
  return !text.replace(INVISIBLE, '').trim()
}
