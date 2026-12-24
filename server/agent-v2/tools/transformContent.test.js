import { describe, expect, it } from 'vitest'
import { handler as transformContent } from './transformContent.js'
import { propsWriteBridge } from '../../../test/support/oneStepBridge.js'

const researchHtml = `<h1>Defending Cost-Avoidance for Analytics Tooling</h1>
<p class="a6-doc-meta">Jul 31, 2026 · Research by A6</p>
<h2>Key findings</h2>
<ul>
<li>Finding one about IDEO pilot timing</li>
<li>Finding two about trust and risk</li>
</ul>
<p>Closing paragraph with citations.</p>`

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

// The transform goes to the board as a one-step list. `wrote` sees each write as (id, { props }).
const ctxFor = (state) => {
  const bridge = propsWriteBridge()
  return { ctx: { getStoreState: () => state, clientBridge: bridge }, wrote: bridge.wrote, state }
}

describe('transform_content document contract (A6-339)', () => {
  it('keeps research HTML in props.content and does not flatten to note-style mirrors', async () => {
    const { ctx, wrote, state } = ctxFor(documentState())

    const result = await transformContent(
      { shapeId: 'doc-1', transform: 'bold_instances', params: { pattern: 'IDEO' } },
      ctx,
    )

    expect(result.error).toBeUndefined()
    expect(wrote).toHaveBeenCalledTimes(1)
    const props = wrote.mock.calls[0][1].props
    expect(props.content).toContain('<strong>IDEO</strong>')
    expect(props.content).toContain('<h2>Key findings</h2>')
    expect(props.content).toContain('<ul>')
    expect(props.htmlContent).toBeUndefined()
    // Mirror stays rich so a follow-up transform cannot start from stripped plain text.
    expect(state.shapes['doc-1'].props.content).toContain('<strong>IDEO</strong>')
    expect(state.shapes['doc-1'].props.content).toContain('<li>')
  })

  it('clears a stale htmlContent mirror when transforming a document', async () => {
    const { ctx, wrote } = ctxFor(
      documentState({
        content: 'Plain stripped body about IDEO',
        htmlContent: researchHtml,
      }),
    )

    await transformContent(
      { shapeId: 'doc-1', transform: 'bold_instances', params: { pattern: 'IDEO' } },
      ctx,
    )

    expect(wrote).toHaveBeenCalledWith('doc-1', {
      props: {
        content: expect.stringContaining('<strong>IDEO</strong>'),
        htmlContent: '',
      },
    })
    const next = wrote.mock.calls[0][1].props.content
    expect(next).toContain('<h2>Key findings</h2>')
    expect(next).not.toBe('Plain stripped body about IDEO')
  })

  it('still writes note-style htmlContent + plain content for sticky notes', async () => {
    const { ctx, wrote } = ctxFor(
      noteState({ content: 'Talk about IDEO timing' }),
    )

    await transformContent(
      { shapeId: 'note-1', transform: 'bold_instances', params: { pattern: 'IDEO' } },
      ctx,
    )

    expect(wrote).toHaveBeenCalledWith('note-1', {
      props: {
        htmlContent: 'Talk about <strong>IDEO</strong> timing',
        content: 'Talk about IDEO timing',
      },
    })
  })
})

describe('transform_content multicolor highlights, underline, and HTML-safe wrapping', () => {
  it('writes data-color and background-color for colored highlight_instances', async () => {
    const { ctx, wrote } = ctxFor(
      noteState({ content: '<p>Hybrid teams face missed discussions and limited rationale.</p>' }),
    )

    const res = await transformContent(
      {
        shapeId: 'note-1',
        transform: 'highlight_instances',
        params: { pattern: 'missed discussions', color: 'blue' },
      },
      ctx,
    )

    expect(res.error).toBeUndefined()
    const html = wrote.mock.calls[0][1].props.htmlContent
    expect(html).toContain('<mark data-color="#cfe8ff" style="background-color: #cfe8ff; color: #1a1a1a;">missed discussions</mark>')
  })

  it('supports underline_instances and occurrence targeting without corrupting HTML attributes', async () => {
    const { ctx, wrote } = ctxFor(
      noteState({
        htmlContent: '<p class="color-note">Keep color sharp and keep color honest.</p>',
        content: 'Keep color sharp and keep color honest.',
      }),
    )

    const res = await transformContent(
      {
        shapeId: 'note-1',
        transform: 'underline_instances',
        params: { pattern: 'color', occurrence: 2 },
      },
      ctx,
    )

    expect(res.error).toBeUndefined()
    const html = wrote.mock.calls[0][1].props.htmlContent
    expect(html).toBe('<p class="color-note">Keep color sharp and keep <u>color</u> honest.</p>')
  })

  it('splits enclosing <mark> instead of nesting and prunes punctuation/conjunction stragglers', async () => {
    const { ctx, state } = ctxFor(
      noteState({
        htmlContent: '<p>Outline <mark class="nce-mark">facilitating asynchronous participation, surfacing undocumented rationale, and preserving design continuity.</mark> End.</p>',
        content: 'Outline facilitating asynchronous participation, surfacing undocumented rationale, and preserving design continuity. End.',
      }),
    )

    for (const phrase of [
      'facilitating asynchronous participation',
      'surfacing undocumented rationale',
      'preserving design continuity',
    ]) {
      const res = await transformContent(
        { shapeId: 'note-1', transform: 'highlight_instances', params: { pattern: phrase, color: 'blue' } },
        ctx,
      )
      expect(res.error).toBeUndefined()
    }

    const html = state.shapes['note-1'].props.htmlContent
    expect(html).not.toContain('<mark class="nce-mark">')
    expect(html).not.toMatch(/<mark[^>]*>\s*<mark/i)
    expect(html).toContain('</mark>, <mark data-color="#cfe8ff"')
    expect(html).toContain('</mark>, and <mark data-color="#cfe8ff"')
    expect(html).toContain('preserving design continuity</mark>. End.')
  })

  it('clears existing highlights cleanly via clear_marks', async () => {
    const { ctx, state } = ctxFor(
      noteState({
        htmlContent: '<p>Keep <mark>old highlight</mark> and <u>underline</u>.</p>',
        content: 'Keep old highlight and underline.',
      }),
    )
    const res = await transformContent({ shapeId: 'note-1', transform: 'clear_marks', params: { kind: 'highlight' } }, ctx)
    expect(res.error).toBeUndefined()
    expect(state.shapes['note-1'].props.htmlContent).toBe('<p>Keep old highlight and <u>underline</u>.</p>')
  })

  it('matches phrases spanning inline <u>/<strong> tags without silent misses', async () => {
    const { ctx, state } = ctxFor(
      noteState({
        htmlContent: '<p><strong>This paper builds to <u>propose</u> a forward-looking vision of <u>GenAI as an instant co-developer</u> in hybrid design.</strong></p>',
        content: 'This paper builds to propose a forward-looking vision of GenAI as an instant co-developer in hybrid design.',
      }),
    )

    const res = await transformContent(
      {
        shapeId: 'note-1',
        transform: 'highlight_instances',
        params: { pattern: 'propose a forward-looking vision of GenAI as an instant co-developer', color: 'purple' },
      },
      ctx,
    )

    expect(res.error).toBeUndefined()
    const html = state.shapes['note-1'].props.htmlContent
    expect(html).toContain('<u><mark data-color="#e5d4ff" style="background-color: #e5d4ff; color: #1a1a1a;">propose</mark></u>')
    expect(html).toContain('<mark data-color="#e5d4ff" style="background-color: #e5d4ff; color: #1a1a1a;"> a forward-looking vision of </mark>')
    expect(html).toContain('<u><mark data-color="#e5d4ff" style="background-color: #e5d4ff; color: #1a1a1a;">GenAI as an instant co-developer</mark></u>')
  })

  it('reverses text ink to white on dark highlights and keeps <u> free of raw inline color styles', async () => {
    const { ctx, state } = ctxFor(
      noteState({
        htmlContent: '<p>Highlight hybrid work in black and underline impact.</p>',
        content: 'Highlight hybrid work in black and underline impact.',
      }),
    )

    const darkRes = await transformContent(
      { shapeId: 'note-1', transform: 'highlight_instances', params: { pattern: 'hybrid work', color: '#18181b' } },
      ctx,
    )
    expect(darkRes.error).toBeUndefined()
    expect(state.shapes['note-1'].props.htmlContent).toContain(
      '<mark data-color="#18181b" style="background-color: #18181b; color: #ffffff;">hybrid work</mark>',
    )

    const ulRes = await transformContent(
      { shapeId: 'note-1', transform: 'underline_instances', params: { pattern: 'impact', color: 'red; background:url(x)' } },
      ctx,
    )
    expect(ulRes.error).toBeUndefined()
    expect(state.shapes['note-1'].props.htmlContent).toContain('underline <u>impact</u>.')
  })
})
