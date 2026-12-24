import { describe, expect, it } from 'vitest'
import {
  handler as editShapeContent,
  stripTrailingChatInstructions,
  buildContentUpdateProps,
  assessDocumentFullReplace,
} from './editShapeContent.js'
import { propsWriteBridge } from '../../../test/support/oneStepBridge.js'

const noteState = (props) => ({
  shapes: {
    'note-1': {
      id: 'note-1',
      type: 'note',
      x: 10,
      y: 20,
      w: 150,
      h: 150,
      props: { variant: 'sticky', ...props },
    },
  },
  selectedIds: [],
})

const researchHtml = `<h1>Defending Cost-Avoidance for Analytics Tooling</h1>
<p class="a6-doc-meta">Jul 31, 2026 · Research by A6</p>
<h2>Key findings</h2>
<ul>
<li>Finding one about pilot timing</li>
<li>Finding two about trust and risk</li>
<li>Finding three about next ask</li>
<li>Finding four about CFO framing</li>
<li>Finding five about proof points</li>
<li>Finding six about timeline</li>
</ul>
<p>Closing paragraph with enough body text to exceed the document guard threshold for A6-290 destructive replace detection on research briefs.</p>`

const documentState = (props = {}) => ({
  shapes: {
    'doc-1': {
      id: 'doc-1',
      type: 'document',
      x: 40,
      y: 60,
      w: 520,
      h: 700,
      props: {
        title: 'Defending Cost-Avoidance for Analytics Tooling',
        content: researchHtml,
        ...props,
      },
    },
  },
  selectedIds: [],
})

// The edit goes to the board as a one-step list. `wrote` sees each write as (id, { props }).
const ctxFor = (state) => {
  const bridge = propsWriteBridge()
  return { ctx: { getStoreState: () => state, clientBridge: bridge }, wrote: bridge.wrote, state }
}

describe('stripTrailingChatInstructions', () => {
  it('removes trailing Em process instructions (A6-287)', () => {
    const input = [
      '- Cost avoidance: pilot shows 3-week window',
      '- Trust/risk via proof',
      '- Next ask on timeline',
      'Put all three on that sticky. When done, quote exactly what is now on the sticky.',
    ].join('\n')
    expect(stripTrailingChatInstructions(input)).toBe(
      [
        '- Cost avoidance: pilot shows 3-week window',
        '- Trust/risk via proof',
        '- Next ask on timeline',
      ].join('\n'),
    )
  })

  it('leaves ordinary note bodies alone', () => {
    expect(stripTrailingChatInstructions('Client objections\nNext ask')).toBe(
      'Client objections\nNext ask',
    )
  })
})

describe('buildContentUpdateProps', () => {
  it('clears stale htmlContent when replacing a rich note with plain text', () => {
    expect(buildContentUpdateProps('note', 'Fresh body', { hadHtmlContent: true })).toEqual({
      content: 'Fresh body',
      htmlContent: '',
    })
  })

  it('keeps document HTML in props.content (does not flatten to note htmlContent)', () => {
    const html = '<h1>Title</h1><ul><li>One</li><li>Two</li></ul>'
    expect(buildContentUpdateProps('document', html)).toEqual({ content: html })
  })
})

describe('assessDocumentFullReplace (A6-290)', () => {
  it('refuses a wipe that shrinks a research document to nearly empty', () => {
    const result = assessDocumentFullReplace(researchHtml, '')
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('shrink')
  })

  it('refuses a flatten that keeps words but drops list structure', () => {
    const flattened =
      '<p class="a6-doc-meta">Jul 31, 2026 · Research by A6</p><p>Finding one about pilot timing Finding two about trust and risk Finding three about next ask Finding four about CFO framing Finding five about proof points Finding six about timeline Closing paragraph with enough body text to exceed the document guard threshold for A6-290 destructive replace detection on research briefs.</p>'
    const result = assessDocumentFullReplace(researchHtml, flattened)
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('structure')
  })

  it('allows an opt-in intentional rewrite', () => {
    const result = assessDocumentFullReplace(researchHtml, '<h1>New brief</h1><p>Only this</p>', {
      allowDestructiveReplace: true,
    })
    expect(result.ok).toBe(true)
  })

  it('allows a structure-preserving rewrite of similar size', () => {
    const next = researchHtml.replace('Jul 31, 2026 · Research by A6', 'Aug 1, 2026 · CFO prep brief')
    const result = assessDocumentFullReplace(researchHtml, next)
    expect(result.ok).toBe(true)
  })
})

describe('edit_shape_content full replace (A6-287)', () => {
  it('overwrites prior sticky body instead of appending', async () => {
    const prior = [
      'Cost-avoidance: CFO cares about time-to-value',
      'Trust/risk: proof points feel generic',
      'Next ask: 3-week window',
    ].join('\n')
    const { ctx, wrote, state } = ctxFor(noteState({ content: prior }))

    const next = [
      '- Cost avoidance: pilot shows 3-week window',
      '- Trust/risk via proof',
      '- Next ask on timeline',
    ].join('\n')

    const result = await editShapeContent(
      {
        shapeId: 'note-1',
        content:
          `${next}\nPut all three on that sticky. When done, quote exactly what is now on the sticky.`,
      },
      ctx,
    )

    expect(result.error).toBeUndefined()
    expect(result.mode).toBe('replace')
    expect(result.preview).toBe(next)
    expect(wrote).toHaveBeenCalledWith('note-1', {
      props: { content: next },
    })
    // Mirror must match so a follow-up read cannot invent the old body.
    expect(state.shapes['note-1'].props.content).toBe(next)
    expect(state.shapes['note-1'].props.content).not.toContain('CFO cares')
    expect(state.shapes['note-1'].props.content).not.toContain('Put all three')
  })

  it('clears stale htmlContent so the note face cannot keep the old rich body', async () => {
    const { ctx, wrote } = ctxFor(
      noteState({
        content: 'Old plain',
        htmlContent: '<p>Old rich talking points</p>',
      }),
    )

    await editShapeContent(
      { shapeId: 'note-1', content: '- One\n- Two\n- Three' },
      ctx,
    )

    expect(wrote).toHaveBeenCalledWith('note-1', {
      props: { content: '- One\n- Two\n- Three', htmlContent: '' },
    })
  })

  it('rejects calls with neither content nor edits', async () => {
    const { ctx } = ctxFor(noteState({ content: 'x' }))
    const result = await editShapeContent({ shapeId: 'note-1' }, ctx)
    expect(result.error).toMatch(/content.*edits/i)
  })
})

describe('edit_shape_content document guard (A6-290)', () => {
  it('refuses a wiping full replace on a research document', async () => {
    const { ctx, wrote } = ctxFor(documentState())
    const result = await editShapeContent(
      { shapeId: 'doc-1', content: '<p class="a6-doc-meta">Aug 1, 2026 · CFO prep brief</p>' },
      ctx,
    )
    expect(result.code).toBe('destructive_document_replace_refused')
    expect(result.reason).toBe('shrink')
    expect(wrote).not.toHaveBeenCalled()
  })

  it('refuses a flattening full replace that drops Key findings lists', async () => {
    const { ctx, wrote } = ctxFor(documentState())
    const flattened =
      '<h1>Defending Cost-Avoidance for Analytics Tooling</h1><p class="a6-doc-meta">Jul 31, 2026 · Research by A6</p><p>Finding one about pilot timing Finding two about trust and risk Finding three about next ask Finding four about CFO framing Finding five about proof points Finding six about timeline Closing paragraph with enough body text to exceed the document guard threshold for A6-290 destructive replace detection on research briefs.</p>'
    const result = await editShapeContent({ shapeId: 'doc-1', content: flattened }, ctx)
    expect(result.code).toBe('destructive_document_replace_refused')
    expect(result.reason).toBe('structure')
    expect(wrote).not.toHaveBeenCalled()
  })

  it('allows a dateline edit via search/replace without touching findings', async () => {
    const { ctx, wrote, state } = ctxFor(documentState())
    const result = await editShapeContent(
      {
        shapeId: 'doc-1',
        edits: [
          {
            search: '<p class="a6-doc-meta">Jul 31, 2026 · Research by A6</p>',
            replace: '<p class="a6-doc-meta">Aug 1, 2026 · CFO prep brief</p>',
          },
        ],
      },
      ctx,
    )
    expect(result.error).toBeUndefined()
    expect(result.mode).toBe('edits')
    expect(wrote).toHaveBeenCalledTimes(1)
    const next = state.shapes['doc-1'].props.content
    expect(next).toContain('Aug 1, 2026 · CFO prep brief')
    expect(next).toContain('<h2>Key findings</h2>')
    expect((next.match(/<li\b/gi) || []).length).toBe(6)
  })

  it('allows intentional document rewrite with allowDestructiveReplace', async () => {
    const { ctx, wrote } = ctxFor(documentState())
    const next = '<h1>New brief</h1><p>Completely rewritten on purpose.</p>'
    const result = await editShapeContent(
      { shapeId: 'doc-1', content: next, allowDestructiveReplace: true },
      ctx,
    )
    expect(result.error).toBeUndefined()
    expect(result.mode).toBe('replace')
    expect(wrote).toHaveBeenCalledWith('doc-1', {
      props: { content: next },
    })
  })
})

describe('edit_shape_content targeted edits', () => {
  it('still supports search/replace and reports mode=edits', async () => {
    const { ctx, wrote } = ctxFor(noteState({ content: 'teh sticky' }))
    const result = await editShapeContent(
      { shapeId: 'note-1', edits: [{ search: 'teh', replace: 'the' }] },
      ctx,
    )
    expect(result.mode).toBe('edits')
    expect(result.editsApplied).toBe(1)
    expect(wrote).toHaveBeenCalledWith('note-1', {
      props: { content: 'the sticky' },
    })
  })
})

describe('edit_shape_content empty overwrite (A6-448)', () => {
  const mixedHtml = '<h2>## Residual header</h2><p>Keep this paragraph.</p><ul><li>Item</li></ul>'

  it('removes leftover markdown header markers without clearing the block', async () => {
    const { ctx, wrote, state } = ctxFor(
      noteState({ content: 'Residual header', htmlContent: mixedHtml, variant: 'card' }),
    )
    const result = await editShapeContent(
      { shapeId: 'note-1', edits: [{ search: '## ', replace: '', occurrence: 0 }] },
      ctx,
    )
    expect(result.error).toBeUndefined()
    expect(result.mode).toBe('edits')
    expect(wrote).toHaveBeenCalledTimes(1)
    const next = state.shapes['note-1'].props.htmlContent
    expect(next).toBe('<h2>Residual header</h2><p>Keep this paragraph.</p><ul><li>Item</li></ul>')
    expect(next).toContain('Keep this paragraph.')
    expect(next).not.toContain('## ')
  })

  it('refuses a full replace that would wipe a non-empty note', async () => {
    const { ctx, wrote } = ctxFor(noteState({ content: mixedHtml, htmlContent: mixedHtml }))
    const result = await editShapeContent({ shapeId: 'note-1', content: '' }, ctx)
    expect(result.code).toBe('empty_overwrite_refused')
    expect(wrote).not.toHaveBeenCalled()
  })

  it('refuses a search/replace that would leave the block empty', async () => {
    const { ctx, wrote } = ctxFor(noteState({ content: '## Only header' }))
    const result = await editShapeContent(
      { shapeId: 'note-1', edits: [{ search: '## Only header', replace: '' }] },
      ctx,
    )
    expect(result.code).toBe('empty_overwrite_refused')
    expect(wrote).not.toHaveBeenCalled()
  })

  it('allows an intentional clear with allowDestructiveReplace', async () => {
    const { ctx, wrote } = ctxFor(noteState({ content: mixedHtml }))
    const result = await editShapeContent(
      { shapeId: 'note-1', content: '', allowDestructiveReplace: true },
      ctx,
    )
    expect(result.error).toBeUndefined()
    expect(wrote).toHaveBeenCalled()
  })
})
