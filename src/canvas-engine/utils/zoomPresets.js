/**
 * Discrete zoom presets for toolbar / keyboard. Short list — no scroll in menu.
 * Scroll/pinch zoom stays continuous.
 */

const MIN_Z = 0.05
const MAX_Z = 8

/** Toolbar / keyboard +/- : multiply or divide by this each step (~15% per click vs prior preset jumps). */
const ZOOM_STEP_MULT = 1.15

/** Ascending zoom factors (1 = 100%) — discrete steps: 10% … 200% */
export const ZOOM_PRESETS = [
  0.1, 0.25, 0.5, 1, 2,
].filter((z) => z >= MIN_Z && z <= MAX_Z)

/**
 * Meaningful double-tap zoom-in stops (coarser than toolbar presets).
 * Ladder: … → 25% → 100% → 200% → stop (no action at/above 200%).
 */
export const DOUBLE_TAP_ZOOM_STOPS = [0.25, 1, 2]

/** How close (as a fraction) a zoom must be to a stop to count as at it. */
const STOP_TOLERANCE = 1e-4

/**
 * Next zoom for toolbar +/- and Cmd/Ctrl +/- — multiplicative steps (15% per step).
 * @param {number} currentZ
 * @param {number} direction  Store: negative = zoom in (larger z), positive = zoom out
 */
export function nextZoomByStep(currentZ, direction) {
  if (direction < 0) {
    return Math.min(MAX_Z, currentZ * ZOOM_STEP_MULT)
  }
  return Math.max(MIN_Z, currentZ / ZOOM_STEP_MULT)
}

/**
 * Next meaningful double-tap zoom-in target, or null when already at/above 200%.
 * Examples: 5%→25%, 11%→25%, 43%→100%, 100%→200%, 200%→null.
 * @param {number} currentZ
 * @returns {number|null}
 */
export function nextDoubleTapZoom(currentZ) {
  const z = Number(currentZ)
  if (!Number.isFinite(z)) return DOUBLE_TAP_ZOOM_STOPS[0]
  // A zoom within 0.01% of a stop counts as at that stop. The camera can sit a
  // hair under a stop when a second double-tap lands on the last frame of the
  // zoom animation (e.g. 0.99999999 instead of 1); without this the next stop
  // would be the same 100% again and the double-tap would do nothing.
  const next = DOUBLE_TAP_ZOOM_STOPS.find((p) => p > z * (1 + STOP_TOLERANCE))
  return next ?? null
}

/** Next preset from the short list — legacy helper; step zoom uses {@link nextZoomByStep}. */
export function nextPresetZoom(currentZ, direction) {
  const list = ZOOM_PRESETS
  if (direction < 0) {
    const next = list.find((p) => p > currentZ + 1e-9)
    return next ?? list[list.length - 1]
  }
  const rev = [...list].reverse()
  const prev = rev.find((p) => p < currentZ - 1e-9)
  return prev ?? list[0]
}
