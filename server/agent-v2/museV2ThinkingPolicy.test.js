/**
 * Regression: the local Em handler must not emit generic pipeline thinking traces.
 * Meaningful traces belong in runAgentLoop (e.g. round timing), not setup boilerplate.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const EM_RUNTIME_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../src/runtime/muse.js',
)

/** Generic pipeline strings removed from the hosted em-v2 handler — must not return here. */
const BANNED_HANDLER_THINKING_STRINGS = [
  'Loading memory and board context',
  'Reading the current canvas',
  'Preparing Em',
  'Calling the model',
  "text: 'Done', state: 'complete'",
]

describe('local Em thinking trace policy', () => {
  const source = readFileSync(EM_RUNTIME_PATH, 'utf8')

  it('does not contain banned generic pipeline thinking strings', () => {
    for (const banned of BANNED_HANDLER_THINKING_STRINGS) {
      expect(source, `found banned thinking string: ${banned}`).not.toContain(banned)
    }
  })

  it('does not track streamedFirstContent for a synthetic Writing trace', () => {
    expect(source).not.toContain('streamedFirstContent')
  })
})
