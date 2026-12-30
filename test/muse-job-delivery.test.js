import { describe, expect, it } from 'vitest'
import {
  arrivalLine,
  browserNotificationFor,
  canDiscardArrival,
  diffBoardIndex,
  isQueuedJobProgress,
  jobStepTag,
  recheckJobOpsPlacement,
  splitJobOps,
  upsertArrival,
} from '../src/services/museJobDelivery.js'
import { applyPlanEvent, normalizeTask } from '../src/services/museTaskPlan.js'

describe('placing a background result', () => {
  it('applies new items directly and holds changes to existing items for Apply', () => {
    const split = splitJobOps([
      { opId: 'a', actionType: 'create', params: {} },
      { opId: 'b', actionType: 'update', params: { id: 'n1' } },
      { opId: 'c', actionType: 'manipulate', params: { operation: 'delete', targets: ['x', 'y'] } },
    ])
    expect(split.additions.map((op) => op.opId)).toEqual(['a'])
    expect(split.changes.map((op) => op.opId)).toEqual(['b', 'c'])
    expect(split.counts).toEqual({ create: 1, update: 1, move: 0, delete: 2 })
    expect(split.total).toBe(3)
    expect(splitJobOps([{ opId: 'a', actionType: 'create' }]).changes).toEqual([])
  })

  it('marks only the shapes the result added or changed', () => {
    const before = { shapes: { a: { contentHash: '1', x: 0, y: 0 }, gone: { contentHash: 'g', x: 0, y: 0 } } }
    const after = { shapes: { a: { contentHash: '1', x: 0, y: 0 }, doc: { contentHash: '2', x: 5, y: 5 } } }
    expect(diffBoardIndex(before, after)).toEqual({
      shapes: { doc: { contentHash: '2', x: 5, y: 5 } },
      removedIds: ['gone'],
      createdIds: ['doc'],
    })
  })

  it('says one plain line per result', () => {
    const here = { jobId: 'j', surfaceId: 'home', topic: 'solar sails', state: 'ready' }
    expect(arrivalLine(here, 'home')).toEqual({ text: 'Your research on solar sails is ready.', action: null })
    expect(arrivalLine({ ...here, state: 'placed' }, 'home')).toEqual({ text: 'Your research on solar sails is on the board.', action: 'show' })
    expect(arrivalLine({ ...here, boardTitle: 'Home' }, 'project-q4')).toEqual({ text: 'Your research on solar sails is ready on Inbox.', action: 'open' })
    expect(arrivalLine({ ...here, boardTitle: 'Studio' }, 'project-q4')).toEqual({ text: 'Your research on solar sails is ready on Studio.', action: 'open' })
    expect(arrivalLine({ ...here, state: 'failed' }, 'home').text).toBe("Research on solar sails couldn't finish.")
    expect(arrivalLine({ ...here, title: 'Origin of the Oxford Comma' }, 'home').text).toBe('Your research on “Origin of the Oxford Comma” is ready.')
    expect(arrivalLine({ ...here, jobType: 'capture', title: 'References' }, 'home')).toEqual({ text: 'Page captures are ready.', action: null })
    expect(arrivalLine({ ...here, jobType: 'capture', state: 'placed' }, 'home').text).toBe('The page captures are on the board.')
    const tablet = { ...here, jobType: 'capture', title: 'reMarkable', boardTitle: 'Nov 17' }
    expect(arrivalLine({ ...tablet, state: 'placed' }, 'home').text).toBe('The reMarkable pages are on the board.')
    expect(arrivalLine(tablet, 'home').text).toBe('reMarkable pages are ready.')
    expect(arrivalLine(tablet, 'project-q4').text).toBe('reMarkable pages are ready on Nov 17.')
    expect(arrivalLine({ ...tablet, state: 'failed' }, 'home').text).toBe("The reMarkable pages couldn't land.")
    expect(upsertArrival([here], { ...here, state: 'placed' })).toEqual([{ ...here, state: 'placed' }])
  })

  it('offers Discard only while a result waits to be placed', () => {
    expect(canDiscardArrival({ jobId: 'j', state: 'ready' })).toBe(true)
    expect(canDiscardArrival({ jobId: 'j', state: 'placed' })).toBe(false)
    expect(canDiscardArrival({ jobId: 'j', state: 'failed' })).toBe(false)
    expect(canDiscardArrival(null)).toBe(false)
  })

  it('shows job progress and queued-next state on the checklist step', () => {
    expect(jobStepTag({ percent: 45, status: 'running' })).toBe('Researching · 45%')
    expect(jobStepTag(null)).toBe('Researching')
    expect(jobStepTag({ status: 'done', percent: 100 })).toBe('Ready')
    expect(isQueuedJobProgress({ status: 'queued', phase: 'queued', label: 'Up next', queued: true })).toBe(true)
    expect(jobStepTag({ status: 'queued', phase: 'queued', label: 'Up next', queued: true, percent: 0 })).toBe('Up next')
    const task = normalizeTask({ taskId: 't', goal: 'g', steps: [{ description: 'Research', status: 'waiting', jobId: 'mj_1' }] })
    expect(task.steps[0].jobId).toBe('mj_1')
    expect(applyPlanEvent(task, { type: 'task', task: { ...task, steps: [{ ...task.steps[0], status: 'done' }] } }).steps[0].status).toBe('done')
  })

  it('re-checks live board shapes at delivery time and shifts around late-added notes without moving them (A6-647)', () => {
    const overlaps = (a, b, pad = 0) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad
    const op = {
      opId: 'op-1',
      actionType: 'create',
      params: { type: 'document', config: { id: 'doc-1', x: 4000, y: 7000, w: 794, h: 1123 } },
    }
    // Clear board keeps the planned coordinates untouched.
    const unchanged = recheckJobOpsPlacement([op], { occupied: [{ id: 'far', x: 0, y: 0, w: 200, h: 200 }] })
    expect(unchanged[0].params.config).toMatchObject({ x: 4000, y: 7000 })

    // A note added right inside the planned spot forces a shift to the nearest clear space.
    const lateNote = { id: 'late-note', x: 4200, y: 7200, w: 200, h: 200 }
    const shifted = recheckJobOpsPlacement([op], {
      occupied: [lateNote],
      viewport: { x: 3800, y: 6900, w: 1400, h: 1200 },
    })
    const landed = shifted[0].params.config
    expect(overlaps(landed, lateNote, 48)).toBe(false)
    expect(Math.hypot(landed.x - 4000, landed.y - 7000)).toBeLessThan(1500)
    // Original op was not mutated.
    expect(op.params.config).toMatchObject({ x: 4000, y: 7000 })
  })

  it('translates multi-shape create jobs rigidly when the planned area became occupied', () => {
    const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
    const ops = [
      { opId: 'a', actionType: 'create', params: { type: 'note', config: { id: 'n1', x: 100, y: 100, w: 200, h: 200 } } },
      { opId: 'b', actionType: 'create', params: { type: 'note', config: { id: 'n2', x: 340, y: 100, w: 200, h: 200 } } },
    ]
    const blocker = { id: 'user-note', x: 150, y: 120, w: 200, h: 200 }
    const shifted = recheckJobOpsPlacement(ops, { occupied: [blocker] })
    const r1 = shifted[0].params.config
    const r2 = shifted[1].params.config
    expect(overlaps(r1, blocker)).toBe(false)
    expect(overlaps(r2, blocker)).toBe(false)
    // Relative offset between n1 and n2 stays identical.
    expect(r2.x - r1.x).toBe(240)
    expect(r2.y - r1.y).toBe(0)
  })

  it('uses a browser notification only when already allowed and not looking at the board', () => {
    const event = { type: 'job_ready', jobId: 'j', title: 'Solar Sails', boardTitle: 'Home', href: '/home' }
    const base = { desktop: false, permission: 'granted', hidden: false, onBoard: false }
    expect(browserNotificationFor(event, base)).toMatchObject({ title: 'Research ready', body: '“Solar Sails” is ready on Inbox.', route: '/home' })
    expect(browserNotificationFor(event, { ...base, permission: 'default' })).toBeNull()
    expect(browserNotificationFor(event, { ...base, desktop: true })).toBeNull()
    expect(browserNotificationFor(event, { ...base, onBoard: true })).toBeNull()
    expect(browserNotificationFor(event, { ...base, onBoard: true, hidden: true })).not.toBeNull()
  })
})
