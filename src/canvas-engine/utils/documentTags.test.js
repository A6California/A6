import { describe, expect, it } from 'vitest'
import { extractDocumentTags, isValidDocumentTag, sanitizeDocumentTags } from './documentTags.js'

describe('document inline tag extraction and sanitization', () => {
  it('extracts standard inline hashtags like #Q1 and #design-review', () => {
    const html = '<p>Assign owners for #Q1 initiatives and (#design-review) under #roadmap/2026.</p>'
    expect(extractDocumentTags(html)).toEqual(['Q1', 'design-review', 'roadmap/2026'])
  })

  it('never captures spans between two # characters (entities, issue numbers, or multiple tags)', () => {
    const html = [
      '<p>Compare #alpha and #beta on the same line.</p>',
      '<p>Each section&amp;#39;s note says: its job, and why it isn&amp;#39;t in today&amp;#39;s prompt.</p>',
      '<p>Fixed #357 and #359 yesterday.</p>',
      '<p>See https://example.com/docs#section and C# code.</p>',
    ].join('')
    expect(extractDocumentTags(html)).toEqual(['alpha', 'beta'])
  })

  it('ignores numeric-only hashes and markdown heading markers', () => {
    const html = '<p># Heading text</p><p>## Subheading</p><p>Item #1 and #2026</p>'
    expect(extractDocumentTags(html)).toEqual([])
  })

  it('sanitizes legacy persisted tags by dropping corrupted paragraph-sized entries', () => {
    const corrupted = [
      '39;s note says: its job, the policy principle it serves (docs/EM_POLICY.md), and why any non-obvious rule is there',
      '39;t in today&',
      'Q1',
      '123',
      'a'.repeat(40),
      'design-review',
      'Q1',
    ]
    expect(sanitizeDocumentTags(corrupted)).toEqual(['Q1', 'design-review'])
    expect(isValidDocumentTag('39;t in today&')).toBe(false)
    expect(isValidDocumentTag('Q1')).toBe(true)
  })
})
