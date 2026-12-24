import { describe, expect, it } from 'vitest'
import { PAGE_FORMATS, composeSeries } from './composePage.js'
import { checkStyledPages, styleCheckSummary } from './styleCheck.js'
import quietEditorial from '../style/fixtures/quiet-editorial.json' with { type: 'json' }

const STUDY = [
  { type: 'title', text: 'Study the Firing' },
  { type: 'lede', text: 'Every firing leaves clues.' },
  { type: 'list', label: 'How to use it', items: ['Log every firing.', 'Change one variable at a time.', 'Compare cones.'] },
  { type: 'emphasis', text: 'The kiln is a notebook.' },
]
const DENSE = [{ type: 'title', text: 'Dense' }, ...Array.from({ length: 6 }, (_, i) => ({ type: 'list', label: `Part ${i}`, items: Array(5).fill('A long line of copy that keeps going across the page width.') }))]
const check = (pages, opts = {}) => {
  const result = composeSeries({ card: quietEditorial, pages, format: 'postcard', footer: 'Kiln Notes', ...opts })
  return checkStyledPages({ card: quietEditorial, result, size: PAGE_FORMATS.postcard, footerGiven: opts.footer !== '' })
}

describe('checkStyledPages', () => {
  it('passes a composed page with full marks', () => {
    const result = check([{ blocks: STUDY }])
    expect(result.ok).toBe(true)
    expect(result.total).toBe(result.max)
    expect(styleCheckSummary(result)).toMatch(/clean/)
  })

  it('names the dense page in a series, with a fix in content terms', () => {
    const result = check([{ blocks: STUDY }, { blocks: DENSE }, { blocks: STUDY }])
    expect(result.ok).toBe(false)
    const page2 = result.findings.filter(f => f.page === 2)
    expect(page2.map(f => f.dimension)).toEqual(expect.arrayContaining(['fitAndDensity', 'typeAndHierarchy']))
    expect(page2.every(f => f.fix)).toBe(true)
    expect(result.findings.some(f => f.page === 1 || f.page === 3)).toBe(false)
  })

  it('flags an empty page and a missing footer the style always shows', () => {
    const result = check([{ blocks: [{ type: 'title', text: 'Hi' }] }], { footer: '' })
    expect(result.findings.map(f => f.issue).join(' ')).toMatch(/mostly empty/)
    expect(result.findings.map(f => f.issue).join(' ')).toMatch(/footer wordmark/)
  })

  it('catches colours drawn outside the card palette', () => {
    const result = composeSeries({ card: quietEditorial, pages: [{ blocks: STUDY }], format: 'postcard', footer: 'K' })
    result.ops.find(op => op.params.config.meta?.role === 'title').params.config.color = '#FF0000'
    const out = checkStyledPages({ card: quietEditorial, result, size: PAGE_FORMATS.postcard, footerGiven: true })
    expect(out.scores.palette).toBeLessThan(4)
    expect(out.findings[0].issue).toMatch(/#ff0000/)
  })
})
