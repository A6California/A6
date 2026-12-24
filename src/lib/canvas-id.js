/** Product canvas ids used by NativeCanvasView / CanvasRoot. */

import { slugify } from './slug.js'

export function parseProductCanvasId(canvasId) {
  if (!canvasId || canvasId === 'home') return { kind: 'home', id: 'home' }
  if (canvasId.startsWith('daily-')) return { kind: 'daily', id: canvasId.slice(6) }
  if (canvasId.startsWith('project-')) return { kind: 'project', id: canvasId.slice(8) }
  if (canvasId.startsWith('canvas-bench')) return { kind: 'project', id: 'canvas-bench' }
  return { kind: 'project', id: canvasId }
}

/** Same vault file and IndexedDB key for /project/Creativity and /project/creativity. */
export function productProjectSlug(id) {
  try {
    return slugify(id)
  } catch {
    return String(id || '').trim() || 'board'
  }
}
