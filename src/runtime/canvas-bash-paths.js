/**
 * Where things are mounted in Em's sandbox, and how a shape id becomes a file
 * name there. On its own so the modules that fill the sandbox (the board's
 * files, the picture study) can share it without importing each other.
 */

export const ROOT = '/canvases'

/** Em's own libraries, read-only: the SVG construction kit. */
export const LIB_DIR = `${ROOT}/_lib`
export const SVG_KIT_FILE = `${LIB_DIR}/svgkit.mjs`

/** Pictures on the open board, studied for redrawing. */
export const IMAGES_DIR = `${ROOT}/_images`

/**
 * A shape id as one safe file name: anything outside [a-zA-Z0-9._-] and any
 * run of dots becomes "_", so an id can never nest or climb out of _computed/.
 */
export function safeFileStem(id) {
  return String(id ?? '').replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.{2,}/g, '_') || '_'
}
