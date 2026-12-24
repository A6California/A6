/**
 * A6 Canvas Engine — bezier handle length for curved lines.
 *
 * Shared by mind-map edges and curved arrows so both bend the same way.
 *
 * `along` is how far the far end sits in the direction the line leaves
 * (forward gap); `cross` is how far it sits sideways. A handle longer than the
 * forward gap makes the line overshoot and fold back, which reads as a hard
 * S-kink when two nodes sit close. So the handle is:
 *   - at least half the gap (a gentle ease out and in),
 *   - longer when the far end is far to the side (a rounder sweep),
 *   - never more than 3/4 of the gap (no overshoot, no kink).
 * When the far end is behind (`along <= 0`) the line has to loop around, so
 * the handle ramps smoothly from 0 at `along = 0` up to the caller's fallback
 * length over `behindRamp` instead of jumping discontinuously.
 */
export const CURVE_HANDLE = { min: 0.5, cross: 0.3, max: 0.75, behindRamp: 30 }

export function curveHandle(along, cross, fallback) {
  if (!Number.isFinite(along)) return fallback
  if (along <= 0) {
    const t = Math.min(1, -along / CURVE_HANDLE.behindRamp)
    return fallback * t * t * (3 - 2 * t)
  }
  const { min, cross: k, max } = CURVE_HANDLE
  return Math.min(along * max, Math.max(along * min, Math.abs(cross) * k))
}
