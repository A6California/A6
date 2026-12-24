import { describe, expect, it, vi } from 'vitest'
import {
  applyVisualCheckConsistency,
  applyVisualConfirmationConfidenceFloor,
  parseFastVisualVerification,
  runFastVisualVerification,
  runVisualDiagnostic,
} from './fastVisualVerification.js'

describe('fast visual verification', () => {
  it('parses a compact confirmed verdict', () => {
    expect(parseFastVisualVerification('{"status":"confirmed","observed":"green fill is visible","confidence":0.93}'))
      .toEqual({ status: 'confirmed', observed: 'green fill is visible', confidence: 0.93 })
  })

  it('demotes confirmed with missing or low confidence to uncertain', () => {
    expect(parseFastVisualVerification('{"status":"confirmed","observed":"maybe green","confidence":0.4}'))
      .toEqual({ status: 'uncertain', observed: 'maybe green', confidence: 0.4 })
    expect(parseFastVisualVerification('{"status":"confirmed","observed":"greenish"}'))
      .toEqual({ status: 'uncertain', observed: 'greenish', confidence: null })
    expect(applyVisualConfirmationConfidenceFloor('confirmed', 0.7)).toBe('confirmed')
    expect(applyVisualConfirmationConfidenceFloor('mismatch', 0.2)).toBe('mismatch')
  })

  it('fails closed on malformed model output', () => {
    expect(parseFastVisualVerification('looks okay')).toMatchObject({
      status: 'uncertain',
      confidence: null,
    })
  })

  it('rejects a confirmed verdict when its own observation contradicts the expectation', () => {
    expect(parseFastVisualVerification(
      '{"status":"confirmed","observed":"The headline is large, bold, sans-serif type.","confidence":0.9}',
      'The headline is visibly serif at 36px.',
    )).toMatchObject({ status: 'mismatch', confidence: 0.9 })
    expect(parseFastVisualVerification(
      '{"status":"confirmed","observed":"The two text blocks visibly overlap.","confidence":0.95}',
      'The text blocks fit without overlap.',
    )).toMatchObject({ status: 'mismatch', confidence: 0.95 })
    expect(parseFastVisualVerification('{"status":"confirmed","observed":"The two columns appear aligned.","confidence":0.95}', 'The columns share equal outer gutters and the same right edge.'))
      .toMatchObject({ status: 'uncertain', confidence: 0.95 })
  })

  it('never lets a confirmed summary outrank its structured checks', () => {
    expect(applyVisualCheckConsistency('confirmed', [{ status: 'mismatch' }])).toBe('mismatch')
    expect(parseFastVisualVerification(
      '{"status":"confirmed","observed":"The page is visible.","confidence":0.95,"checks":[{"claim":"right edges match","status":"not_established","evidence":"the crop excludes the outer edge"}]}',
      'The columns have matching right edges.',
    )).toMatchObject({ status: 'uncertain', confidence: 0.95 })
  })

  it('uses the fast vision model with a small response budget', async () => {
    const fetchImpl = vi.fn(async (_url, options) => ({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: '{"status":"mismatch","observed":"the node is still white","confidence":0.91}' } }],
        usage: { total_tokens: 72 },
      }),
      request: JSON.parse(options.body),
    }))
    const result = await runFastVisualVerification({
      dataUrl: 'data:image/png;base64,abc',
      expectation: 'the node has a green background',
      apiKey: 'test-key',
      fetchImpl,
    })

    expect(result).toMatchObject({ status: 'mismatch', tokens: 72 })
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body)
    expect(body.model).toBe('google/gemini-2.5-flash-lite')
    expect(body.max_tokens).toBe(320)
    expect(body.temperature).toBe(0)
  })

  it('gives an uncertain focused result a richer diagnostic pass', async () => {
    const fetchImpl = vi.fn(async (_url, options) => ({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: '{"status":"mismatch","observed":"The headline remains sans-serif.","confidence":0.96,"checks":[{"claim":"headline is serif","status":"mismatch","evidence":"letterforms have no serifs"}],"likelyCause":"font family did not render","nextAction":"inspect computed font family"}' } }],
        usage: { total_tokens: 118 },
      }),
      request: JSON.parse(options.body),
    }))
    const result = await runVisualDiagnostic({
      focusedDataUrl: 'data:image/png;base64,focus',
      contextDataUrl: 'data:image/png;base64,frame',
      expectation: 'The headline is visibly serif.',
      evidence: { targets: [{ id: 'headline', style: { fontFamily: 'Georgia' } }] },
      prior: { status: 'uncertain', observed: 'Large headline is visible.' },
      apiKey: 'test-key',
      fetchImpl,
    })

    expect(result).toMatchObject({ status: 'mismatch', confidence: 0.96, likelyCause: 'font family did not render', tokens: 118 })
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body)
    expect(body.model).toBe('google/gemini-3-flash-preview')
    expect(body.max_tokens).toBe(520)
    expect(body.messages[1].content.filter(item => item.type === 'image_url')).toHaveLength(2)
  })
})
