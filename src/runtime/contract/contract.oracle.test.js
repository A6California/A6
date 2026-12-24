import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createBoardHarness } from '../../../test/contract/boardHarness.js'
import { runOracle } from '../../../test/contract/runOracle.js'
import { T7 } from './oracles/t7.js'
import { T8 } from './oracles/t8.js'
import { T10 } from './oracles/t10.js'

// A6-585 phase 0: the oracle scripts. For each run-5 task, the shortest call
// sequence the contract allows today, played through Em's real tools on a
// board whose live layouts re-solve like the app's. No model is involved, so
// this measures the contract, not the model.
//
// The baseline records today's honest result per turn (calls, landed, what
// went wrong). Any change fails this test on purpose; a fix updates the
// baseline in the same PR. Regenerate with
//   UPDATE_CONTRACT_BASELINE=1 npx vitest run src/runtime/contract/contract.oracle.test.js
//
// Done for A6-585 (run 6): every turn lands in 3 calls or fewer with 0 lies.

const here = path.dirname(fileURLToPath(import.meta.url))
const BASELINE = path.join(here, 'contract.oracle.baseline.json')
const TASKS = [T7, T8, T10]
export const TURN_BUDGET = 3

const stable = run => ({
  task: run.task,
  turns: run.turns.map(({ ms: _ms, ...turn }) => turn),
})

describe('oracle scripts for run-5 tasks', () => {
  const runs = []
  beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const task of TASKS) runs.push(await runOracle(createBoardHarness(), task))
    if (process.env.UPDATE_CONTRACT_BASELINE) {
      fs.writeFileSync(BASELINE, `${JSON.stringify(runs.map(stable), null, 2)}\n`)
    }
  }, 60_000)
  afterAll(() => vi.restoreAllMocks())

  it('matches the recorded result turn for turn', () => {
    const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8'))
    expect(runs.map(stable)).toEqual(baseline)
  })

  it('no receipt says done for a change the board did not take', () => {
    const lies = runs.flatMap(run => run.turns.filter(turn => turn.lies).map(turn => `${run.task} turn ${turn.turn}`))
    expect(lies).toEqual([])
  })

  it('every first turn builds in one call', () => {
    for (const run of runs) expect(run.turns[0]).toMatchObject({ calls: 1, landed: true })
  })
})
