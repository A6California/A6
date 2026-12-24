import { sanitizeBoardIndex } from './board-mark.js'
import { createBoardWhileWorking } from '../../server/agent-v2/memory/boardWhileWorking.js'
import { MAX_LARGE_JSON_BYTES, readJsonBody } from './request.js'

/**
 * The board as it is right now, while Em works. The client posts a fresh
 * board index when the board changes during a turn (POST /api/muse/board-live,
 * keyed by surface and the turn's `boardLiveKey`); the loop reads the latest
 * one at the start of each round. In memory only, one slot per surface, gone
 * when the turn ends.
 */

const live = new Map()

export async function handleBoardLiveApi(req, res) {
  if (req.method !== 'POST' || new URL(req.url, 'http://127.0.0.1').pathname !== '/api/muse/board-live') return false
  const body = await readJsonBody(req, { maxBytes: MAX_LARGE_JSON_BYTES })
  const slot = live.get(String(body.surfaceId || ''))
  const index = slot && body.key === slot.key ? sanitizeBoardIndex(body.index) : null
  if (index) slot.index = index
  res.writeHead(index ? 200 : 409, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ ok: Boolean(index) }))
  return true
}

/**
 * One turn's view of user changes while Em works. With no key (an older
 * client) it stays silent.
 *
 * @param {{ surfaceId: string, key?: string, start: object }} options
 */
export function watchBoardWhileWorking({ surfaceId, key, start }) {
  const id = String(surfaceId || 'home')
  const slot = typeof key === 'string' && key ? { key: key.slice(0, 80), index: null } : null
  if (slot) live.set(id, slot)
  const watch = createBoardWhileWorking({ start })
  return {
    saw: watch.saw,
    counts: watch.counts,
    /** The note for this round, from the newest index the client sent. */
    note() {
      if (!slot?.index) return null
      const index = slot.index
      slot.index = null
      return watch.observe(index)
    },
    close() {
      if (slot && live.get(id) === slot) live.delete(id)
    },
  }
}
