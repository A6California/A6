import { describe, expect, it, vi } from 'vitest'
import {
  buildRecipeEpisodeSummary,
  formatRecipeOriginLabel,
  buildRecentRecipeRunsBriefing,
} from './recipeProvenance.js'

describe('recipeProvenance', () => {
  it('formats recipe episode summaries with query and sources', () => {
    const summary = buildRecipeEpisodeSummary({
      recipeName: 'Morning Briefing',
      recipeId: 'morning-briefing',
      job: { preview: false },
      result: {
        summary: 'Agentic workflows',
        query: 'design founder monocle',
        sourceUrls: ['https://example.com/a'],
      },
    })
    expect(summary).toContain('Scheduled briefing')
    expect(summary).toContain('https://example.com/a')
    expect(summary).toContain('design founder')
  })

  it('labels recipe origins for memory formatting', () => {
    expect(formatRecipeOriginLabel('recipe:morning-briefing')).toContain('scheduled briefing')
    expect(formatRecipeOriginLabel('recipe-preview:user-x')).toContain('preview')
  })

  it('builds recent runs briefing from KV log', async () => {
    const kv = {
      lrange: vi.fn(async () => [
        JSON.stringify({
          recipeId: 'morning-briefing',
          recipeName: 'Morning Briefing',
          preview: false,
          completedAt: '2026-05-19T05:02:00.000Z',
          query: 'design culture',
          sourceUrls: ['https://dezeen.com/x'],
          headline: 'Signals today',
        }),
      ]),
    }
    const text = await buildRecentRecipeRunsBriefing(kv, 'u1', 'daily-2026-05-19')
    expect(text).toContain('Scheduled automations')
    expect(text).toContain('dezeen.com')
    expect(text).toContain('you placed this briefing')
  })
})
