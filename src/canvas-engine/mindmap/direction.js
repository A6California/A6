/**
 * A6 Canvas Engine — Mind-Map grow direction
 *
 * A map grows one way. That is the whole setting — not a per-node side, not a
 * structure gallery. Three tidy trees (plus the existing radial mode):
 *
 *   right  — Map. Today's left-to-right branches.
 *   down   — Tree. Org-chart / breakdown. Children hang below.
 *   roots  — stored as 'up'. The idea sits at the bottom; foundations rise.
 *
 * Stored on the primary root as `meta.mindmap.direction`. Missing = 'right',
 * so every existing map keeps its current look.
 */

export const GROW_RIGHT = 'right'
export const GROW_DOWN = 'down'
export const GROW_UP = 'up'

export const GROW_DIRECTIONS = [GROW_RIGHT, GROW_DOWN, GROW_UP]

/** User-facing names. Icons in the context menu use these words. */
export const GROW_LABEL = {
  right: 'Map',
  down: 'Tree',
  up: 'Roots',
}

/**
 * Parse an Em / UI value. Unknown → null (callers decide whether to default
 * or error). `tree` is NOT an alias of down — that word already means
 * layoutMode (tree vs radial).
 */
export function parseDirection(value) {
  const v = String(value || '').toLowerCase().trim()
  if (v === 'right' || v === 'map' || v === 'ltr') return GROW_RIGHT
  if (v === 'down') return GROW_DOWN
  if (v === 'up' || v === 'roots' || v === 'root') return GROW_UP
  return null
}

/** Missing or unknown → right (backward compatible). */
export function normalizeDirection(value) {
  return parseDirection(value) ?? GROW_RIGHT
}

export function isVerticalDirection(direction) {
  const dir = normalizeDirection(direction)
  return dir === GROW_DOWN || dir === GROW_UP
}

/**
 * Arrow grammar follows the growth, matching XMind / Whimsical muscle memory
 * once the map is no longer left-to-right:
 *   siblings travel across the row, into/out travel along the branch.
 */
export function navKeysForDirection(direction) {
  const dir = normalizeDirection(direction)
  if (dir === GROW_DOWN) {
    return { siblingPrev: 'ArrowLeft', siblingNext: 'ArrowRight', into: 'ArrowDown', out: 'ArrowUp' }
  }
  if (dir === GROW_UP) {
    return { siblingPrev: 'ArrowLeft', siblingNext: 'ArrowRight', into: 'ArrowUp', out: 'ArrowDown' }
  }
  return { siblingPrev: 'ArrowUp', siblingNext: 'ArrowDown', into: 'ArrowRight', out: 'ArrowLeft' }
}

/**
 * Pre-layout spawn so a new child does not flash at the origin. Mirrors
 * placeAddedNode's first-child slot (parent + depth gap).
 *
 * @param {{ x: number, y: number, w?: number, h?: number }} parent
 * @param {string} direction
 * @param {{ w?: number, h?: number }} [child]
 */
export function childSpawnPoint(parent, direction, child = {}) {
  const dir = normalizeDirection(direction)
  const pw = parent.w ?? 168
  const ph = parent.h ?? 44
  const ch = child.h ?? 44
  if (dir === GROW_DOWN) {
    return { x: parent.x, y: parent.y + ph + 80 }
  }
  if (dir === GROW_UP) {
    return { x: parent.x, y: parent.y - ch - 80 }
  }
  return { x: parent.x + pw + 80, y: parent.y }
}
