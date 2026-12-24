import { describe, expect, it } from 'vitest'
import {
  addDocumentTrailingBreaks,
  escapeProseHtml,
  isSingleEmptyParagraphHtml,
  plainTextToParagraphHtml,
  stripInterBlockWhitespace,
} from './staticProseHtml.js'
import { documentEditorContent, normalizeDocumentStaticHtml } from '../shapes/DocumentShape.jsx'

describe('escapeProseHtml', () => {
  it('escapes HTML special characters', () => {
    expect(escapeProseHtml('A & "B" <tag>')).toBe('A &amp; &quot;B&quot; &lt;tag&gt;')
  })
})

describe('stripInterBlockWhitespace', () => {
  it('removes newlines and indentation between block tags', () => {
    const html = '<h1>Heading</h1>\n<p>First</p>\n<ul>\n  <li><p>Item 1</p></li>\n  <li><p>Item 2</p></li>\n</ul>'
    expect(stripInterBlockWhitespace(html)).toBe(
      '<h1>Heading</h1><p>First</p><ul><li><p>Item 1</p></li><li><p>Item 2</p></li></ul>',
    )
  })

  it('preserves inline spaces between inline tags', () => {
    const html = '<p><strong>Bold</strong> <em>italic</em> <a href="https://a.com">link</a></p>'
    expect(stripInterBlockWhitespace(html)).toBe(html)
  })

  it('preserves <pre> block whitespace verbatim while stripping whitespace outside it', () => {
    const html = '<p>Lead</p>\n<pre><code>line 1\n  line 2\n\nline 4</code></pre>\n<p>End</p>'
    expect(stripInterBlockWhitespace(html)).toBe(
      '<p>Lead</p><pre><code>line 1\n  line 2\n\nline 4</code></pre><p>End</p>',
    )
  })
})

describe('plainTextToParagraphHtml', () => {
  it('converts single, multiline, blank, and trailing newline text into <p> blocks', () => {
    expect(plainTextToParagraphHtml('')).toBe('<p></p>')
    expect(plainTextToParagraphHtml('', { trailingBreak: true })).toBe(
      '<p><br class="ProseMirror-trailingBreak"></p>',
    )
    expect(plainTextToParagraphHtml('One\n\nThree\n')).toBe(
      '<p>One</p><p></p><p>Three</p><p></p>',
    )
    expect(plainTextToParagraphHtml('One\n\nThree\n', { trailingBreak: true })).toBe(
      '<p>One</p><p><br class="ProseMirror-trailingBreak"></p><p>Three</p><p><br class="ProseMirror-trailingBreak"></p>',
    )
    expect(plainTextToParagraphHtml('A & <B>\r\nC')).toBe('<p>A &amp; &lt;B&gt;</p><p>C</p>')
  })
})

describe('isSingleEmptyParagraphHtml', () => {
  it('matches only a single empty paragraph', () => {
    expect(isSingleEmptyParagraphHtml('<p></p>')).toBe(true)
    expect(isSingleEmptyParagraphHtml('  <p><br></p>  ')).toBe(true)
    expect(isSingleEmptyParagraphHtml('<p>&nbsp;</p>')).toBe(true)
    expect(isSingleEmptyParagraphHtml('<p></p><p></p>')).toBe(false)
    expect(isSingleEmptyParagraphHtml('<p>Hi</p>')).toBe(false)
    expect(isSingleEmptyParagraphHtml('')).toBe(false)
  })
})

describe('addDocumentTrailingBreaks', () => {
  it('adds ProseMirror-trailingBreak to empty paragraphs/headings and trailing Shift+Enter <br>', () => {
    expect(addDocumentTrailingBreaks('<p></p><h2></h2>')).toBe(
      '<p><br class="ProseMirror-trailingBreak"></p><h2><br class="ProseMirror-trailingBreak"></h2>',
    )
    expect(addDocumentTrailingBreaks('<p>Line<br></p>')).toBe(
      '<p>Line<br><br class="ProseMirror-trailingBreak"></p>',
    )
    expect(addDocumentTrailingBreaks('<p>Line<br><br></p>')).toBe(
      '<p>Line<br><br><br class="ProseMirror-trailingBreak"></p>',
    )
    expect(addDocumentTrailingBreaks('<p>A<br>B</p>')).toBe('<p>A<br>B</p>')
    const already = '<p><br class="ProseMirror-trailingBreak"></p>'
    expect(addDocumentTrailingBreaks(already)).toBe(already)
  })
})

describe('DocumentShape static & editor parity helpers', () => {
  it('keeps plain-text documents aligned between static HTML and TipTap editor input', () => {
    const raw = 'Line A\n\nLine C'
    expect(documentEditorContent(raw)).toBe('<p>Line A</p><p></p><p>Line C</p>')
    expect(normalizeDocumentStaticHtml(raw)).toBe(
      '<p>Line A</p><p><br class="ProseMirror-trailingBreak"></p><p>Line C</p>',
    )
  })

  it('adds trailing breaks for Shift+Enter and empty headings, strips inter-block newlines, and preserves <pre>', () => {
    const raw = '<h1></h1>\n<p>After<br></p>\n<pre><code>a\n  b</code></pre>'
    const out = normalizeDocumentStaticHtml(raw)
    expect(out).toBe(
      '<h1><br class="ProseMirror-trailingBreak"></h1><p>After<br><br class="ProseMirror-trailingBreak"></p><pre><code>a\n  b</code></pre>',
    )
  })

  it('renders placeholder for a cleared single-empty-<p> doc while keeping multi-blank docs', () => {
    expect(normalizeDocumentStaticHtml('<p></p>')).toContain('data-placeholder="Start writing..."')
    const twoBlanks = normalizeDocumentStaticHtml('<p></p><p></p>')
    expect(twoBlanks).toBe(
      '<p><br class="ProseMirror-trailingBreak"></p><p><br class="ProseMirror-trailingBreak"></p>',
    )
  })
})
