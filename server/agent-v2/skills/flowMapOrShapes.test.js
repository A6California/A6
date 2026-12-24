import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const skill = (id) => readFileSync(fileURLToPath(new URL(`./${id}/SKILL.md`, import.meta.url)), 'utf8')

/** The "Flow map, shapes or Mermaid?" section, from its heading to the next heading. */
function section(text) {
  const start = text.indexOf('## Flow map, shapes or Mermaid?')
  if (start < 0) return null
  const next = text.indexOf('\n## ', start + 1)
  return text.slice(start, next < 0 ? undefined : next).trim()
}

describe('Flow map, shapes or Mermaid?', () => {
  it('is the same in mind-maps and connectors, so either skill routes the same way', () => {
    const maps = section(skill('mind-maps'))
    const connectors = section(skill('connectors'))
    expect(maps).toBeTruthy()
    expect(connectors).toBe(maps)
  })
})

describe('Flow map, shapes or Mermaid? rules that live tests depend on', () => {
  const shared = section(skill('connectors'))
  it('names the memory call that saves the chosen format', () => {
    expect(shared).toContain('`memory` `save` with type `preference`')
  })
  it('keeps a shapes diagram complete and connected when the person will arrange it', () => {
    expect(shared).toContain('every step connected')
  })
  it('does not tell either skill that a slide means shapes only', () => {
    for (const id of ['mind-maps', 'connectors']) expect(skill(id)).not.toMatch(/for example for a slide, is shapes/)
  })
})
