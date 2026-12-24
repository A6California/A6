/**
 * The turn after a homepage capture must open the story hrefs in that result.
 * Scripted model. No live spend.
 */
import { describe, expect, it } from 'vitest'
import { runAgentLoop } from '../loop.js'
import { schema as captureSchema } from './capturePage.js'

describe('capture story turn', () => {
  it('captures a homepage, then opens the story hrefs from that result', async () => {
    const calls = []
    let step = 0
    const result = await runAgentLoop({
      messages: [{ role: 'user', content: 'Capture the top two stories from that page' }],
      latestUserMessage: 'Capture the top two stories from that page',
      tools: [captureSchema],
      llm: async ({ messages }) => {
        step += 1
        if (step === 1) {
          return {
            content: '',
            toolCalls: [{
              id: 'home',
              name: 'capture_page',
              arguments: { urls: ['https://fixture.test/'], target: 'fold' },
            }],
          }
        }
        if (step === 2) {
          const tool = [...messages].reverse().find((message) => message.role === 'tool')
          const body = JSON.parse(tool?.content || '{}')
          const stories = Array.isArray(body.stories) ? body.stories : []
          return {
            content: '',
            toolCalls: [{
              id: 'stories',
              name: 'capture_page',
              arguments: {
                urls: stories.slice(0, 2).map((item) => item.href),
                target: 'subject',
              },
            }],
          }
        }
        return {
          content: 'The next two pages are the chair story and the paper story.',
          toolCalls: [],
        }
      },
      onToolCall: async (call) => {
        calls.push(call.arguments)
        if (call.arguments?.urls?.[0] === 'https://fixture.test/') {
          return {
            placed: true,
            stories: [
              { text: 'A quiet chair', href: 'https://fixture.test/2024/quiet-chair' },
              { text: 'Paper still life', href: 'https://fixture.test/stories/paper' },
            ],
            summary: 'Story links: "A quiet chair" https://fixture.test/2024/quiet-chair; "Paper still life" https://fixture.test/stories/paper. Use these hrefs for the next capture. Do not open a search page instead.',
          }
        }
        return { placed: true, stories: [], summary: 'Captured the story pages.' }
      },
      sseWriter: { write: () => {} },
      maxRounds: 4,
    })

    expect(calls.map((call) => call.urls)).toEqual([
      ['https://fixture.test/'],
      ['https://fixture.test/2024/quiet-chair', 'https://fixture.test/stories/paper'],
    ])
    expect(JSON.stringify(calls)).not.toMatch(/[?&](s|q)=|\/search/)
    expect(result.content).toMatch(/chair story/)
    expect(result.content).not.toMatch(/search page/)
  })
})
