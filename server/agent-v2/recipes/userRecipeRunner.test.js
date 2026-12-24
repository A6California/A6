import { describe, expect, it, vi } from 'vitest'

vi.mock('../fetchers/index.js', () => ({
  searchWeb: vi.fn(async () => ({
    summary: 'Design culture is moving toward quieter product systems.',
    keyPoints: [
      'Teams are using editorial rituals to sharpen product decisions.',
      'Visual references help founders make taste concrete.',
    ],
    sourceUrls: ['https://example.com/design'],
    results: [{ title: 'Quiet product systems', url: 'https://example.com/design' }],
    images: ['https://example.com/design.jpg'],
  })),
}))

import { runUserRecipe } from './userRecipeRunner.js'

describe('user recipe runner', () => {
  it('compiles a validated user recipe into provenance-stamped canvas ops', async () => {
    const result = await runUserRecipe({
      apiKey: 'test-key',
      job: {
        jobId: 'mj_user_recipe',
        userId: 'user-test',
        surfaceId: 'daily-2026-05-18',
        targetDate: '2026-05-18',
        createdAt: '2026-05-18T07:00:00.000Z',
        userRecipeConfig: {
          id: 'user-design-founder',
          template: 'daily_briefing',
          name: 'Design Founder Briefing',
          trigger: { type: 'manual' },
          inputs: [
            { type: 'web_search', query: 'design culture', preferredDomains: ['example.com'], includeImages: true },
            { type: 'recent_canvas_work' },
          ],
          task: { type: 'briefing', lens: 'design founder' },
          output: {
            destination: { type: 'daily_canvas' },
            sections: ['previous_work', 'signals', 'question', 'references', 'image'],
            imagePolicy: 'auto',
          },
        },
      },
      surfaceStore: {
        getRecentEpisodesAcrossSurfaces: vi.fn(async () => [
          { surfaceId: 'daily-2026-05-17', summary: 'Explored visual placement quality.' },
        ]),
      },
    })

    expect(result.summary).toBe('Quiet product systems')
    expect(result.sourceUrls).toEqual(['https://example.com/design'])
    expect(result.ops.length).toBeGreaterThanOrEqual(4)
    expect(result.ops.every((op) => op.params.config.meta.source === 'recipe:user-design-founder')).toBe(true)
    expect(result.ops.some((op) => op.params.type === 'image')).toBe(true)
    expect(result.ops.some((op) => op.params.type === 'document')).toBe(true)
  })

  it('dates the subtitle with the delivery day on a Mac west of UTC (A6-652)', async () => {
    const priorTz = process.env.TZ // env-check: ignore
    process.env.TZ = 'America/Los_Angeles' // env-check: ignore
    try {
      const result = await runUserRecipe({
        apiKey: 'test-key',
        job: {
          jobId: 'mj_user_recipe_pacific',
          userId: 'user-test',
          surfaceId: 'daily-2026-11-27',
          targetDate: '2026-11-27',
          timezone: 'America/Los_Angeles',
          createdAt: '2026-11-27T13:00:00.000Z',
          userRecipeConfig: {
            id: 'user-hci-papers',
            template: 'daily_briefing',
            name: 'HCI + Design papers',
            trigger: { type: 'manual' },
            inputs: [{ type: 'web_search', query: 'hci papers' }],
            task: { type: 'briefing' },
            output: { destination: { type: 'daily_canvas' }, sections: ['signals'] },
          },
        },
      })
      const ops = JSON.stringify(result.ops)
      expect(ops).toContain('Friday, Nov 27 - briefing')
      expect(ops).not.toContain('Thursday, Nov 26')
    } finally {
      if (priorTz === undefined) delete process.env.TZ // env-check: ignore
      else process.env.TZ = priorTz // env-check: ignore
    }
  })
})
