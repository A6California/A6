/**
 * The nav sidebar pushed the canvas frame; `detail` is `{ dx, dy }` in screen
 * px. The camera is anchored to the frame's top-left corner, so the board
 * would slide by the same distance. Dispatched from a layout effect so the
 * canvas pans back in the same commit, before the browser paints.
 */
export const CANVAS_FRAME_MOVED_EVENT = 'a6:canvas-frame-moved'

/** Camera that keeps every point on screen after the frame's origin moves by (dx, dy) screen px. Zoom is unchanged. */
export function cameraForFrameShift(camera, dx, dy) {
  const z = camera.z || 1
  return { x: camera.x - dx / z, y: camera.y - dy / z, z: camera.z }
}
