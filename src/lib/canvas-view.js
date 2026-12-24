/**
 * How a person looks at a board: zoom/pan (camera) and background pattern.
 *
 * The local runtime owns this in app-data (`view/{canvasId}.json`), next to
 * the vault rather than inside it, so every window on the same vault (browser
 * tab, another port, the Mac app) sees the same view. Browser storage is only
 * a first-paint cache.
 */

/**
 * - cells = A1–L12 grid, off = none, dots = 20px lattice
 * - page  = single white A6 page on the grey backdrop
 * - pages = 2×3 grid of A6 pages with 80px gaps
 * @typedef {'cells' | 'off' | 'dots' | 'page' | 'pages'} BackgroundPattern
 */

/** @type {readonly BackgroundPattern[]} */
export const BACKGROUND_PATTERNS = ['cells', 'off', 'dots', 'page', 'pages']

/** @returns {value is BackgroundPattern} */
export function isBackgroundPattern(value) {
  return BACKGROUND_PATTERNS.includes(value)
}

/** @returns {{ x: number, y: number, z: number } | null} */
export function normalizeViewCamera(camera) {
  if (!camera || typeof camera !== 'object') return null
  const { x, y, z } = camera
  if (![x, y, z].every(Number.isFinite) || z <= 0) return null
  return { x, y, z }
}

/**
 * Pattern for a board: its own choice, else the last one the person picked
 * anywhere, else the built-in default.
 */
export function resolveBackgroundPattern({ background, lastBackground } = {}, fallback = 'cells') {
  if (isBackgroundPattern(background)) return background
  if (isBackgroundPattern(lastBackground)) return lastBackground
  return fallback
}
