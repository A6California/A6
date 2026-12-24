import { describe, expect, it } from 'vitest'
import { importedDocumentContent, importedDocumentTitle } from './markdownFileImport.js'

const md = (text, fileName = 'EM_SOUL.md') => ({ text, fileName, format: 'md' })

describe('dropped .md file becomes a readable document', () => {
  it('turns headings, paragraphs and lists into HTML', () => {
    const html = importedDocumentContent(md('# Who you are\n\nYou are a partner.\nSecond line.\n\n- one\n- two'))
    expect(html).toContain('<h1>Who you are</h1>')
    expect(html).toContain('<p>You are a partner.<br/>Second line.</p>')
    expect(html).toContain('<ul><li>one</li><li>two</li></ul>')
    expect(html).not.toContain('# ')
  })

  it('keeps apostrophes as written, the way the document editor stores them', () => {
    const html = importedDocumentContent(md("You are {{name}}, A6's thinking partner.\n\n- isn't [today's](https://example.com/it's) list"))
    expect(html).toContain("A6's thinking partner")
    expect(html).toContain("isn't")
    expect(html).toContain('href="https://example.com/it\'s"')
    expect(html).not.toContain('#39;')
  })

  it('drops HTML comments, as any Markdown viewer hides them', () => {
    const html = importedDocumentContent(md('Intro.\n\n<!-- 2 · NOTE for editors\nspans lines -->\n\n## Next'))
    expect(html).not.toContain('NOTE for editors')
    expect(html).not.toContain('&lt;!--')
    expect(html).toContain('<h2>Next</h2>')
  })

  it('also strips entity-escaped HTML comment blocks (&lt;!-- ... --&gt;)', () => {
    const raw = [
      '&lt;!--',
      'EM PROMPT · v2.1 draft',
      'Each section&#39;s note says: isn&#39;t in today&#39;s prompt.',
      '--&gt;',
      '## Who you are',
      '',
      'You are a thinking partner.',
    ].join('\n')
    const html = importedDocumentContent(md(raw))
    expect(html).not.toContain('EM PROMPT')
    expect(html).not.toContain('#39;')
    expect(html).not.toContain('&lt;!--')
    expect(html).toContain('<h2>Who you are</h2>')
    expect(html).toContain('<p>You are a thinking partner.</p>')
  })

  it('escapes HTML in the file instead of running it', () => {
    expect(importedDocumentContent(md('<script>alert(1)</script>'))).not.toContain('<script>')
  })

  it('leaves a transcript as it was', () => {
    const vtt = { text: 'WEBVTT\n\n00:00.000 --> 00:01.000\nHi', fileName: 'call.vtt', format: 'vtt' }
    expect(importedDocumentContent(vtt)).toBe(vtt.text)
    expect(importedDocumentTitle(vtt)).toBe('call.vtt')
  })

  it('names the document after the file without .md', () => {
    expect(importedDocumentTitle(md('x', 'Em soul v2.md'))).toBe('Em soul v2')
  })
})
