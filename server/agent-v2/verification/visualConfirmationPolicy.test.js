import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// Em's one prompt file (src/runtime/localPrompt.js reads it).
const EM_PROMPT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../prompt/em-prompt.md',
)

describe('Em visual confirmation policy', () => {
  const source = readFileSync(EM_PROMPT_PATH, 'utf8')

  it('does not equate client action success or fingerprints with human-visible proof', () => {
    expect(source).toContain('Say you added, moved, or finished something only when a tool this turn confirms it landed.')
    expect(source).toContain('If a change was sent but not confirmed, don\'t call it done.')
    expect(source).toContain('Never say "it looks right" or "I can see it" without looking')
  })
})
