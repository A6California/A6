import { describe, expect, it, vi } from 'vitest'
import { consumeVisualReviewBudget, parseVisualReviewResponse, releaseVisualReviewBudget, runVisualLayoutReview } from './visualReview.js'

describe('visual layout review helpers', () => {
  it('parses structured JSON findings', () => {
    const result = parseVisualReviewResponse(`\`\`\`json
{
  "ok": false,
  "impression": "The card copy visibly collides with the footer.",
  "findings": [{
    "severity": "error",
    "area": "insight cards",
    "issue": "Insight text overlaps the callout band.",
    "recommendation": "Tighten the insight copy or shrink the font."
  }]
}
\`\`\``)

    expect(result.ok).toBe(false)
    expect(result.findings).toHaveLength(1)
    expect(result.findings[0]).toMatchObject({
      severity: 'error',
      area: 'insight cards',
      recommendation: 'Tighten the insight copy or shrink the font.',
    })
  })

  it('degrades non-JSON output into an unstructured note', () => {
    const result = parseVisualReviewResponse('Looks mostly good, but the first card is cramped.')

    expect(result.ok).toBeNull()
    expect(result.note).toContain('non-JSON')
    expect(result.findings[0].issue).toContain('first card is cramped')
  })

  it('enforces a small per-turn budget', () => {
    const ctx = { visualReviewBudget: { used: 0, max: 1 } }

    expect(consumeVisualReviewBudget(ctx).ok).toBe(true)
    const second = consumeVisualReviewBudget(ctx)
    expect(second.ok).toBe(false)
    expect(second.reason).toBe('visual-review-budget-exhausted')
  })

  it('releases a reserved review when capture fails before model inspection', () => {
    const ctx = { visualReviewBudget: { used: 1, max: 1 } }

    expect(releaseVisualReviewBudget(ctx)).toEqual({ used: 0, max: 1 })
    expect(consumeVisualReviewBudget(ctx).ok).toBe(true)
  })

  it('judges styled pages against the card and the reference images', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: '{"ok":true,"styleMatch":3,"findings":[]}' } }] }) }))
    const result = await runVisualLayoutReview({
      dataUrl: 'data:image/png;base64,AAAA',
      context: { style: 'Quiet Editorial: serif display, mono body.', pageCount: 3, visionModel: 'test/vision' },
      referenceUrls: ['data:image/jpeg;base64,BBBB'],
      apiKey: 'test-key',
      fetchImpl,
    })
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body)
    expect(body.messages[0].content).toMatch(/same style as the references/)
    const parts = body.messages[1].content
    expect(parts.filter(p => p.type === 'image_url').map(p => p.image_url.url)).toEqual(['data:image/png;base64,AAAA', 'data:image/jpeg;base64,BBBB'])
    expect(parts[0].text).toMatch(/Style card: Quiet Editorial[\s\S]*3 pages[\s\S]*1 reference image/)
    expect(result).toMatchObject({ ok: true, styleMatch: 3 })
  })
})
