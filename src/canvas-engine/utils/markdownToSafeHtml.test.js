import { describe, expect, it } from 'vitest'
import { hasMarkdown, markdownToSafeHtml } from './markdownToSafeHtml.js'
import { sanitizeRichHtml } from './sanitizeRichHtml.js'
import { stripToStickyHtml } from './stickyRichness.js'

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

describe('markdownToSafeHtml task lists', () => {
  const todo = (checked, inner) =>
    `<li data-type="taskItem" data-checked="${checked}" class="task-item"><label><input type="checkbox"${checked ? ' checked="checked"' : ''}><span></span></label><div><p>${inner}</p></div></li>`
  const todos = (...items) => `<ul data-type="taskList" class="task-list">${items.join('')}</ul>`

  it('writes unchecked and checked items as the editor to-do list', () => {
    expect(markdownToSafeHtml('- [ ] call Sam')).toBe(todos(todo(false, 'call Sam')))
    expect(markdownToSafeHtml('* [ ] a\n* [X] b\n- [x] c\n+ [ ] d')).toBe(
      todos(todo(false, 'a'), todo(true, 'b'), todo(true, 'c'), todo(false, 'd')),
    )
  })

  it('keeps plain bullets as bullets, beside to-dos and alone', () => {
    expect(markdownToSafeHtml('- a\n- [ ] b\n- [x] c\n- d')).toBe(
      `<ul><li>a</li></ul>${todos(todo(false, 'b'), todo(true, 'c'))}<ul><li>d</li></ul>`,
    )
    expect(markdownToSafeHtml('- a\n* b')).toBe('<ul><li>a</li><li>b</li></ul>')
  })

  it('formats inside an item', () => {
    expect(markdownToSafeHtml('- [ ] **bold** `[ ]` [docs](https://example.com)')).toBe(todos(todo(
      false,
      '<strong>bold</strong> <code>[ ]</code> <a href="https://example.com" target="_blank" rel="noopener noreferrer">docs</a>',
    )))
  })

  it('keeps an empty item, and leaves brackets that are not a box as typed', () => {
    expect(markdownToSafeHtml('- [ ]')).toBe(todos(todo(false, '')))
    expect(markdownToSafeHtml('- [x](https://example.com)')).toContain('<ul><li><a href="https://example.com"')
    expect(markdownToSafeHtml('- [ ]a\n- [y] b\n- [] c')).toBe('<ul><li>[ ]a</li><li>[y] b</li><li>[] c</li></ul>')
    expect(markdownToSafeHtml('[ ] no bullet')).toBe('<p>[ ] no bullet</p>')
    expect(markdownToSafeHtml('```\n- [ ] code\n```')).toBe('<pre><code>- [ ] code</code></pre>')
  })

  it('leaves boxes as typed when task lists are off', () => {
    expect(markdownToSafeHtml('- [ ] a\n- [x] b\n- c', { taskLists: false })).toBe('<ul><li>[ ] a</li><li>[x] b</li><li>c</li></ul>')
  })

  it('flattens to plain lines on a sticky, with no to-do markup left', () => {
    expect(stripToStickyHtml(markdownToSafeHtml('- [x] a\n- [ ] **b**'), { authored: true }))
      .toBe('<p>a</p><p><strong>b</strong></p>')
  })

  it('escapes HTML in an item, and the sanitizer keeps the list as written', () => {
    const html = markdownToSafeHtml('- [x] <img src=x onerror="alert(1)">\n- [ ] [go](javascript:alert(1))')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('href="javascript:')
    expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;')
    expect(sanitizeRichHtml(html)).toBe(html)
  })
})
