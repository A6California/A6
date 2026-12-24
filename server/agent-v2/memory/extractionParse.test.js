import { describe, expect, it } from 'vitest'
import { firstJsonObject, parseExtraction } from './extractionParse.js'

const good = {
  episodeSummary: 'User asked for a 6am follow-up note tomorrow.',
  signalLevel: 'medium',
  newFacts: [{ content: 'Starts work at 6am', type: 'preference' }],
  surfaceTags: ['follow-up'],
  shouldRemember: true,
}
const json = JSON.stringify(good, null, 2)

describe('parseExtraction', () => {
  it('parses plain JSON', () => {
    const out = parseExtraction(json)
    expect(out.ok).toBe(true)
    expect(out.extraction).toMatchObject({ episodeSummary: good.episodeSummary, shouldRemember: true })
    expect(out.extraction.newFacts).toEqual([{ content: 'Starts work at 6am', type: 'preference' }])
  })

  it('strips a ```json fence', () => {
    expect(parseExtraction('```json\n' + json + '\n```').ok).toBe(true)
    expect(parseExtraction('```\n' + json + '\n```').ok).toBe(true)
  })

  it('ignores leading and trailing prose', () => {
    const out = parseExtraction(`Here is the extraction:\n${json}\nLet me know if you need more.`)
    expect(out.ok).toBe(true)
    expect(out.extraction.surfaceTags).toEqual(['follow-up'])
  })

  it('keeps braces inside strings', () => {
    const out = parseExtraction(JSON.stringify({ ...good, episodeSummary: 'User typed {x} and "}" on the board.' }))
    expect(out.ok).toBe(true)
    expect(out.extraction.episodeSummary).toBe('User typed {x} and "}" on the board.')
  })

  it('accepts curly quotes used as delimiters', () => {
    const smart = '{“episodeSummary”: “User asked about warm grey.”, “newFacts”: [], “shouldRemember”: true}'
    const out = parseExtraction(smart)
    expect(out.ok).toBe(true)
    expect(out.extraction.episodeSummary).toBe('User asked about warm grey.')
  })

  it('classifies a reply cut off mid-object as truncated', () => {
    const cut = '{\n  "episodeSummary": "The user asked'
    expect(parseExtraction(cut)).toEqual({ ok: false, why: 'truncated' })
    expect(parseExtraction('```json\n' + cut)).toEqual({ ok: false, why: 'truncated' })
  })

  it('treats finish_reason length as truncated when nothing parses', () => {
    expect(parseExtraction('The user asked', { finishReason: 'length' })).toEqual({ ok: false, why: 'truncated' })
  })

  it('classifies prose with no object as no-json', () => {
    expect(parseExtraction('Nothing worth remembering here.')).toEqual({ ok: false, why: 'no-json' })
  })

  it('classifies other JSON as bad-shape', () => {
    expect(parseExtraction('{"answer": 42}')).toEqual({ ok: false, why: 'bad-shape' })
    expect(parseExtraction('{episodeSummary: nope}')).toEqual({ ok: false, why: 'bad-shape' })
  })

  it('drops wrongly typed fields instead of failing', () => {
    const out = parseExtraction(JSON.stringify({
      episodeSummary: 12, newFacts: ['Likes warm grey', { nope: 1 }, { content: '  ' }], surfaceTags: 'x', shouldRemember: 'true', signalLevel: 'huge',
    }))
    expect(out.ok).toBe(true)
    expect(out.extraction).toEqual({
      episodeSummary: undefined, signalLevel: undefined, newFacts: [{ content: 'Likes warm grey', type: undefined }], surfaceTags: [], shouldRemember: true,
    })
  })

  it('never returns model text on failure', () => {
    const out = parseExtraction('Secret prose about Kari {"episodeSummary": "Kari')
    expect(JSON.stringify(out)).not.toMatch(/Kari|Secret/)
  })
})

describe('firstJsonObject', () => {
  it('returns null without a brace and open for an unclosed object', () => {
    expect(firstJsonObject('none')).toBeNull()
    expect(firstJsonObject('{"a": {"b": 1}')).toEqual({ open: true })
    expect(firstJsonObject('x {"a": 1} {"b": 2}')).toEqual({ text: '{"a": 1}' })
  })
})
