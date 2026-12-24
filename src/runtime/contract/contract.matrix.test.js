import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createBoardHarness } from '../../../test/contract/boardHarness.js'
import { countGrades, runMatrix, seedMatrixBoard } from '../../../test/contract/matrix.js'
import { history } from '../../canvas-engine/core/history.js'

// A6-585 phase 0: the contract scoreboard. Every type x look word through
// change_board, the tool Em changes the board with, graded against what each
// renderer draws. (Until the older update_shape tool was retired the matrix
// ran through it; the recorded scoreboard did not move by one cell.)
//
// The baseline is the honest state of the board today. A change to any cell
// fails this test on purpose: a fix updates the baseline in the same PR, so
// the diff shows exactly which cells moved. Regenerate with
//   UPDATE_CONTRACT_BASELINE=1 npx vitest run src/runtime/contract/contract.matrix.test.js
//
// Phase 1 gate: stored_not_drawn (a receipt that says done for a change the
// person cannot see) reaches 0. Phase 2 gate: missed reaches 0, and the list
// of ids grades the same as one id.

const here = path.dirname(fileURLToPath(import.meta.url))
const BASELINE = path.join(here, 'contract.matrix.baseline.json')

describe('contract matrix', () => {
  let matrix
  let harness
  beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    harness = createBoardHarness()
    matrix = await runMatrix(harness)
    if (process.env.UPDATE_CONTRACT_BASELINE) {
      fs.writeFileSync(BASELINE, `${JSON.stringify({ counts: countGrades(matrix), matrix }, null, 2)}\n`)
    }
  }, 60_000)
  afterAll(() => vi.restoreAllMocks())

  it('matches the recorded scoreboard cell for cell', () => {
    const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8'))
    expect(matrix).toEqual(baseline.matrix)
    expect(countGrades(matrix)).toEqual(baseline.counts)
  })

  it('holds the phase 1 gate however the baseline is rewritten', () => {
    // The baseline can be regenerated, so the gate lives here as code: no
    // receipt says done for a change the person cannot see, and no change a
    // type can draw is refused.
    const counts = countGrades(matrix)
    expect(counts.stored_not_drawn).toBe(0)
    expect(counts.missed).toBe(0)
  })

  it('tells the agent which words landed in a mixed edit', async () => {
    seedMatrixBoard()
    const entry = await harness.call('change_board', { changes: [{ op: 'update', id: 'frame', fill: '#E86B5F', fontSize: 30 }] })
    // The word a frame does not draw is named, with the words it does take; fill is not named as a problem.
    expect(entry.result.confirmed).toBe(false)
    expect(entry.result.errors).toHaveLength(1)
    expect(entry.result.errors[0]).toContain('fontSize on frame: A frame does not draw "fontSize". A frame takes: fill, color, background.')
    expect(entry.result.errors[0]).not.toMatch(/fill on frame/)
    // And the word that could land did.
    expect(harness.shapes().frame.props.background).toBe('#E86B5F')
  })

  it('grades a list of ids the same as one id, cell for cell (phase 2)', async () => {
    const viaIds = await runMatrix(harness, { route: 'ids' })
    expect(viaIds).toEqual(matrix)
  }, 60_000)

  it('changes several items in one call, one undo step, and names the one that did not land', async () => {
    seedMatrixBoard()
    const entry = await harness.call('change_board', {
      changes: [
        { op: 'update', id: 'frame', fill: 'light blue' },
        { op: 'update', id: 'note', fill: 'light blue' },
        { op: 'update', id: 'primitive', fill: 'light blue', fontSize: 24 },
        { op: 'update', id: 'image', fill: 'light blue' },
      ],
    })
    const shapes = harness.shapes()
    // An outside agent's colour words take the soft set (A6-587): light blue is #A8DAFF.
    expect(shapes.frame.props.background).toBe('#A8DAFF')
    expect(shapes.note.props.color).toBe('#A8DAFF')
    expect(shapes.primitive.props.fill).toBe('#A8DAFF')
    expect(shapes.primitive.props.labelFontSize).toBe(24)
    // Three changes landed; the fourth is named by its number and item, with the reason.
    expect(entry.result.errors).toEqual([expect.stringMatching(/^change 4 \(update "image"\): Not applied\. fill on image: A image does not draw "fill"\./)])
    expect(entry.result.confirmed).toBe(false)
    expect(entry.result.requested).toBe(4)
    expect(entry.result.applied).toBe(3)

    // The person's undo takes the whole call back in one step.
    history.undo()
    const after = harness.shapes()
    expect(after.frame.props.background).toBe('#ffffff')
    expect(after.note.props.color).toBe('#F5CA49')
    expect(after.primitive.props.fill).toBe('#eeeeee')
  })

  it('checks every change before writing any', async () => {
    seedMatrixBoard()
    const entry = await harness.call('change_board', {
      changes: [
        { op: 'update', id: 'frame', fill: 'red' },
        { op: 'update', id: 'nope', fill: 'red' },
      ],
    })
    expect(entry.result).toEqual(expect.objectContaining({ code: 'unknown_target', confirmed: false, applied: 0 }))
    expect(entry.result.problems).toEqual([expect.objectContaining({ change: 2, missing: 'nope' })])
    expect(harness.shapes().frame.props.background).toBe('#ffffff')
  })

  it('never reports done for a change that left the board untouched', () => {
    // Stronger than the baseline: a confirmed write that changed nothing at
    // all is the T7 failure, and it stays at zero from the hotfix on.
    expect(harness.lies()).toEqual([])
  })
})
