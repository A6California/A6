import { describe, expect, it } from 'vitest'
import {
  applyContentRichness,
  DEFAULT_NOTE_VARIANT,
  defaultNoteVariant,
  isStickyVariant,
  EM_CREATE_NOTE_VARIANT,
  resolveNoteVariantForRichness,
  richnessForShape,
  stripToStickyHtml,
} from './stickyRichness.js'

describe('note variant defaults (dual contract)', () => {
  it('defaults missing variant to card for existing notes', () => {
    expect(DEFAULT_NOTE_VARIANT).toBe('card')
    expect(defaultNoteVariant(undefined)).toBe('card')
    expect(defaultNoteVariant({})).toBe('card')
    expect(defaultNoteVariant({ variant: null })).toBe('card')
    expect(defaultNoteVariant({ variant: 'sticky' })).toBe('sticky')
    expect(defaultNoteVariant({ variant: 'card' })).toBe('card')
  })

  it('keeps Em create default sticky separately from UI default', () => {
    expect(EM_CREATE_NOTE_VARIANT).toBe('sticky')
    expect(EM_CREATE_NOTE_VARIANT).not.toBe(DEFAULT_NOTE_VARIANT)
  })

  it('resolveNoteVariantForRichness prefers explicit then existing UI default', () => {
    expect(resolveNoteVariantForRichness({ existingProps: {} })).toBe('card')
    expect(resolveNoteVariantForRichness({
      explicitVariant: 'sticky',
      existingProps: {},
    })).toBe('sticky')
    expect(resolveNoteVariantForRichness({
      explicitVariant: undefined,
      existingProps: { variant: 'sticky' },
    })).toBe('sticky')
  })
})

describe('richnessForShape', () => {
  it('treats sticky notes as sticky richness', () => {
    expect(richnessForShape({ type: 'note', props: { variant: 'sticky' } })).toBe('sticky')
  })

  it('treats card notes and text as rich', () => {
    expect(richnessForShape({ type: 'note', props: { variant: 'card' } })).toBe('rich')
    expect(richnessForShape({ type: 'note', props: {} })).toBe('rich')
    expect(richnessForShape({ type: 'text', props: {} })).toBe('rich')
  })

  it('isStickyVariant only matches sticky', () => {
    expect(isStickyVariant('sticky')).toBe(true)
    expect(isStickyVariant('card')).toBe(false)
    expect(isStickyVariant(undefined)).toBe(false)
  })
})

describe('stripToStickyHtml', () => {
  it('unwraps h2 into a bold paragraph', () => {
    const html = stripToStickyHtml(
      '<h2><strong>What "relationship configuration" means:</strong></h2><p>Body copy.</p>'
    )
    expect(html).not.toMatch(/<h[1-6]\b/i)
    expect(html).toContain('<p><strong>What "relationship configuration" means:</strong></p>')
    expect(html).toContain('<p>Body copy.</p>')
  })

  it('flattens bullet lists to paragraphs', () => {
    const html = stripToStickyHtml(
      '<p>Lead</p><ul><li><p>First</p></li><li><p>Second</p></li></ul>'
    )
    expect(html).not.toMatch(/<(ul|ol|li)\b/i)
    expect(html).toContain('<p>Lead</p>')
    expect(html).toContain('<p>First</p>')
    expect(html).toContain('<p>Second</p>')
  })

  it('keeps the numbers of a numbered list as text', () => {
    const html = stripToStickyHtml('<p>Plan</p><ol><li><p>Fly Friday</p></li><li><p>Funicular</p></li><li><p>Lunch</p></li></ol>')
    expect(html).not.toMatch(/<(ul|ol|li)\b/i)
    expect(html).toContain('<p>1. Fly Friday</p>')
    expect(html).toContain('<p>3. Lunch</p>')
  })

  it('keeps bold/highlight marks', () => {
    const html = stripToStickyHtml('<p><strong>Bold</strong> and <mark>hi</mark></p>')
    expect(html).toContain('<strong>Bold</strong>')
    expect(html).toContain('<mark>hi</mark>')
  })

  it('returns empty for empty input', () => {
    expect(stripToStickyHtml('')).toBe('')
    expect(stripToStickyHtml('   ')).toBe('')
  })

  it('preserves leading, consecutive interior, and trailing blank lines when authored: true', () => {
    const html = '<p></p><p>Top</p><p></p><p></p><p>Bottom</p><p></p>'
    expect(stripToStickyHtml(html, { authored: true })).toBe(html)
    expect(stripToStickyHtml('<h2>Title</h2><p></p><p></p><p>End</p><p></p>', { authored: true })).toBe(
      '<p><strong>Title</strong></p><p></p><p></p><p>End</p><p></p>',
    )
  })
})

describe('applyContentRichness', () => {
  it('strips headings on sticky and leaves rich untouched', () => {
    const props = {
      content: 'Title\nBody',
      htmlContent: '<h2>Title</h2><p>Body</p>',
    }
    const sticky = applyContentRichness(props, 'sticky')
    expect(sticky.htmlContent).not.toMatch(/<h2\b/i)
    expect(sticky.htmlContent).toContain('<strong>Title</strong>')

    const rich = applyContentRichness(props, 'rich')
    expect(rich.htmlContent).toContain('<h2>Title</h2>')
  })

  it('preserves multi-blank sticky HTML when authored: true and drops single empty <p>', () => {
    const multiBlank = applyContentRichness(
      { content: '\n', htmlContent: '<p></p><p></p>' },
      'sticky',
      { authored: true },
    )
    expect(multiBlank.htmlContent).toBe('<p></p><p></p>')

    const singleEmpty = applyContentRichness(
      { content: '', htmlContent: '<p></p>' },
      'sticky',
      { authored: true },
    )
    expect(singleEmpty.htmlContent).toBeUndefined()
  })
})
