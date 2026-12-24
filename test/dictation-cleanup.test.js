import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  CLEANUP_PROMPT,
  acceptCleanup,
  cleanTranscript,
  localCleanup,
} from '../src/runtime/dictation/cleanup.js'

const CASES = JSON.parse(readFileSync(new URL('./fixtures/dictation/cleanup-cases.json', import.meta.url), 'utf8'))

function modelReplying(content, calls = []) {
  return async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), headers: init.headers })
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })
  }
}

describe('local cleanup rules', () => {
  for (const { raw, clean, why } of CASES.local) {
    it(`${JSON.stringify(raw)}${why ? ` (${why})` : ''}`, () => {
      expect(localCleanup(raw)).toBe(clean)
    })
  }

  it('is stable: cleaning clean text changes nothing', () => {
    for (const { clean } of CASES.local) expect(localCleanup(clean)).toBe(clean)
  })

  it('preserves paragraph boundaries in the offline fallback', () => {
    expect(localCleanup('um the demo went well\n\nuh the budget is fine')).toBe('The demo went well.\n\nThe budget is fine.')
  })
})

describe('model cleanup guard', () => {
  for (const { raw, cleaned, why } of CASES.tooFar) {
    it(`rejects: ${why}`, () => {
      expect(acceptCleanup(raw, cleaned).ok).toBe(false)
    })
  }
  for (const { raw, cleaned, why } of CASES.acceptable) {
    it(`accepts: ${why || cleaned}`, () => {
      expect(acceptCleanup(raw, cleaned)).toEqual({ ok: true })
    })
  }
})

describe('cleanTranscript', () => {
  const raw = 'Um, so I think we should, uh, ship the the journal on Friday.'

  it('uses the local rules when there is no model key', async () => {
    const calls = []
    const out = await cleanTranscript(raw, { keys: {}, fetchImpl: modelReplying('x', calls) })
    expect(out).toEqual({ text: 'So I think we should ship the journal on Friday.', raw, via: 'local' })
    expect(calls).toHaveLength(0)
  })

  it('returns the transcript untouched when cleanup is off', async () => {
    expect(await cleanTranscript(raw, { enabled: false, keys: { openrouter: 'sk-or-user' } })).toEqual({ text: raw, raw, via: 'off' })
  })

  it('sends the transcript as data to OpenRouter on the user’s key', async () => {
    const calls = []
    const cleaned = 'So I think we should ship the journal on Friday.'
    const out = await cleanTranscript(raw, { keys: { openrouter: 'sk-or-user' }, env: {}, fetchImpl: modelReplying(cleaned, calls) })
    expect(out).toEqual({ text: cleaned, raw, via: 'em' })
    expect(calls[0].url).toBe('https://openrouter.ai/api/v1/chat/completions')
    expect(calls[0].headers.authorization).toBe('Bearer sk-or-user')
    expect(calls[0].body.temperature).toBe(0)
    expect(calls[0].body.messages[0].content).toBe(CLEANUP_PROMPT)
    expect(calls[0].body.messages[1].content).toBe(`<transcript>${raw}</transcript>`)
  })

  it('uses Em for a short sentence needing a grammatical repair', async () => {
    expect(await cleanTranscript('we was late', { keys: { openrouter: 'k' }, env: {}, fetchImpl: modelReplying('We were late.') }))
      .toEqual({ text: 'We were late.', raw: 'we was late', via: 'em' })
  })

  it('keeps the model’s sentence and paragraph structure', async () => {
    const { raw: spoken, cleaned } = CASES.acceptable.find((c) => c.cleaned.includes('\n\n'))
    expect(await cleanTranscript(spoken, { keys: { openrouter: 'k' }, env: {}, fetchImpl: modelReplying(cleaned) }))
      .toEqual({ text: cleaned, raw: spoken, via: 'em' })
  })

  it('falls back to the local rules when the model goes too far', async () => {
    const out = await cleanTranscript(raw, { keys: { openrouter: 'k' }, env: {}, fetchImpl: modelReplying('We should ship the journal Friday.') })
    expect(out).toMatchObject({ text: 'So I think we should ship the journal on Friday.', via: 'local', fallback: 'dropped "i think"' })
  })

  it('falls back to the local rules when the model fails or is slow', async () => {
    const failing = async () => new Response('nope', { status: 500 })
    expect(await cleanTranscript(raw, { keys: { openrouter: 'k' }, env: {}, fetchImpl: failing })).toMatchObject({ via: 'local', fallback: 'error' })
    const slow = (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason))
    })
    expect(await cleanTranscript(raw, { keys: { openrouter: 'k' }, env: {}, fetchImpl: slow, timeoutMs: 20 })).toMatchObject({ via: 'local', fallback: 'timeout' })
  })

  it('strips quotes and tags a model wraps around its answer', async () => {
    const out = await cleanTranscript(raw, { keys: { openrouter: 'k' }, env: {}, fetchImpl: modelReplying('"So I think we should ship the journal on Friday."') })
    expect(out.text).toBe('So I think we should ship the journal on Friday.')
  })

  it('skips the model for a few words', async () => {
    const calls = []
    expect(await cleanTranscript('um okay', { keys: { openrouter: 'k' }, fetchImpl: modelReplying('x', calls) })).toMatchObject({ text: 'Okay.', via: 'local' })
    expect(calls).toHaveLength(0)
  })
})
