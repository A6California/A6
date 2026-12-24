/**
 * Identity-aware shape diff for the canvas evolution observer.
 *
 * The watcher's existing delta is count-based: it can say "two more shapes"
 * but not "the ferry note was rewritten" or "the palette card moved next to
 * the moodboard". Diffing shape indexes by id recovers that, which is what
 * makes a timeline worth keeping.
 */

/** Position change (px) below which a move is treated as layout jitter. */
const MOVE_THRESHOLD_PX = 24
const MAX_ITEMS_PER_BUCKET = 12
const MAX_LABELS = 3

function entries(index) {
  return index && typeof index === 'object' ? index : {}
}

function label(record) {
  return typeof record?.label === 'string' ? record.label : ''
}

function distance(previous, next) {
  const dx = Number(next?.x || 0) - Number(previous?.x || 0)
  const dy = Number(next?.y || 0) - Number(previous?.y || 0)
  return Math.round(Math.sqrt(dx * dx + dy * dy))
}

/**
 * Compare two shape indexes (see `buildShapeIndex` in watcherSnapshotDigest).
 *
 * @param {object|null} previousIndex
 * @param {object|null} nextIndex
 * @param {object} [options]
 * @param {number} [options.moveThresholdPx]
 * @param {number} [options.maxItemsPerBucket] Caller-specific detail limit (watcher summaries default to 12).
 * @returns {{
 *   kind: 'none'|'add'|'remove'|'edit'|'move'|'mixed',
 *   added: Array, removed: Array, edited: Array, moved: Array,
 *   counts: { added: number, removed: number, edited: number, moved: number },
 *   shapeIds: string[], labels: string[], hasChange: boolean,
 * }}
 */
export function diffShapeIndexes(previousIndex, nextIndex, { moveThresholdPx = MOVE_THRESHOLD_PX, maxItemsPerBucket = MAX_ITEMS_PER_BUCKET } = {}) {
  const previous = entries(previousIndex)
  const next = entries(nextIndex)

  const added = []
  const removed = []
  const edited = []
  const moved = []

  for (const [id, record] of Object.entries(next)) {
    const before = previous[id]
    if (!before) {
      added.push({ id, type: record?.type || 'shape', label: label(record) })
      continue
    }
    if (before.contentHash !== record?.contentHash) {
      edited.push({ id, type: record?.type || 'shape', label: label(record), previousLabel: label(before) })
    }
    const distanceMoved = distance(before, record)
    if (distanceMoved >= moveThresholdPx) {
      moved.push({ id, type: record?.type || 'shape', label: label(record), distance: distanceMoved })
    }
  }

  for (const [id, record] of Object.entries(previous)) {
    if (!next[id]) removed.push({ id, type: record?.type || 'shape', label: label(record) })
  }

  const counts = {
    added: added.length,
    removed: removed.length,
    edited: edited.length,
    moved: moved.length,
  }

  const KIND_BY_BUCKET = { added: 'add', removed: 'remove', edited: 'edit', moved: 'move' }
  const active = Object.entries(counts).filter(([, count]) => count > 0)
  const kind = active.length === 0
    ? 'none'
    : active.length === 1
      ? KIND_BY_BUCKET[active[0][0]]
      : 'mixed'

  // Additions and removals describe the work better than incidental moves, so
  // they lead the label list the narrator and timeline read from.
  const labels = [...added, ...removed, ...edited, ...moved]
    .map((item) => item.label)
    .filter((text) => typeof text === 'string' && text.trim())
    .slice(0, MAX_LABELS)

  const shapeIds = [...added, ...edited, ...moved, ...removed]
    .map((item) => item.id)
    .filter(Boolean)
    .slice(0, maxItemsPerBucket)

  return {
    kind,
    added: added.slice(0, maxItemsPerBucket),
    removed: removed.slice(0, maxItemsPerBucket),
    edited: edited.slice(0, maxItemsPerBucket),
    moved: moved.slice(0, maxItemsPerBucket),
    counts,
    shapeIds,
    labels,
    hasChange: active.length > 0,
  }
}

export { MOVE_THRESHOLD_PX }
