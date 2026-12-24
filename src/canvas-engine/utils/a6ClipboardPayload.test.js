import { describe, expect, it } from 'vitest'
import { isA6ShapesPayload, parseA6ShapesPayload } from './a6ClipboardPayload.js'

const SAMPLE = JSON.stringify({
  __a6_shapes__: [{ id: 'note-1', type: 'note', props: { content: 'hi' } }],
})

describe('parseA6ShapesPayload', () => {
  it('parses a valid envelope', () => {
    const parsed = parseA6ShapesPayload(SAMPLE)
    expect(parsed?.__a6_shapes__).toHaveLength(1)
    expect(parsed.__a6_shapes__[0].id).toBe('note-1')
  })

  it('tolerates leading and trailing whitespace', () => {
    expect(parseA6ShapesPayload(`\n  ${SAMPLE}\n`)).not.toBeNull()
  })

  it('rejects non-envelope text', () => {
    expect(parseA6ShapesPayload('hello from Em')).toBeNull()
    expect(parseA6ShapesPayload('{"foo":1}')).toBeNull()
    expect(parseA6ShapesPayload('{"__a6_shapes__":"nope"}')).toBeNull()
    expect(parseA6ShapesPayload(null)).toBeNull()
    expect(parseA6ShapesPayload(undefined)).toBeNull()
  })

  it('rejects malformed JSON that mentions the key', () => {
    expect(parseA6ShapesPayload('{ "__a6_shapes__": [')).toBeNull()
  })
})

describe('isA6ShapesPayload', () => {
  it('is true only for valid envelopes', () => {
    expect(isA6ShapesPayload(SAMPLE)).toBe(true)
    expect(isA6ShapesPayload(`  ${SAMPLE}  `)).toBe(true)
    expect(isA6ShapesPayload('plain prose')).toBe(false)
  })
})
