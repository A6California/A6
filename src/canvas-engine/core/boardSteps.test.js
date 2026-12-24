// Holds the step vocabulary (boardSteps.js) and the window code it was taken
// from to each other. That code is read as text, so this test needs no window
// and changes nothing the app loads. The window's old batch code now lives in
// test support (the board engine applies batches in the app); it is still the
// reference the engine is compared against, so the vocabulary is held to it.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  ALIGNMENTS,
  BATCH_MANIPULATIONS,
  BATCH_RECEIPT_FIELDS,
  CREATE_TYPES,
  MANIPULATIONS,
  SINGLE_ONLY_MANIPULATIONS,
  STEP_KINDS,
  STEP_RECEIPT_FIELDS,
  batchShapeProblems,
  stepName,
} from './boardSteps.js'

const read = (path) => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8')
const sorted = (list) => [...list].sort()

/** The text of one top-level function or const, from its first line to the line that closes it. */
function block(source, opening) {
  const start = source.indexOf(opening)
  expect(start, `"${opening}" is in the file`).toBeGreaterThan(-1)
  const end = source.indexOf('\n}', start)
  return source.slice(start, end)
}

const batchActions = read('services/canvas-actions/batchActions.js')
const manipulateActions = read('services/canvas-actions/manipulateActions.js')
const oldBatch = read('../test/support/windowBatchBeforeEngine.js')
const createShape = read('canvas-engine/core/boardCreate.js')
const shapeHistory = read('../test/support/windowShapeWrites.js')
const arrangeShapes = read('canvas-engine/layout/arrangeShapes.js')

describe('the step vocabulary matches what the window applies', () => {
  it('step kinds are the ones a batch dispatches on', () => {
    const dispatch = block(oldBatch, 'function applyBatchOperation(')
    const kinds = [...dispatch.matchAll(/actionType === '([^']+)'/g)].map((m) => m[1])
    // The mindmap step came with the board engine: the window's old batch code never had it.
    expect(sorted([...kinds, 'mindmap'])).toEqual(sorted(STEP_KINDS))
  })

  it('batch manipulate operations are the cases of the batch switch', () => {
    const dispatch = block(oldBatch, 'function applyBatchManipulationOnly(')
    const cases = [...dispatch.matchAll(/case '([^']+)':/g)].map((m) => m[1])
    expect(sorted(cases)).toEqual(sorted(BATCH_MANIPULATIONS))
  })

  it('the one-at-a-time table is the batch operations plus the side doors, less bringToFront', () => {
    // One at a time, an operation goes to the board engine or to the window's own table.
    const tables = [block(manipulateActions, 'const ENGINE_OPERATIONS = Object.freeze({'), block(manipulateActions, 'const MANIPULATIONS = Object.freeze({')]
    const names = tables.flatMap((table) => [...table.matchAll(/^ {2}([a-zA-Z_]+):/gm)].map((m) => m[1]))
    const expected = [...BATCH_MANIPULATIONS.filter((name) => name !== 'bringToFront'), ...SINGLE_ONLY_MANIPULATIONS]
    expect(sorted(names)).toEqual(sorted(expected))
  })

  it('the operations marked as moving are the ones that carry a frame\'s items', () => {
    const line = shapeHistory.match(/export const MOVING_OPERATIONS = new Set\(\[([^\]]+)\]\)/)
    expect(line, 'MOVING_OPERATIONS is in windowShapeWrites.js').toBeTruthy()
    const moving = [...line[1].matchAll(/'([^']+)'/g)].map((m) => m[1])
    expect(sorted(moving)).toEqual(sorted(BATCH_MANIPULATIONS.filter((name) => MANIPULATIONS[name].moves)))
    const withFrameItems = BATCH_MANIPULATIONS.filter((name) => MANIPULATIONS[name].withFrameItems)
    expect(sorted(withFrameItems)).toEqual(sorted([...moving, 'delete']))
  })

  it('create types are the ones the window can build', () => {
    const table = block(createShape, 'const SHAPE_CREATE_BUILDERS = Object.freeze({')
    const types = [...table.matchAll(/^ {2}([a-z]+):/gm)].map((m) => m[1])
    expect(sorted(types)).toEqual(sorted(CREATE_TYPES))
  })

  it('every field a move, render, align or distribute reads is listed', () => {
    const steps = oldBatch + manipulateActions
    const reads = (name) => [...new Set([...steps.matchAll(/opParams\.([a-zA-Z]+)/g)].map((m) => m[1]))]
      .filter((field) => MANIPULATIONS[name].fields.includes(field))
    const listed = [...MANIPULATIONS.move.fields, ...MANIPULATIONS.render.fields, ...MANIPULATIONS.align.fields, ...MANIPULATIONS.distribute.fields]
    const read = [...new Set([...steps.matchAll(/opParams\.([a-zA-Z]+)/g)].map((m) => m[1]))]
    expect(sorted(read.filter((field) => !listed.includes(field)))).toEqual([])
    expect(sorted(reads('move'))).toEqual(sorted(MANIPULATIONS.move.fields))
  })

  it('alignments are the ones the board can align to', () => {
    const table = block(arrangeShapes, 'const ALIGN_COMPUTERS = {')
    const names = [...table.matchAll(/^ {2}([a-z]+):/gm)].map((m) => m[1])
    expect(sorted(names)).toEqual(sorted(ALIGNMENTS))
  })

  it('receipt fields are the ones the window writes', () => {
    const step = block(oldBatch, 'function batchOperationReceipt(') + block(oldBatch, 'function batchReceiptExtras(')
    const stepFields = [...step.matchAll(/^ {4}([a-zA-Z]+)[:,]/gm), ...step.matchAll(/extras\.([a-zA-Z]+) =/g)].map((m) => m[1])
    // renderLater is taken off a step's receipt before the batch answers.
    // `mindmap` is on the line of a mindmap step, which that code never had.
    expect(sorted(new Set([...stepFields.filter((field) => field !== 'renderLater'), 'mindmap']))).toEqual(sorted(STEP_RECEIPT_FIELDS))
    const whole = block(batchActions, 'function batchReceipt(')
    const wholeFields = [...whole.matchAll(/^ {4}([a-zA-Z]+)[:,]/gm)].map((m) => m[1])
    for (const field of wholeFields) expect(BATCH_RECEIPT_FIELDS, field).toContain(field)
  })
})

describe('stepName and batchShapeProblems', () => {
  it('names a step by what it does', () => {
    expect(stepName({ actionType: 'create', params: { config: { type: 'note' } } })).toBe('create')
    expect(stepName({ actionType: 'update', params: { id: 'a', config: {} } })).toBe('update')
    expect(stepName({ actionType: 'manipulate', params: { operation: 'move', targets: ['a'], params: { dx: 4 } } })).toBe('move')
    expect(stepName({ actionType: 'manipulate', params: { operation: 'bringToFront', targets: ['a'] } })).toBe('bringToFront')
  })

  it('does not name what a batch refuses', () => {
    for (const operation of SINGLE_ONLY_MANIPULATIONS) expect(stepName({ actionType: 'manipulate', params: { operation } })).toBe(null)
    expect(stepName({ actionType: 'manipulate', params: { operation: 'toString' } })).toBe(null)
    expect(stepName({ actionType: 'delete' })).toBe(null)
    expect(stepName(null)).toBe(null)
  })

  it('a well formed batch has no problems', () => {
    expect(batchShapeProblems({ id: 'b', goal: 'Tidy', operations: [] })).toEqual([])
    expect(batchShapeProblems({ operations: [{ actionType: 'create', params: {} }, { actionType: 'manipulate', params: { operation: 'delete', targets: ['a'] } }] })).toEqual([])
  })

  it('a bare list of steps is not a batch', () => {
    expect(batchShapeProblems([{ actionType: 'create', params: {} }])).toEqual(['A batch is an object with a list of steps under "operations".'])
    expect(batchShapeProblems({})).toEqual(['The batch has no list of steps under "operations".'])
    expect(batchShapeProblems(null)).toHaveLength(1)
  })

  it('says which step is not in the vocabulary', () => {
    expect(batchShapeProblems({ operations: [{ actionType: 'create' }, { actionType: 'manipulate', params: { operation: 'select' } }, { actionType: 'erase' }] })).toEqual([
      'Step 2 is manipulate "select", which is not a step a batch can take.',
      'Step 3 is "erase", which is not a step a batch can take.',
    ])
  })
})
