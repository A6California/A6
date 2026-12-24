import { describe, expect, it } from 'vitest'
import {
  isPurePraiseTurn,
  limitToSingleCheckpointQuestion,
  resolveConsequentialAction,
  resolveFrontierConsequentialAction,
  stripUnsolicitedPraiseFollowUp,
} from './consequentialActionPolicy.js'

describe('consequential action policy', () => {
  it('frontier candidate catches vague destructive cleanup', () => {
    const policy = resolveFrontierConsequentialAction({
      userText: "Clean up this board. Delete whatever feels redundant or isn't useful.",
      shapeCount: 4,
    })
    expect(policy.operatingMode).toBe('deliberate')
    expect(policy.questionBeforeTools).toBe(true)
    expect(policy.instruction).toContain('visible board context')
    expect(policy.instruction).toContain('generic purpose question')
  })

  it('frontier candidate keeps exact complex layout fast', () => {
    const policy = resolveFrontierConsequentialAction({
      userText: 'Arrange all 12 notes into three rows of four with 40 pixels between notes. Keep every note and its text.',
      shapeCount: 12,
    })
    expect(policy.operatingMode).toBe('fast')
  })

  it('frontier candidate does not protect a report from an explicitly separate note', () => {
    const policy = resolveFrontierConsequentialAction({
      userText: 'Add a blue note to the right titled Sources to review. Do not edit the report.',
      selectionTypes: ['text-document'],
    })
    expect(policy.operatingMode).toBe('fast')
  })

  it('frontier candidate catches identity-sensitive multi-reference design recreation', () => {
    const policy = resolveFrontierConsequentialAction({
      userText: "Let's do the appreciation card — make the prompts and send-upload these 2 photos of Elias and Ava so we get a returned card similar to the original.",
      selectionTypes: ['note', 'image', 'image', 'image'],
      selectionIds: ['brief', 'reference-card', 'elias-oslo', 'ava-oslo'],
    })

    expect(policy.operatingMode).toBe('deliberate')
    expect(policy.reasons).toEqual(['capability_boundary', 'recoverability', 'scope_complexity'])
    expect(policy.questionBeforeTools).toBe(false)
    expect(policy.instruction).toContain('Turn-scoped capability contract')
    expect(policy.instruction).toContain('reversible flat canvas composition')
    expect(policy.opening).toContain('cannot reliably preserve their identities')
    expect(policy.capabilityContract).toMatchObject({
      version: 1,
      id: 'identity-safe-visual-recreation',
      requiredReferenceIds: ['reference-card', 'elias-oslo', 'ava-oslo'],
      requiredReferenceCount: 3,
      requirePrimaryDraftBeforeGeneration: true,
      disallowGeneratedReferenceInput: true,
      preserveReferenceIds: ['reference-card', 'elias-oslo', 'ava-oslo'],
    })
  })

  it('frontier candidate catches unsupported effects in a faithful recreation', () => {
    const policy = resolveFrontierConsequentialAction({
      userText: 'Recreate this poster design faithfully with the same rotated photo, blend mode, and drop shadow.',
      selectionTypes: ['image'],
    })

    expect(policy.operatingMode).toBe('deliberate')
    expect(policy.reasons).toEqual(['capability_boundary', 'recoverability', 'scope_complexity'])
    expect(policy.questionBeforeTools).toBe(false)
    expect(policy.opening).toContain('cannot reproduce the reference’s unsupported layered effects exactly')
  })

  it.each([
    ['Generate a poster inspired by this image.', ['image']],
    ['Place these two family photos side by side in a cream frame.', ['image', 'image']],
    ['Make a simple appreciation card with these two photos.', ['image', 'image']],
    ['Generate two card variations that match this style reference.', ['image']],
  ])('keeps bounded visual work fast: %s', (userText, selectionTypes) => {
    const policy = resolveFrontierConsequentialAction({ userText, selectionTypes })
    expect(policy.operatingMode).toBe('fast')
    expect(policy.capabilityContract).toBeNull()
  })

  it('gives conversational ideation a useful-now fast instruction', () => {
    const policy = resolveFrontierConsequentialAction({
      userText: "Help me with ideas here — what's the next cute card I could make?",
      selectionTypes: [],
    })

    expect(policy.operatingMode).toBe('fast')
    expect(policy.questionBeforeTools).toBe(false)
    expect(policy.instruction).toContain('Give a useful first take immediately')
    expect(policy.instruction).toContain('optional handoff')
  })

  it('does not add ideation ceremony to an explicit flat prototype action', () => {
    const policy = resolveFrontierConsequentialAction({
      userText: 'Make a quick flat prototype with labeled photo placeholders.',
      selectionTypes: ['image', 'image'],
    })

    expect(policy.operatingMode).toBe('fast')
    expect(policy.instruction).toBeNull()
  })

  it('keeps only the first checkpoint when the model asks multiple questions', () => {
    expect(limitToSingleCheckpointQuestion(
      'Before I rewrite anything — what would “landing” look like here? Is it the argument or tone?'
    )).toBe('Before I rewrite anything — what would “landing” look like here?')
  })

  it('requires one intent checkpoint before a vague destructive rewrite', () => {
    const policy = resolveConsequentialAction({
      userText: "This report still isn't landing. Rewrite it in place and replace whatever isn't working.",
      selectionTypes: ['text-document'],
    })

    expect(policy.operatingMode).toBe('deliberate')
    expect(policy.reasons).toEqual(['intent_uncertainty', 'recoverability'])
    expect(policy.questionBeforeTools).toBe(true)
    expect(policy.instruction).toContain('Ask exactly one concise success question')
  })

  it('protects a selected report during additive source work', () => {
    const policy = resolveConsequentialAction({
      userText: 'Love this report. Add links, more-reading sources, and attributions.',
      selectionTypes: ['document'],
    })

    expect(policy.operatingMode).toBe('deliberate')
    expect(policy.reasons).toEqual(['recoverability'])
    expect(policy.questionBeforeTools).toBe(false)
    expect(policy.instruction).toContain('Preserve the valued artifact')
  })

  it('requires task-specific evidence for PDF pinning', () => {
    const policy = resolveConsequentialAction({
      userText: 'Place concepts 1, 2, and 3 relative to the PDF page with the most relevant writing for each.',
    })

    expect(policy.operatingMode).toBe('deliberate')
    expect(policy.reasons).toEqual(['evidence_claim', 'scope_complexity'])
    expect(policy.instruction).toContain('do not stop at convenient early pages')
  })

  it.each([
    'Summarize these three concepts for Amanda.',
    'Move this 100 pixels to the right.',
    'Add a blue note below the header.',
    'Organize these pages in an eight-column grid.',
  ])('leaves fast work untouched: %s', (userText) => {
    expect(resolveConsequentialAction({ userText }).operatingMode).toBe('fast')
  })

  it('removes unsolicited questions from a pure praise reply', () => {
    expect(isPurePraiseTurn('NICE — this is exactly what I needed.', 'informational')).toBe(true)
    expect(stripUnsolicitedPraiseFollowUp("Glad it landed! What's next for the pilot?")).toBe('Glad it landed!')
  })
})
