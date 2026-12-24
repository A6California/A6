/**
 * Which pen strokes belong together. Pure and browser-safe.
 *
 * Handwriting is hundreds of `draw` shapes. The ink summary queue
 * (src/canvas-engine/services/inkRegionSummaryQueue.js) and Em's glance
 * (shared/glanceArea.js) group them the same way, so both mean the same
 * piece of writing.
 */

/** Strokes whose boxes are at most this far apart (board px) are one region. */
export const INK_CLUSTER_GAP = 200

/**
 * Cluster draw shapes into spatial regions.
 * Uses single-linkage clustering: two shapes are in the same region if their
 * bounding boxes are within INK_CLUSTER_GAP px of each other.
 */
export function clusterInkRegions(drawShapes) {
  if (!drawShapes.length) return []

  const assigned = new Array(drawShapes.length).fill(-1)
  let nextCluster = 0

  for (let i = 0; i < drawShapes.length; i++) {
    if (assigned[i] >= 0) continue
    assigned[i] = nextCluster
    const queue = [i]
    let head = 0

    while (head < queue.length) {
      const cur = queue[head++]
      const a = drawShapes[cur]

      for (let j = i + 1; j < drawShapes.length; j++) {
        if (assigned[j] >= 0) continue
        const b = drawShapes[j]
        const dx = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w))
        const dy = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h))
        if (dx <= INK_CLUSTER_GAP && dy <= INK_CLUSTER_GAP) {
          assigned[j] = nextCluster
          queue.push(j)
        }
      }
    }
    nextCluster++
  }

  const clusters = []
  for (let c = 0; c < nextCluster; c++) {
    const members = drawShapes.filter((_, i) => assigned[i] === c)
    if (members.length > 0) clusters.push(members)
  }
  return clusters
}
