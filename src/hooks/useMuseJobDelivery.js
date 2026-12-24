import { useCallback, useEffect, useRef, useState } from 'react'
import { executeEmCanvasAction } from '../services/museCanvasActionExecutor.js'
import { frameShapeIdsInVisibleCanvas } from '../services/museVisibleViewport.js'
import { useCanvasStore } from '../canvas-engine/core/store.js'
import { history } from '../canvas-engine/core/history.js'
import { collectCanvasContext } from '../services/museLocalClient.js'
import { buildStoreState } from '../runtime/store-state.js'
import { buildBoardIndex } from '../../shared/boardIndex.js'
import { occupiedRects } from '../../server/agent-v2/tools/placement/geometry.js'
import { ackJobOps, discardJob, fetchBoardJobs, subscribeEmEvents } from '../services/museRuntimeEvents.js'
import { diffBoardIndex, recheckJobOpsPlacement, splitJobOps, upsertArrival } from '../services/museJobDelivery.js'

function editorFromWindow() {
  return typeof window === 'undefined' ? null : window.__NCE_EDITOR__ || null
}

function liveCanvasSnapshot(editor) {
  try {
    const context = collectCanvasContext(editor)
    const storeState = buildStoreState(context)
    return { context, storeState, index: buildBoardIndex(storeState) }
  } catch {
    return { context: null, storeState: null, index: { shapes: {}, selectedIds: [] } }
  }
}

function boardIndexNow(editor) {
  return liveCanvasSnapshot(editor).index
}

function liveOpsForDelivery(rawToRun, live) {
  if (!live.storeState) return rawToRun
  return recheckJobOpsPlacement(rawToRun, {
    occupied: occupiedRects(live.storeState),
    viewport: live.context?.viewport || null,
  })
}

/**
 * Select the report and fit it inside the canvas the person can see: not
 * under the Em panel or the open sidebar.
 */
export function frameJobResult(shapeIds, editor = editorFromWindow()) {
  const store = useCanvasStore.getState()
  const ids = (shapeIds || []).filter((id) => store.shapes?.[id])
  if (!ids.length || !editor) return false
  store.setSelection?.(ids)
  return frameShapeIdsInVisibleCanvas(editor, ids, { force: true }).framed === true
}

/** Jobs whose board the person asked to open: frame the report once it is placed. */
const frameOnPlace = new Set()
export function frameWhenPlaced(jobId) {
  if (jobId) frameOnPlace.add(jobId)
}

/** The board once the placed ops have landed in the store (they can settle a frame later). */
async function settledDiff(editor, before, expectChange) {
  let partial = diffBoardIndex(before, boardIndexNow(editor))
  for (let i = 0; expectChange && i < 20 && !Object.keys(partial.shapes).length && !partial.removedIds.length; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    partial = diffBoardIndex(before, boardIndexNow(editor))
  }
  return partial
}

async function mergeBoardMark(surfaceId, partial) {
  if (!Object.keys(partial.shapes).length && !partial.removedIds.length) return
  await fetch('/api/muse/board-mark', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ surfaceId, merge: true, index: { shapes: partial.shapes, removedIds: partial.removedIds } }),
  }).catch(() => {})
}

function removeProgressKey(prev, jobId) {
  if (!prev || !(jobId in prev)) return prev
  const next = { ...prev }
  delete next[jobId]
  return next
}

function addRunningProgress(next, running, discardedSet) {
  for (const job of running || []) {
    if (job?.jobId && !discardedSet.has(job.jobId)) next[job.jobId] = job
  }
}

function addReadyProgress(next, ready, discardedSet) {
  for (const job of ready || []) {
    if (!job?.jobId || discardedSet.has(job.jobId) || next[job.jobId]) continue
    next[job.jobId] = { ...job, status: job.status || 'done' }
  }
}

function keepFailedProgress(next, prev, discardedSet) {
  for (const [jobId, entry] of Object.entries(prev || {})) {
    if (jobId in next || discardedSet.has(jobId) || entry?.status !== 'failed') continue
    next[jobId] = entry
  }
}

function reconcileProgress(prev, data, discardedSet) {
  const next = {}
  addRunningProgress(next, data.running, discardedSet)
  addReadyProgress(next, data.ready, discardedSet)
  keepFailedProgress(next, prev, discardedSet)
  return next
}

function isPlaceBlocked(approved, job, { discardedRef, surfaceRef, readyRef, busyRef }) {
  return approved === null
    || discardedRef.current.has(job.jobId)
    || job.surfaceId !== surfaceRef.current
    || !readyRef.current
    || busyRef.current
}

function canPlaceNow(jobId, board, { discardedRef, surfaceRef, readyRef, busyRef }, editor) {
  return Boolean(
    editor
    && readyRef.current
    && !busyRef.current
    && board === surfaceRef.current
    && !discardedRef.current.has(jobId),
  )
}

async function runJobOps(toRun, job, editor, { discardedRef, surfaceRef }) {
  const applied = []
  // A job Em finished in the background lands as one undo step.
  const undoStep = history.createGroup(job.title || 'Em job')
  for (const op of toRun) {
    if (discardedRef.current.has(job.jobId) || job.surfaceId !== surfaceRef.current) break
    try {
      const result = await history.runInGroup(undoStep, () => executeEmCanvasAction(editor, op.actionType, op.params))
      if (result?.success === false) continue
      applied.push(op.opId)
    } catch (error) {
      console.warn('[a6 jobs] could not place op', op.opId, error?.message)
    }
  }
  return applied
}

function applyPlacementOutcome(job, board, outcome, editor, { surfaceRef, setArrivals, setProgress }) {
  if (board !== surfaceRef.current) return false
  if (outcome.placed) {
    setArrivals((prev) => upsertArrival(prev, { ...job, state: 'placed', shapeIds: outcome.shapeIds }))
    setProgress((prev) => removeProgressKey(prev, job.jobId))
    if (frameOnPlace.delete(job.jobId)) frameJobResult(outcome.shapeIds, editor)
  } else if (outcome.declinedOnly) {
    setArrivals((prev) => prev.filter((item) => item.jobId !== job.jobId))
    setProgress((prev) => removeProgressKey(prev, job.jobId))
  }
  return true
}

async function requestDiscard(jobId) {
  try {
    const result = await discardJob(jobId)
    if (result?.ok === true && !result.error) return { ok: true, error: '' }
    return { ok: false, error: String(result?.error || '') }
  } catch (error) {
    return { ok: false, error: String(error?.message || '') }
  }
}

function notifyDiscardError(message) {
  if (typeof window === 'undefined' || typeof CustomEvent !== 'function') return
  window.dispatchEvent(new CustomEvent('a6:toast', {
    detail: {
      title: 'Could not discard result',
      message: message || 'Try again in a moment.',
      variant: 'error',
    },
  }))
}

function placedShapeIds(partial) {
  if (partial.createdIds.length) return partial.createdIds
  return Object.keys(partial.shapes || {})
}

/**
 * Background research, as the Em panel on one board sees it.
 *
 * - Progress events feed the checklist step the job runs on.
 * - A result for this board is placed when the board is loaded, through the
 *   canvas action executor, then acked; the board mark takes the new shapes
 *   so Em does not later credit them to the user.
 * - A result for another board becomes one quiet line with an Open link.
 * - A result the person discards before it is placed never lands.
 */
export function useEmJobDelivery({ surface, boardReady, busy, queued = null, onTask }) {
  const turnBusy = busy || Boolean(queued?.length)
  const [progress, setProgress] = useState({})
  const [arrivals, setArrivals] = useState([])
  const [approval, setApproval] = useState(null)
  const approvalAnswer = useRef(null)
  const delivering = useRef(false)
  const deliverAgain = useRef(false)
  // Results the person discarded: never placed, even if fetched before the discard.
  const discarded = useRef(new Set())
  const surfaceRef = useRef(surface)
  const readyRef = useRef(boardReady)
  const onTaskRef = useRef(onTask)
  const busyRef = useRef(turnBusy)
  const arrivalsRef = useRef(arrivals)
  const progressRef = useRef(progress)
  const approvalRef = useRef(approval)
  busyRef.current = turnBusy
  surfaceRef.current = surface
  readyRef.current = boardReady
  onTaskRef.current = onTask
  arrivalsRef.current = arrivals
  progressRef.current = progress
  approvalRef.current = approval

  const abortApproval = useCallback(() => {
    const resolve = approvalAnswer.current
    approvalAnswer.current = null
    resolve?.(null)
  }, [])

  useEffect(() => {
    setProgress({})
    setArrivals([])
    setApproval(null)
    abortApproval()
    return () => { abortApproval() }
  }, [surface, abortApproval])

  const askApproval = useCallback((request) => new Promise((resolve) => {
    approvalAnswer.current = resolve
    setApproval(request)
  }), [])

  const answerApproval = useCallback((approved) => {
    const resolve = approvalAnswer.current
    approvalAnswer.current = null
    setApproval(null)
    resolve?.(approved === true)
  }, [])

  const placeJob = useCallback(async (job, editor) => {
    const { changes, counts, total } = splitJobOps(job.ops)
    let approved = true
    if (changes.length) {
      approved = await askApproval({ approvalId: job.jobId, counts, total, labels: [job.title].filter(Boolean) })
    }
    const refs = { discardedRef: discarded, surfaceRef, readyRef, busyRef }
    if (isPlaceBlocked(approved, job, refs)) {
      return { placed: false, declinedOnly: false, shapeIds: [] }
    }
    const rawToRun = approved ? job.ops : job.ops.filter((op) => op.actionType === 'create')
    const declined = approved ? [] : changes.map((op) => op.opId)
    const live = liveCanvasSnapshot(editor)
    const toRun = liveOpsForDelivery(rawToRun, live)
    const before = live.index
    const applied = await runJobOps(toRun, job, editor, { discardedRef: discarded, surfaceRef })
    const partial = await settledDiff(editor, before, applied.length > 0)
    await mergeBoardMark(job.surfaceId, partial)
    if (applied.length || declined.length) await ackJobOps(job.jobId, [...applied, ...declined])
    return {
      placed: applied.length > 0,
      declinedOnly: !applied.length && declined.length > 0 && rawToRun.length === 0,
      shapeIds: placedShapeIds(partial),
    }
  }, [askApproval])

  const deliver = useCallback(async () => {
    if (delivering.current) {
      deliverAgain.current = true
      return
    }
    delivering.current = true
    const refs = { discardedRef: discarded, surfaceRef, readyRef, busyRef }
    try {
      do {
        deliverAgain.current = false
        const board = surfaceRef.current
        const data = await fetchBoardJobs(board).catch(() => null)
        if (!data || board !== surfaceRef.current) continue
        setProgress((prev) => reconcileProgress(prev, data, discarded.current))
        for (const job of data.ready || []) {
          if (discarded.current.has(job.jobId)) continue
          setArrivals((prev) => (prev.some((item) => item.jobId === job.jobId && item.state === 'placed')
            ? prev
            : upsertArrival(prev, { ...job, state: 'ready' })))
          const editor = editorFromWindow()
          // Em's turn owns the board while it runs; the result waits for it to end.
          if (!canPlaceNow(job.jobId, board, refs, editor)) continue
          const outcome = await placeJob(job, editor)
          if (!applyPlacementOutcome(job, board, outcome, editor, { surfaceRef, setArrivals, setProgress })) break
        }
      } while (deliverAgain.current)
    } finally {
      delivering.current = false
    }
  }, [placeJob])

  // Place what is waiting when the board is loaded, and after each of Em's turns.
  useEffect(() => {
    if (boardReady && !turnBusy) deliver()
  }, [boardReady, turnBusy, surface, deliver])

  useEffect(() => subscribeEmEvents((event) => {
    const here = event.surfaceId === surfaceRef.current
    if (event.type === 'task' && here) {
      onTaskRef.current?.(event.task)
      return
    }
    if (event.type === 'job_progress' && here) {
      setProgress((prev) => ({ ...prev, [event.jobId]: event }))
      return
    }
    if (event.type === 'job_ready') {
      if (here) {
        setProgress((prev) => ({ ...prev, [event.jobId]: event }))
        deliver()
      } else {
        setArrivals((prev) => upsertArrival(prev, { ...event, state: 'ready' }))
      }
      return
    }
    if (event.type === 'job_failed' && here) {
      setProgress((prev) => ({ ...prev, [event.jobId]: event }))
      setArrivals((prev) => upsertArrival(prev, { ...event, state: 'failed' }))
      return
    }
    if (event.type === 'job_discarded') {
      discarded.current.add(event.jobId)
      setArrivals((prev) => prev.filter((item) => item.jobId !== event.jobId))
      setProgress((prev) => removeProgressKey(prev, event.jobId))
      setApproval((prev) => {
        if (prev?.approvalId !== event.jobId) return prev
        abortApproval()
        return null
      })
      return
    }
    if (event.type === 'job_applied' && !here) {
      // Placed from another window: the line for it here has nothing left to say.
      setArrivals((prev) => prev.filter((item) => item.jobId !== event.jobId))
    }
  }), [deliver, abortApproval])

  const dismissArrival = useCallback((jobId) => {
    setArrivals((prev) => prev.filter((item) => item.jobId !== jobId))
  }, [])

  const discardArrival = useCallback(async (jobId) => {
    if (!jobId) return
    const board = surfaceRef.current
    const prevArrival = arrivalsRef.current.find((item) => item.jobId === jobId) || null
    const prevProgress = progressRef.current[jobId] || null
    const hadApproval = approvalRef.current?.approvalId === jobId
    discarded.current.add(jobId)
    setArrivals((prev) => prev.filter((item) => item.jobId !== jobId))
    setProgress((prev) => removeProgressKey(prev, jobId))
    if (hadApproval) {
      setApproval(null)
      abortApproval()
    }
    const { ok, error } = await requestDiscard(jobId)
    if (ok) return
    discarded.current.delete(jobId)
    if (board === surfaceRef.current) {
      if (prevArrival) setArrivals((prev) => upsertArrival(prev, prevArrival))
      if (prevProgress) setProgress((prev) => ({ ...prev, [jobId]: prevProgress }))
      if (hadApproval) deliver()
    }
    notifyDiscardError(error)
  }, [abortApproval, deliver])

  return { progress, arrivals, approval, answerApproval, dismissArrival, discardArrival, deliver }
}
