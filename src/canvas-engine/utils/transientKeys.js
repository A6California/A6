/**
 * Synchronous keyboard state for pointer handlers (refs update before pointerdown).
 * Space = temporary pan (Figma / FigJam style) while held.
 * Alt/Option = resize from center (crop inset from all sides). Tracked here
 * because some pointer events drop `altKey` (Linux WM, synthetic events).
 */
export const transientKeys = {
  spacePan: false,
  alt: false,
}
