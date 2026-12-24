import { describe, it, expect } from 'vitest'
import {
  normalizeRichHtml,
  normalizePlainFromEditor,
  normalizeAuthoredRichHtml,
  normalizeAuthoredPlainFromEditor,
  splitTopLevelBlocks,
} from './normalizeRichHtml'

describe('splitTopLevelBlocks', () => {
  it('splits paragraphs, headings, and lists', () => {
    const html =
      '<h2><strong>Title</strong></h2><p></p><p>Lead:</p><ol><li><p>One</p></li></ol><p></p>'
    expect(splitTopLevelBlocks(html)).toEqual([
      '<h2><strong>Title</strong></h2>',
      '<p></p>',
      '<p>Lead:</p>',
      '<ol><li><p>One</p></li></ol>',
      '<p></p>',
    ])
  })
})

describe('normalizeRichHtml', () => {
  it('strips trailing empty paragraphs TipTap appends', () => {
    expect(normalizeRichHtml('<p>Lead</p><ol><li><p>One</p></li></ol><p></p>')).toBe(
      '<p>Lead</p><ol><li><p>One</p></li></ol>',
    )
  })

  it('removes empty paragraph immediately before a list (A6-332)', () => {
    const html =
      '<p>The configuration contains:</p><p></p><ol><li><p>A client profile</p></li></ol>'
    expect(normalizeRichHtml(html)).toBe(
      '<p>The configuration contains:</p><ol><li><p>A client profile</p></li></ol>',
    )
  })

  it('removes empty paragraph before bullet lists too', () => {
    expect(normalizeRichHtml('<p>Lead</p><p></p><ul><li><p>A</p></li></ul>')).toBe(
      '<p>Lead</p><ul><li><p>A</p></li></ul>',
    )
  })

  it('keeps a single intentional blank between non-list blocks', () => {
    expect(normalizeRichHtml('<p>A</p><p></p><p>B</p>')).toBe('<p>A</p><p></p><p>B</p>')
  })

  it('collapses runs of empty paragraphs', () => {
    expect(normalizeRichHtml('<p>A</p><p></p><p></p><p>B</p>')).toBe('<p>A</p><p></p><p>B</p>')
  })

  it('preserves heading + bold markup', () => {
    const html = '<h2><strong>What the configuration contains:</strong></h2><p>Body</p>'
    expect(normalizeRichHtml(html)).toBe(html)
  })
})

describe('normalizePlainFromEditor', () => {
  it('collapses 3+ newlines from TipTap list getText', () => {
    expect(normalizePlainFromEditor('Lead\n\n\nOne\n\nTwo')).toBe('Lead\n\nOne\n\nTwo')
  })
})

describe('normalizeAuthoredRichHtml', () => {
  it('preserves leading blank paragraphs', () => {
    expect(normalizeAuthoredRichHtml('<p></p><p></p><p>Hello</p>')).toBe(
      '<p></p><p></p><p>Hello</p>',
    )
  })

  it('preserves an interior run of 3 blank paragraphs', () => {
    expect(normalizeAuthoredRichHtml('<p>A</p><p></p><p></p><p></p><p>B</p>')).toBe(
      '<p>A</p><p></p><p></p><p></p><p>B</p>',
    )
  })

  it('preserves trailing blank paragraphs', () => {
    expect(normalizeAuthoredRichHtml('<p>Lead</p><p></p><p></p>')).toBe(
      '<p>Lead</p><p></p><p></p>',
    )
  })

  it('preserves empty paragraph before a list', () => {
    expect(
      normalizeAuthoredRichHtml('<p>Lead</p><p></p><ol><li><p>One</p></li></ol>'),
    ).toBe('<p>Lead</p><p></p><ol><li><p>One</p></li></ol>')
  })

  it('caps consecutive empty paragraphs at 20', () => {
    const twentyOne = Array.from({ length: 21 }, () => '<p></p>').join('')
    const out = normalizeAuthoredRichHtml(`${twentyOne}<p>End</p>`)
    const empties = (out.match(/<p><\/p>/g) || []).length
    expect(empties).toBe(20)
    expect(out.endsWith('<p>End</p>')).toBe(true)
  })

  it('returns empty string for empty input and <p></p> for all-empty doc', () => {
    expect(normalizeAuthoredRichHtml('')).toBe('')
    expect(normalizeAuthoredRichHtml('   ')).toBe('')
    expect(normalizeAuthoredRichHtml('<p></p>')).toBe('<p></p>')
  })
})

describe('normalizeAuthoredPlainFromEditor', () => {
  it('preserves blank lines and trailing newlines', () => {
    expect(normalizeAuthoredPlainFromEditor('A\n\n\nB\n\n')).toBe('A\n\n\nB\n\n')
  })

  it('normalizes CRLF and strips trailing spaces before newlines', () => {
    expect(normalizeAuthoredPlainFromEditor('A  \r\n\r\nB')).toBe('A\n\nB')
  })

  it('caps runaway newline runs at 20', () => {
    const many = `A${'\n'.repeat(30)}B`
    expect(normalizeAuthoredPlainFromEditor(many)).toBe(`A${'\n'.repeat(20)}B`)
  })
})
