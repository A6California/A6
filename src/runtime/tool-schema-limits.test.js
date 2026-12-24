/**
 * @vitest-environment node
 *
 * Gemini builds a constrained decoder from the tool schemas when a round is
 * forced (tool_choice required) and answers HTTP 400 "the specified schema
 * produces a constraint that has too many states for serving" when they are too
 * big. A forced `change_board` round failed that way once because its list of
 * changes was capped with maxItems. These limits keep every tool Em can be
 * offered serveable; the per-call caps live in the handlers.
 */
import { describe, it, expect } from 'vitest'
import { CORE_TOOLS } from '../../server/agent-v2/tools/index.js'
import { schema as changeBoard } from '../../server/agent-v2/tools/changeBoard.js'
import { canvasBashSchema, canvasBashApplySchema } from './canvas-bash.js'

const ALL_TOOLS = [...CORE_TOOLS, changeBoard, canvasBashSchema, canvasBashApplySchema]
const MAX_DEPTH = 5
const MAX_ENUM = 20
// Measured on google/gemini-3.8-flash with tool_choice required: manage_task's capped list of 5-property
// objects is served; change_board's list of ~50-property objects fails at any cap (8 as much as 200).
const MAX_CAPPED_ITEM_PROPERTIES = 10

/** Every problem under one schema node: a list of what is too much, with where. */
function problems(node, path, depth = 0) {
  if (!node || typeof node !== 'object') return []
  const found = []
  if (depth > MAX_DEPTH) found.push(`${path}: nested deeper than ${MAX_DEPTH}`)
  const itemProperties = Object.keys(node.items?.properties || {}).length
  if (node.type === 'array' && node.maxItems != null && itemProperties > MAX_CAPPED_ITEM_PROPERTIES) {
    found.push(`${path}: maxItems on a list of ${itemProperties}-property objects (state the cap in the description and check it in the handler)`)
  }
  if (Array.isArray(node.enum) && node.enum.length > MAX_ENUM) found.push(`${path}: enum of ${node.enum.length}`)
  for (const key of ['anyOf', 'oneOf', 'allOf']) {
    if (node[key]) found.push(`${path}: ${key} (Gemini serves plain types best)`)
  }
  for (const [name, child] of Object.entries(node.properties || {})) found.push(...problems(child, `${path}.${name}`, depth + 1))
  if (node.items) found.push(...problems(node.items, `${path}[]`, depth + 1))
  return found
}

describe('tool schemas stay within what Gemini can serve', () => {
  it('offers at least the tools Em uses on every turn', () => {
    const names = ALL_TOOLS.map((tool) => tool.function.name)
    for (const name of ['change_board', 'memory', 'canvas_bash', 'observe_canvas']) expect(names).toContain(name)
  })

  it.each(ALL_TOOLS.map((tool) => [tool.function.name, tool]))('%s', (_name, tool) => {
    expect(problems(tool.function.parameters, tool.function.name)).toEqual([])
  })
})
