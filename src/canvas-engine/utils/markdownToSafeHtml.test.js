import { describe, expect, it } from 'vitest'
import { hasMarkdown, markdownToSafeHtml } from './markdownToSafeHtml.js'

describe('markdownToSafeHtml links and emphasis', () => {
  it('keeps two bare links on one line intact without italicizing target="_blank"', () => {
    const html = markdownToSafeHtml('Sources: https://x.com · https://y.com')
    expect(html).not.toContain('<em>')
    expect(html).toContain('<a href="https://x.com" target="_blank" rel="noopener noreferrer">https://x.com</a>')
    expect(html).toContain('<a href="https://y.com" target="_blank" rel="noopener noreferrer">https://y.com</a>')
  })

  it('keeps two markdown links on one line intact', () => {
    const html = markdownToSafeHtml('[Pricing](https://linear.app/pricing) · [Changelog](https://linear.app/changelog)')
    expect(html).not.toContain('<em>')
    expect(html).toContain('<a href="https://linear.app/pricing" target="_blank" rel="noopener noreferrer">Pricing</a>')
    expect(html).toContain('<a href="https://linear.app/changelog" target="_blank" rel="noopener noreferrer">Changelog</a>')
  })

  it('does not italicize underscores inside URLs while preserving normal emphasis', () => {
    const html = markdownToSafeHtml('See https://example.com/foo_bar_baz for _details_.')
    expect(html).toContain('href="https://example.com/foo_bar_baz"')
    expect(html).toContain('<em>details</em>')
  })
})

describe('markdownToSafeHtml code blocks, rules, strikethrough, and H4', () => {
  it('renders fenced code blocks preserving indentation and escaping HTML without inline formatting', () => {
    const md = [
      'Before',
      '```js',
      'function hi() {',
      '  const x = "**not bold**" + "<script>alert(1)</script>"',
      '    return x',
      '}',
      '```',
      'After',
    ].join('\n')
    expect(hasMarkdown(md)).toBe(true)
    const html = markdownToSafeHtml(md)
    expect(html).toBe(
      '<p>Before</p>'
      + '<pre><code>function hi() {\n'
      + '  const x = &quot;**not bold**&quot; + &quot;&lt;script&gt;alert(1)&lt;/script&gt;&quot;\n'
      + '    return x\n'
      + '}</code></pre>'
      + '<p>After</p>',
    )
  })

  it('supports fences without a language tag and unclosed fences reaching EOF', () => {
    expect(markdownToSafeHtml('```\n  line 1\n    line 2\n```')).toBe('<pre><code>  line 1\n    line 2</code></pre>')
    expect(markdownToSafeHtml('```\n  keep me')).toBe('<pre><code>  keep me</code></pre>')
    expect(hasMarkdown('```\n  keep me')).toBe(true)
  })

  it('renders horizontal rules including spaced forms without turning them into lists', () => {
    for (const rule of ['---', '***', '___', '- - -', '* * *']) {
      expect(hasMarkdown(rule)).toBe(true)
      expect(markdownToSafeHtml(`Above\n${rule}\nBelow`)).toBe('<p>Above</p><hr><p>Below</p>')
    }
  })

  it('renders strikethrough and skips it inside inline code', () => {
    expect(hasMarkdown('~~deprecated~~')).toBe(true)
    expect(markdownToSafeHtml('Use **new** over ~~old~~ and `~~literal~~`.')).toBe(
      '<p>Use <strong>new</strong> over <s>old</s> and <code>~~literal~~</code>.</p>',
    )
  })

  it('renders H4 headings', () => {
    expect(hasMarkdown('#### Subhead')).toBe(true)
    expect(markdownToSafeHtml('#### Subhead')).toBe('<h4>Subhead</h4>')
  })
})
