import { describe, expect, it } from 'vitest'
import { hasMarkdown, hasMarkdownTable, markdownToSafeHtml } from './markdownToSafeHtml.js'
import { splitTopLevelBlocks } from './normalizeRichHtml.js'
import { htmlToPlain } from './writtenShapes.js'

const TABLE = '| Category | Subtotal | Share |\n| :--- | ---: | :---: |\n| Housing | $1,275.99 | 85.3% |\n| Food | $152.25 | 10.2% |'

describe('markdown tables', () => {
  it('turns a pipe table into a real table, with its alignment', () => {
    const html = markdownToSafeHtml(`Expense Breakdown\n\n${TABLE}`)
    expect(html).toContain('<table><thead><tr><th style="text-align:left">Category</th><th style="text-align:right">Subtotal</th><th style="text-align:center">Share</th></tr></thead>')
    expect(html).toContain('<td style="text-align:right">$1,275.99</td>')
    expect(html.match(/<tr>/g)).toHaveLength(3)
    expect(html).not.toContain('| Category')
  })

  it('keeps inline marks in cells and escapes anything else', () => {
    const html = markdownToSafeHtml('| a | b |\n|---|---|\n| **bold** | <script>x</script> |')
    expect(html).toContain('<td><strong>bold</strong></td>')
    expect(html).not.toContain('<script>')
  })

  it('pads a short row, and ends at the first line that is not a row', () => {
    const html = markdownToSafeHtml('| a | b |\n|---|---|\n| only |\n\nAfter')
    expect(html).toContain('<td>only</td><td></td>')
    expect(html).toContain('<p>After</p>')
  })

  it('leaves pipes that are not a table alone', () => {
    expect(hasMarkdownTable('a | b')).toBe(false)
    expect(markdownToSafeHtml('| just | a line |')).toBe('<p>| just | a line |</p>')
  })

  it('counts as markdown, stays one block, and reads back as rows', () => {
    expect(hasMarkdown(TABLE)).toBe(true)
    const html = markdownToSafeHtml(TABLE)
    expect(splitTopLevelBlocks(html)).toHaveLength(1)
    expect(htmlToPlain(html).split('\n')[0]).toBe('Category\tSubtotal\tShare')
  })
})
