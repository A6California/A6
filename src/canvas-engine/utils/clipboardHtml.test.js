import { describe, expect, it } from 'vitest'
import { clipboardHtmlLooksRich, unwrapClipboardHtml } from './clipboardHtml.js'

describe('unwrapClipboardHtml', () => {
  it('returns a clean fragment unchanged', () => {
    expect(unwrapClipboardHtml('<h1>OpenAI</h1><p><strong>Hi</strong></p>'))
      .toBe('<h1>OpenAI</h1><p><strong>Hi</strong></p>')
  })

  it('extracts a Chromium StartFragment wrapper', () => {
    const wrapped = [
      '<html><body>',
      '<!--StartFragment-->',
      '<h1>OpenAI</h1><p><strong>Hi</strong></p>',
      '<!--EndFragment-->',
      '</body></html>',
    ].join('')
    expect(unwrapClipboardHtml(wrapped)).toBe('<h1>OpenAI</h1><p><strong>Hi</strong></p>')
  })

  it('falls back to body contents', () => {
    expect(unwrapClipboardHtml('<html><body><p><em>Only</em></p></body></html>'))
      .toBe('<p><em>Only</em></p>')
  })

  it('returns empty for blank input', () => {
    expect(unwrapClipboardHtml('   ')).toBe('')
    expect(unwrapClipboardHtml(null)).toBe('')
  })
})

describe('clipboardHtmlLooksRich', () => {
  it('is true for headings, bold, and links', () => {
    expect(clipboardHtmlLooksRich('<h1>OpenAI</h1>')).toBe(true)
    expect(clipboardHtmlLooksRich('<p><strong>Hi</strong></p>')).toBe(true)
    expect(clipboardHtmlLooksRich('<p><a href="https://example.com">x</a></p>')).toBe(true)
  })

  it('is true for tables, highlights, strikethrough, code, pre, and colored spans', () => {
    expect(clipboardHtmlLooksRich('<table><tbody><tr><th>Item</th><td>One</td></tr></tbody></table>')).toBe(true)
    expect(clipboardHtmlLooksRich('<tr><td>Cell</td></tr>')).toBe(true)
    expect(clipboardHtmlLooksRich('<th>Header</th>')).toBe(true)
    expect(clipboardHtmlLooksRich('<td>Cell</td>')).toBe(true)
    expect(clipboardHtmlLooksRich('<p><mark data-color="#cfe8ff">Tint</mark></p>')).toBe(true)
    expect(clipboardHtmlLooksRich('<p><s>Old</s></p>')).toBe(true)
    expect(clipboardHtmlLooksRich('<p><del>Old</del></p>')).toBe(true)
    expect(clipboardHtmlLooksRich('<p><strike>Old</strike></p>')).toBe(true)
    expect(clipboardHtmlLooksRich('<p><code>const x = 1</code></p>')).toBe(true)
    expect(clipboardHtmlLooksRich('<pre>line 1\nline 2</pre>')).toBe(true)
    expect(clipboardHtmlLooksRich('<span style="color: #c2410c">Warm</span>')).toBe(true)
    expect(clipboardHtmlLooksRich('<span style="font-size: 14px; color: rgb(220, 38, 38);">Red</span>')).toBe(true)
    expect(clipboardHtmlLooksRich("<span style='color:blue'>Blue</span>")).toBe(true)
    expect(clipboardHtmlLooksRich('<span>Plain</span><span style="color: #2563eb">Blue</span>')).toBe(true)
  })

  it('is false for escaped plain paragraphs and non-color spans', () => {
    expect(clipboardHtmlLooksRich('<p>OpenAI<br>From assistance</p>')).toBe(false)
    expect(clipboardHtmlLooksRich('<span>Plain</span>')).toBe(false)
    expect(clipboardHtmlLooksRich('<span style="font-weight: 400">Regular</span>')).toBe(false)
    expect(clipboardHtmlLooksRich('<span style="border-color: red">Box</span>')).toBe(false)
    expect(clipboardHtmlLooksRich('<span style="background-color: transparent">Clear</span>')).toBe(false)
    expect(clipboardHtmlLooksRich('')).toBe(false)
  })
})
