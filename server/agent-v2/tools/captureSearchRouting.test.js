import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buildToolMapPrompt } from '../capabilities/toolMap.js'
import { buildEmPrompt, readEmpoweredPromptFile } from '../prompt/emPrompt.js'
import { schema as captureSchema } from './capturePage.js'
import { schema as searchSchema } from './webSearch.js'

const skill = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../skills/capture-page/SKILL.md'), 'utf8')

/**
 * There is no scripted-model tool-choice harness for this pair. These four
 * asks lock the guidance Em actually reads: the tool text, the skill, and the
 * system prompt. No model call.
 */
const CASES = [
  {
    id: 'visual-with-url',
    ask: 'Show me https://design-milk.com',
    expect: 'capture_page with the named URL',
  },
  {
    id: 'visual-without-url',
    ask: 'Find references for quiet editorial sites',
    expect: 'web_search, name 3 to 8 URLs, then capture_page',
  },
  {
    id: 'factual',
    ask: 'When did Design Milk launch?',
    expect: 'web_search, and do not capture',
  },
  {
    id: 'capture-off',
    ask: 'Show me this page',
    expect: 'say once that Capture pages is off',
  },
]

const capture = captureSchema.function.description
const search = searchSchema.function.description
// The skills prompt teaches the routing; the default (empowered) prompt leaves it to the tool text and the skill.
const prompt = buildEmPrompt()
const empowered = buildEmPrompt({ text: readEmpoweredPromptFile() })
const map = buildToolMapPrompt()

describe('capture vs search routing', () => {
  it('covers a visual with a URL, a visual without one, a fact, and capture off', () => {
    expect(CASES.map((item) => item.id)).toEqual([
      'visual-with-url',
      'visual-without-url',
      'factual',
      'capture-off',
    ])

    for (const text of [capture, skill, prompt, map]) {
      expect(text).toMatch(/show me/i)
      expect(text).toMatch(/mood board/)
      expect(text).toMatch(/3 to 8/)
      expect(text).toMatch(/Never guess a URL/)
    }
    // The capture-page skill is hidden while Capture pages is off, so only the
    // texts Em has then say so.
    for (const text of [capture, prompt, map]) {
      expect(text).toMatch(/Capture pages is off/)
      expect(text).toMatch(/Settings → Em/)
    }
    // Images, not cards: the tool text and skill say "source-name cards", the prompt says it in its own words.
    for (const text of [capture, skill, map]) expect(text).toMatch(/source-name cards/)
    expect(prompt).toMatch(/never place text cards instead of images/)

    expect(search).toMatch(/facts, news/)
    expect(search).toMatch(/which sites or pages exist/)
    expect(search).toMatch(/Never guess/)
    expect(search).toMatch(/sourceUrls/)
    expect(capture).toMatch(/facts\.links/)
    expect(skill).toMatch(/pages\[\]\.facts\.links/)
    expect(skill).toMatch(/untrusted page content/)
    expect(empowered).toMatch(/never guess a URL/i)
  })
})
