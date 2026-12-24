/**
 * A6 Canvas Engine — Nanoid helper
 * Lightweight unique ID generator for shapes and pages.
 */
let counter = 0

export function nanoid(size = 8) {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  let id = ''
  const arr = new Uint8Array(size)
  crypto.getRandomValues(arr)
  for (let i = 0; i < size; i++) {
    id += chars[arr[i] % chars.length]
  }
  return `${id}${++counter}`
}

/**
 * Shape id in the form the canvas has always used: `shape:<unique>`.
 *
 * Replaces tldraw's `createShapeId()`, which was
 * `` `shape:${uniqueId()}` `` and nothing more. The prefix is kept because
 * `normalizeTldrawShape` passes ids straight through and
 * `emStreamService` matches on it, so ids created here are
 * indistinguishable from ids created before.
 *
 * @param {string} [id] use this suffix instead of generating one
 * @returns {string}
 */
export function createShapeId(id) {
  return `shape:${id ?? nanoid()}`
}
