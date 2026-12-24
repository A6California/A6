import { describe, expect, it } from 'vitest'
import { emPromptStamp } from '../server/agent-v2/prompt/emPrompt.js'
import { buildTurnRecord } from '../src/runtime/turn-journal.js'
import { promptVersionOf } from '../src/runtime/muse-reactions.js'

// Feedback rows and the turn journal say which prompt file Em read, not the retired soul's version.
describe('prompt stamp', () => {
  it('names the profile, the file version when it has one, and a hash of the file', () => {
    expect(emPromptStamp('skills')).toMatch(/^em-skills-v[\d.]+-[0-9a-f]{8}$/)
    expect(emPromptStamp('empowered')).toMatch(/^em-empowered-(v[\d.]+-)?[0-9a-f]{8}$/)
    expect(emPromptStamp('empowered')).not.toBe(emPromptStamp('skills'))
  })

  it('goes on the journal row', () => {
    const stamp = emPromptStamp('empowered')
    expect(buildTurnRecord({ ok: true, profile: 'empowered', prompt: stamp }).prompt).toBe(stamp)
    expect(buildTurnRecord({ ok: true, prompt: 'not a stamp!' })).not.toHaveProperty('prompt')
  })

  it('a reaction takes its turn stamp, else names only the profile, else says unknown', () => {
    expect(promptVersionOf({ prompt: 'em-skills-v2.2-1a2b3c4d' })).toBe('em-skills-v2.2-1a2b3c4d')
    // A turn from before stamps: today's file hash could be the wrong one, so none is given.
    expect(promptVersionOf({ profile: 'empowered' })).toBe('em-empowered-unstamped')
    expect(promptVersionOf(null)).toBe('em-unknown')
  })
})
