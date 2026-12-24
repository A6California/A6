import { useEffect, useMemo, useState } from 'react'
import { fetchReadyBoards, subscribeEmEvents } from '../services/museRuntimeEvents.js'

const REFRESH_ON = new Set(['job_ready', 'job_applied', 'job_failed', 'job_discarded'])

/**
 * Boards with a finished result nobody has placed yet, as the runtime lists
 * them: `[{ surfaceId, title, href, count, jobs: [{ jobId, title }] }]`.
 */
export function useReadyResults() {
  const [boards, setBoards] = useState([])
  useEffect(() => {
    let cancelled = false
    const refresh = () => {
      fetchReadyBoards()
        .then((data) => {
          if (!cancelled) setBoards(Array.isArray(data.boards) ? data.boards : [])
        })
        .catch(() => {})
    }
    refresh()
    const unsubscribe = subscribeEmEvents((event) => {
      if (REFRESH_ON.has(event.type)) refresh()
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])
  return boards
}

/** Boards with a finished result nobody has placed yet: `{ [surfaceId]: count }`. */
export function useReadyBoards() {
  const boards = useReadyResults()
  return useMemo(() => Object.fromEntries(boards.map((board) => [board.surfaceId, board.count])), [boards])
}
