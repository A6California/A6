import { describe, it, expect } from 'vitest'
import { buildResearchArtifact } from './buildResearchArtifact.js'

const sections = [{ kind: 'document', title: 'Human Agency in the Age of Agentic Work', html: '<h1>Human Agency in the Age of Agentic Work</h1><p>Body.</p>' }]

describe('buildResearchArtifact', () => {
  it('emits exactly one document op — no frame, no title text, no subtitle text', () => {
    const ops = buildResearchArtifact(sections, { jobId: 'job_1234', title: 'T', topic: 'Topic' })
    expect(ops).toHaveLength(1)
    expect(ops[0].actionType).toBe('create')
    expect(ops[0].params.type).toBe('document')
    expect(ops.some((o) => o.params.type === 'frame')).toBe(false)
    expect(ops.some((o) => o.params.type === 'text')).toBe(false)
  })

  it('does not repeat the headline as a separate canvas shape', () => {
    const ops = buildResearchArtifact(sections, { title: 'Human Agency in the Age of Agentic Work' })
    const titleCarriers = ops.filter((o) =>
      JSON.stringify(o.params.config.title || o.params.config.label || o.params.config.content || '')
        .includes('Human Agency in the Age of Agentic Work')
    )
    // Only the document itself — its props.title (12px chrome label) plus the h1 in its body.
    expect(titleCarriers).toHaveLength(1)
  })

  it('tags the shape so the client can apply research typography', () => {
    const [op] = buildResearchArtifact(sections, { jobId: 'job_9' })
    expect(op.params.config.meta).toMatchObject({ a6Kind: 'research-report', jobId: 'job_9' })
  })

  it('places near the viewport when the board is empty', () => {
    const [op] = buildResearchArtifact(sections, { viewportCenter: { x: 1000, y: 500 } })
    expect(op.params.config.x).toBe(1000 - 794 / 2)
    expect(op.params.config.y).toBe(Math.round(500 - 1123 / 2))
  })

  it('avoids overlapping a snapshotted photo instead of centering on it', () => {
    const photo = { x: 603, y: -61, w: 794, h: 1123 }
    const [op] = buildResearchArtifact(sections, {
      viewportCenter: { x: 1000, y: 500 },
      placementContext: {
        viewportCenter: { x: 1000, y: 500 },
        focusRegion: photo,
        contentBounds: photo,
        occupied: [photo],
      },
    })
    const doc = {
      x: op.params.config.x,
      y: op.params.config.y,
      w: op.params.config.w,
      h: op.params.config.h,
    }
    const overlaps = !(
      doc.x + doc.w + 48 <= photo.x
      || photo.x + photo.w + 48 <= doc.x
      || doc.y + doc.h + 48 <= photo.y
      || photo.y + photo.h + 48 <= doc.y
    )
    expect(overlaps).toBe(false)
    // Must not use the old blind viewport-center that covered the photo.
    expect(doc.x).not.toBe(1000 - 794 / 2)
  })

  it('spreads concurrent jobs without multi-thousand-pixel row jumps', () => {
    const a = buildResearchArtifact(sections, { jobId: 'job_1000', viewportCenter: { x: 0, y: 0 } })
    const b = buildResearchArtifact(sections, { jobId: 'job_1001', viewportCenter: { x: 0, y: 0 } })
    expect(a[0].params.config.y).not.toBe(b[0].params.config.y)
    expect(Math.abs(b[0].params.config.y - a[0].params.config.y)).toBeLessThan(1300)
  })

  it('truncates an over-long shape title on a word boundary', () => {
    const long = 'Human agency in the age of agentic work: designing review, judgment and well-being in AI-enabled organizations '.repeat(3)
    const [op] = buildResearchArtifact([{ kind: 'document', title: long, html: '<p>x</p>' }], {})
    expect(op.params.config.title.length).toBeLessThanOrEqual(201)
    expect(op.params.config.title).toMatch(/…$/)
    expect(op.params.config.title).not.toMatch(/\s…$/)
  })

  it('strips links that are not in the allowed url list', () => {
    const [op] = buildResearchArtifact(
      [{ kind: 'document', html: '<p><a href="https://evil.example">x</a><a href="https://ok.example/a">y</a></p>' }],
      { allowedUrls: ['https://ok.example/a'] }
    )
    expect(op.params.config.content).not.toContain('evil.example')
    expect(op.params.config.content).toContain('ok.example')
  })

  it('returns no ops when there is no document section', () => {
    expect(buildResearchArtifact([{ kind: 'note', text: 'x' }], {})).toEqual([])
    expect(buildResearchArtifact([], {})).toEqual([])
  })
})
