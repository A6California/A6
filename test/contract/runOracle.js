import { boardShapes, diffBoards } from './boardHarness.js'

/**
 * Play one task's turns on a fresh board. Per turn: calls, time, receipt
 * lies, whether it landed, and which shapes outside the change moved.
 */
export async function runOracle(harness, task) {
  harness.reset()
  const ctx = {}
  const turns = []
  for (const [index, turn] of task.turns.entries()) {
    const startCall = harness.calls.length
    const before = boardShapes()
    turn.prepare?.(before, ctx)
    let crash = null
    try {
      await turn.run(harness, ctx)
    } catch (error) {
      crash = error.message
    }
    const after = boardShapes()
    const calls = harness.calls.slice(startCall)
    const diff = diffBoards(before, after)
    const problems = crash ? [`oracle crashed: ${crash}`] : turn.check(after, ctx)
    turns.push({
      turn: index + 1,
      ask: turn.ask,
      calls: calls.length,
      tools: calls.map(c => c.name),
      ms: Math.round(calls.reduce((sum, c) => sum + c.ms, 0)),
      lies: calls.filter(c => c.lie).length,
      landed: problems.length === 0,
      problems,
      touched: diff.added.length + diff.removed.length + Object.keys(diff.changed).length,
    })
  }
  return { task: task.id, title: task.title, turns }
}
