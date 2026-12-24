import { describe, expect, it } from 'vitest'
import { normalizeUserRecipeConfig } from './userRecipeSchema.js'

describe('user recipe schema', () => {
  it('accepts a constrained scheduled briefing recipe', () => {
    const result = normalizeUserRecipeConfig({
      id: 'user-design-founder',
      template: 'daily_briefing',
      name: 'Design Founder Briefing',
      trigger: {
        type: 'schedule',
        schedule: {
          type: 'weekdays',
          time: '07:00',
          timezone: 'America/Los_Angeles',
        },
      },
      inputs: [
        {
          type: 'web_search',
          query: 'design culture product craft',
          preferredDomains: ['monocle.com'],
          includeImages: true,
        },
        { type: 'recent_canvas_work', lookbackDays: 7 },
      ],
      task: { type: 'briefing', lens: 'design founder' },
      output: {
        destination: { type: 'daily_canvas' },
        format: 'card',
        sections: ['previous_work', 'signals', 'question', 'references', 'image'],
        length: 'short',
        imagePolicy: 'auto',
      },
    })

    expect(result.ok).toBe(true)
    expect(result.recipe.intent).toBeTruthy()
    expect(result.recipe.layoutVariant).toBe('document_only')
    expect(result.recipe.executionMode).toBe('template')
    expect(result.recipe.trigger.schedule.cron).toBe('0 7 * * 1,2,3,4,5')
    expect(result.summary).toContain('Weekdays at 07:00 America/Los_Angeles')
  })

  it('allows uploaded-image critique drafts while warning about event triggers', () => {
    const result = normalizeUserRecipeConfig({
      id: 'user-image-critique',
      name: 'Image critique',
      trigger: { type: 'uploaded_asset' },
      inputs: [{ type: 'uploaded_image', imageUrl: 'https://example.com/image.jpg' }],
      task: { type: 'critique', lens: 'editorial design' },
      output: {
        sections: ['image', 'critique', 'question'],
        imagePolicy: 'required',
      },
    })

    expect(result.ok).toBe(true)
    expect(result.warnings.join(' ')).toContain('manual preview/run')
  })

  it('accepts a meeting_notes recipe with transcript input', () => {
    const result = normalizeUserRecipeConfig({
      id: 'user-meeting-notes',
      template: 'meeting_notes',
      name: 'Meeting Breakdown',
      trigger: { type: 'transcript_import' },
      inputs: [
        { type: 'transcript', text: 'Alice: hello\nBob: hi', format: 'auto' },
      ],
      task: { type: 'meeting_breakdown', lens: 'action-oriented' },
      output: {
        destination: { type: 'daily_canvas' },
        format: 'card',
        sections: ['decisions', 'action_items', 'topics', 'open_questions'],
        length: 'medium',
      },
      layoutVariant: 'spatial',
    })

    expect(result.ok).toBe(true)
    expect(result.recipe.template).toBe('meeting_notes')
    expect(result.recipe.task.type).toBe('meeting_breakdown')
    expect(result.recipe.layoutVariant).toBe('spatial')
    expect(result.recipe.output.sections).toEqual(
      expect.arrayContaining(['decisions', 'action_items', 'topics', 'open_questions'])
    )
    expect(result.recipe.inputs[0].type).toBe('transcript')
  })

  it('rejects unsupported execution surfaces', () => {
    const result = normalizeUserRecipeConfig({
      name: 'Arbitrary workflow',
      template: 'custom_code',
      inputs: [{ type: 'shell', command: 'do stuff' }],
      output: { destination: { type: 'email' } },
    })

    expect(result.ok).toBe(false)
    expect(result.errors).toEqual(
      expect.arrayContaining([
        'Unsupported template: custom_code',
        'Unsupported input type: shell',
        'Unsupported destination: email',
      ])
    )
  })
})

describe('user recipe appearance (A6-634)', () => {
  const base = {
    id: 'user-arxiv',
    name: 'Morning arXiv',
    trigger: { type: 'manual' },
    inputs: [{ type: 'web_search', query: 'arxiv design' }],
  }

  it('keeps size, shadow, background and one-document delivery', () => {
    const result = normalizeUserRecipeConfig({
      ...base,
      output: { appearance: { w: 720, h: 900, background: '#FAE4E0', shadow: false, frame: false } },
    })
    expect(result.ok).toBe(true)
    expect(result.recipe.output.appearance).toEqual({ w: 720, h: 900, background: '#FAE4E0', shadow: false, frame: false })
  })

  it('survives a second pass, as when a draft is previewed or approved', () => {
    const first = normalizeUserRecipeConfig({ ...base, output: { appearance: { w: 720, shadow: false } } })
    const second = normalizeUserRecipeConfig(first.recipe, { id: first.recipe.id })
    expect(second.recipe.output.appearance).toEqual({ w: 720, shadow: false })
    expect(second.warnings.join(' ')).not.toMatch(/not kept/)
  })

  it('clamps sizes and drops a background that is not a hex colour, with a warning', () => {
    const result = normalizeUserRecipeConfig({
      ...base,
      output: { appearance: { w: 99999, h: 10, background: 'url(javascript:alert(1))', glow: true } },
    })
    expect(result.ok).toBe(true)
    expect(result.recipe.output.appearance.w).toBe(2400)
    expect(result.recipe.output.appearance.h).toBe(160)
    expect(result.recipe.output.appearance.background).toBeUndefined()
    const warnings = result.warnings.join(' ')
    expect(warnings).toMatch(/background/)
    expect(warnings).toMatch(/glow/)
  })

  it('warns about output and top-level keys it does not keep', () => {
    const result = normalizeUserRecipeConfig({
      ...base,
      size: { w: 720 },
      output: { shadow: false, sections: ['signals'] },
    })
    expect(result.ok).toBe(true)
    const warnings = result.warnings.join(' ')
    expect(warnings).toMatch(/output\.shadow/)
    expect(warnings).toMatch(/size/)
  })

  it('leaves appearance out when none was asked for', () => {
    const result = normalizeUserRecipeConfig(base)
    expect(result.recipe.output.appearance).toBeUndefined()
  })
})
