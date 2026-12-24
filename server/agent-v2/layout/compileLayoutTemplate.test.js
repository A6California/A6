/**
 * @vitest-environment node
 */
import { describe, it, expect } from 'vitest'
import { compileLayoutTemplate, slotRect, cellMetrics } from './compileLayoutTemplate.js'
import { getLayoutTemplate, listLayoutTemplates } from './layoutTemplates.js'

const template = getLayoutTemplate('magazine-3col')
const briefingTemplate = getLayoutTemplate('briefing-poster')
const editorialTemplate = getLayoutTemplate('editorial-2col')

const fullContent = {
  title: 'ATLAS — the Pathstone Advisory System',
  body: '<p>Amanda is building Atlas — an AI system…</p>',
  footnotes: 'Footnotes: Discussed June 27, 2026.',
  hero: { src: 'https://example.com/corridor.jpg' },
  heroOverlay: 'Core Principles\n1. Advisor trust\n2. Human loop',
  headline: 'ADVISOR MOMENTS',
  aside: '<p>Where Atlas surfaces…</p>',
  quote: '"The best advisors don\'t just manage money."',
  footer: 'Pathstone',
}

const briefingContent = {
  kicker: 'EXECUTIVE BRIEF',
  title: 'Atlas Launch Readiness',
  subtitle: 'Decision memo for product leadership',
  thesis: '<p>Atlas is ready for a constrained beta if we preserve advisor trust, instrument learning loops, and keep human approval visible.</p>',
  insight1: 'Trust is the launch constraint: advisors need control, auditability, and a clear edit path.',
  insight2: 'The first wedge should be pre-meeting briefings, where the value is obvious and risk is contained.',
  insight3: 'Every advisor edit should become structured feedback, not just a corrected draft.',
  insight4: 'A small beta with executive sponsors will teach more than a broad soft launch.',
  callout: 'Ship the smallest workflow that proves Atlas improves advisor judgment without replacing it.',
  nextStep: 'Next step: run a 10-advisor beta around pre-meeting briefs, with weekly trust review.',
}

describe('grid geometry', () => {
  it('computes cell metrics for the 3×5 magazine grid', () => {
    const { cellW, cellH, columnWidths, rowHeights } = cellMetrics(template)
    expect(cellW).toBeCloseTo(353.2, 1)
    expect(cellH).toBe(108)
    expect(columnWidths.map(n => Math.round(n))).toEqual([353, 382, 353])
    expect(rowHeights).toEqual([108, 252, 112, 96, 44])
  })

  it('places the title cell and the body span deterministically', () => {
    const origin = { x: 120, y: 120 }
    const title = template.slots.find((s) => s.id === 'title')
    const body = template.slots.find((s) => s.id === 'body')

    expect(slotRect(template, title, origin)).toEqual({ x: 160, y: 160, w: 353, h: 108 })
    // body spans rows 2–5 → 4 tracks tall + 3 gutters
    expect(slotRect(template, body, origin)).toEqual({ x: 160, y: 284, w: 353, h: 552 })
  })

  it('places right-column slots in the third grid column', () => {
    const origin = { x: 120, y: 120 }
    const headline = template.slots.find((s) => s.id === 'headline')
    expect(slotRect(template, headline, origin)).toEqual({ x: 927, y: 160, w: 353, h: 108 })
  })
})

describe('compileLayoutTemplate', () => {
  it('compiles a two-column editorial page as two independent body slots', () => {
    const { ops, slots, warnings } = compileLayoutTemplate({
      template: editorialTemplate,
      idPrefix: 'story',
      content: {
        title: 'A Human Question',
        deck: 'A draft to keep developing together.',
        leftColumn: '<p>Opening idea.</p>',
        rightColumn: '<p>Counterpoint and example.</p>',
        footer: '1 / 6',
      },
    })

    expect(warnings).toEqual([])
    expect(listLayoutTemplates().some(item => item.id === 'editorial-2col')).toBe(true)
    expect(slots.map(slot => slot.id)).toEqual([
      'title',
      'deck',
      'left-column',
      'right-column',
      'footer',
    ])
    const left = ops.find(op => op.params.config.id === 'story-left-column')
    const right = ops.find(op => op.params.config.id === 'story-right-column')
    expect(left.params.config.x).toBeLessThan(right.params.config.x)
    expect(left.params.config.w).toBe(right.params.config.w)
    expect(left.params.config.meta.slotId).toBe('left-column')
    expect(right.params.config.meta.slotId).toBe('right-column')
  })

  it('emits a frame plus one op per filled slot', () => {
    const { frameId, ops, slots, warnings } = compileLayoutTemplate({
      template,
      content: fullContent,
      idPrefix: 't',
    })

    expect(warnings).toEqual([])
    expect(frameId).toBe('t-frame')
    // frame + 6 surfaces + 8 content slots + 8 motifs
    expect(ops).toHaveLength(23)
    expect(slots).toHaveLength(8)

    const frameOp = ops[0]
    expect(frameOp.params.type).toBe('frame')
    expect(frameOp.params.config.label).toBe(fullContent.title)
    expect(frameOp.params.config.w).toBe(1200)
    expect(ops.filter(op => op.params.config.meta.role === 'surface')).toHaveLength(6)
    expect(ops.filter(op => op.params.config.meta.role === 'motif')).toHaveLength(8)

    // every non-frame op is parented to the frame and tagged with its role
    for (const op of ops.slice(1)) {
      expect(op.params.config.parentId).toBe('t-frame')
      expect(op.params.config.meta.source).toBe('layout:magazine-3col')
    }
  })

  it('applies display emphasis to the title text slot', () => {
    const { ops } = compileLayoutTemplate({ template, content: fullContent, idPrefix: 't' })
    const titleOp = ops.find((op) => op.params.config.id === 't-title')
    expect(titleOp.params.type).toBe('text')
    expect(titleOp.params.config.content).toBe(fullContent.title)
    expect(titleOp.params.config.fontFamily).toBe('serif')
    expect(titleOp.params.config.fontSize).toBe(30)
    expect(titleOp.params.config.fontWeight).toBe(500)
    expect(titleOp.params.config).toMatchObject({ x: 178, y: 176, w: 317, h: 76 })
  })

  it('renders the hero image and body text with correct types', () => {
    const { ops } = compileLayoutTemplate({ template, content: fullContent, idPrefix: 't' })
    const heroOp = ops.find((op) => op.params.config.id === 't-hero')
    const bodyOp = ops.find((op) => op.params.config.id === 't-body')

    expect(heroOp.params.type).toBe('image')
    expect(heroOp.params.config.src).toBe(fullContent.hero.src)

    expect(bodyOp.params.type).toBe('text')
    expect(bodyOp.params.config.content).toBe(fullContent.body)
    expect(bodyOp.params.config.fontFamily).toBe('serif')
  })

  it('emits editorial surfaces, numbered badges, and footer rules', () => {
    const { ops } = compileLayoutTemplate({ template, content: fullContent, idPrefix: 't' })
    const advisorSurface = ops.find(op => op.params.config.id === 't-surface-advisor-card')
    const darkBadge = ops.find(op => op.params.config.id === 't-motif-advisor-badge')
    const strongRule = ops.find(op => op.params.config.id === 't-motif-footer-rule-3')
    const overlayPanel = ops.find(op => op.params.config.id === 't-motif-hero-overlay-panel')

    expect(advisorSurface.params.type).toBe('primitive')
    expect(advisorSurface.params.config).toMatchObject({ geo: 'rectangle', fill: '#F3ECE7' })
    expect(darkBadge.params.config).toMatchObject({ geo: 'ellipse', label: '3', fill: '#4A4038' })
    expect(strongRule.params.config).toMatchObject({ geo: 'rectangle', fill: '#1A1917', h: 1.5 })
    expect(overlayPanel.params.config).toMatchObject({ geo: 'rectangle', fill: '#4A4038', opacity: 0.74 })
  })

  it('skips optional slots silently but warns on missing required content', () => {
    const { ops, warnings } = compileLayoutTemplate({
      template,
      content: { body: '<p>x</p>', headline: 'H' },
      idPrefix: 't',
    })

    // frame + body/headline content + their surfaces + their badges
    expect(ops).toHaveLength(7)
    expect(ops.some((op) => op.params.config.id === 't-quote')).toBe(false)
    expect(ops.some((op) => op.params.config.id === 't-surface-footnotes-card')).toBe(false)
    expect(ops.some((op) => op.params.config.id === 't-surface-footer-card')).toBe(false)
    // title is required and missing → exactly one warning, mentioning the slot
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('title')
  })

  it('keeps the hero panel for overlay-only content but skips empty optional panels', () => {
    const { ops, warnings } = compileLayoutTemplate({
      template,
      content: {
        title: 'ATLAS',
        body: '<p>Body</p>',
        heroOverlay: 'Core Principles\n1. Advisor trust',
        headline: 'ADVISOR MOMENTS',
      },
      idPrefix: 't',
    })

    expect(warnings).toEqual([])
    expect(ops.some((op) => op.params.config.id === 't-hero')).toBe(false)
    expect(ops.some((op) => op.params.config.id === 't-surface-hero-card')).toBe(true)
    expect(ops.some((op) => op.params.config.id === 't-motif-hero-overlay-panel')).toBe(true)
    expect(ops.some((op) => op.params.config.id === 't-motif-hero-overlay')).toBe(true)
    expect(ops.some((op) => op.params.config.id === 't-surface-footnotes-card')).toBe(false)
    expect(ops.some((op) => op.params.config.id === 't-surface-footer-card')).toBe(false)
  })

  it('warns and skips slots that fall outside the grid', () => {
    const broken = {
      id: 'broken',
      frame: { w: 600, h: 400, margin: 20, gutter: 10, columns: 2, rows: 2, label: 'B', background: '#fff' },
      slots: [
        { id: 'ok', role: 'title', shape: 'text', col: [1, 1], row: [1, 1], emphasis: 'h1', contentKey: 'a' },
        { id: 'oob', role: 'body', shape: 'text', col: [1, 3], row: [1, 1], emphasis: 'body', contentKey: 'b' },
      ],
    }
    const { ops, warnings } = compileLayoutTemplate({ template: broken, content: { a: 'A', b: 'B' }, idPrefix: 't' })
    expect(ops.some((op) => op.params.config.id === 't-oob')).toBe(false)
    expect(warnings.some((w) => w.includes('oob') && w.includes('outside'))).toBe(true)
  })
})

describe('briefing-poster template', () => {
  it('is available in the template registry', () => {
    expect(briefingTemplate).toBeTruthy()
    expect(listLayoutTemplates().some((t) => t.id === 'briefing-poster')).toBe(true)
  })

  it('computes briefing poster grid tracks deterministically', () => {
    const { columnWidths, rowHeights } = cellMetrics(briefingTemplate)
    expect(columnWidths.map(n => Math.round(n))).toEqual([386, 345, 345])
    expect(rowHeights).toEqual([118, 150, 150, 112, 48])
  })

  it('emits briefing poster surfaces, insight badges, and action strip', () => {
    const { ops, slots, warnings, variantId } = compileLayoutTemplate({
      template: briefingTemplate,
      content: briefingContent,
      idPrefix: 'brief',
    })

    expect(warnings).toEqual([])
    expect(variantId).toBe('four-insight')
    expect(slots).toHaveLength(10)
    expect(ops.filter(op => op.params.config.meta.role === 'surface')).toHaveLength(8)
    expect(ops.filter(op => op.params.config.meta.role === 'motif')).toHaveLength(6)

    const frame = ops.find(op => op.params.config.id === 'brief-frame')
    const title = ops.find(op => op.params.config.id === 'brief-title')
    const actionStrip = ops.find(op => op.params.config.id === 'brief-surface-action-strip')
    const badge4 = ops.find(op => op.params.config.id === 'brief-motif-insight-4-badge')

    expect(frame.params.config.label).toBe(briefingContent.title)
    expect(title.params.config).toMatchObject({ fontFamily: 'sans', fontSize: 38, fontWeight: 750 })
    expect(actionStrip.params.config).toMatchObject({ geo: 'rectangle', fill: '#4A4038' })
    expect(badge4.params.config).toMatchObject({ geo: 'ellipse', label: '4' })
    expect(title.params.config.meta.fit.label).toBeTruthy()
  })

  it('skips optional insight cards and badges when content is missing', () => {
    const { ops, warnings, recommendations, variantId } = compileLayoutTemplate({
      template: briefingTemplate,
      content: {
        title: 'Two-point brief',
        thesis: '<p>Ship a smaller beta.</p>',
        insight1: 'Start narrow.',
        insight2: 'Measure trust.',
      },
      idPrefix: 'brief',
    })

    expect(warnings).toEqual([])
    expect(variantId).toBe('two-insight')
    expect(recommendations.some(item => item.slotId === 'thesis' && item.recommendations.includes('expand-copy'))).toBe(true)
    expect(ops.find(op => op.params.config.id === 'brief-surface-insight-1-card').params.config.h).toBe(318)
    expect(ops.some(op => op.params.config.id === 'brief-insight-3')).toBe(false)
    expect(ops.some(op => op.params.config.id === 'brief-surface-insight-3-card')).toBe(false)
    expect(ops.some(op => op.params.config.id === 'brief-motif-insight-3-badge')).toBe(false)
    expect(ops.some(op => op.params.config.id === 'brief-surface-action-strip')).toBe(false)
  })

  it('uses a three-insight variant with one wide lead insight', () => {
    const { ops, warnings, variantId } = compileLayoutTemplate({
      template: briefingTemplate,
      content: {
        title: 'Three-point brief',
        thesis: '<p>Ship a smaller beta.</p>',
        insight1: 'Start with the workflow where user value is easiest to see.',
        insight2: 'Measure trust weekly.',
        insight3: 'Keep advisor approval visible.',
      },
      idPrefix: 'brief',
    })

    expect(warnings).toEqual([])
    expect(variantId).toBe('three-insight')
    expect(ops.find(op => op.params.config.id === 'brief-surface-insight-1-card').params.config.w).toBe(708)
    expect(ops.find(op => op.params.config.id === 'brief-surface-insight-2-card').params.config.w).toBe(345)
    expect(ops.find(op => op.params.config.id === 'brief-surface-insight-3-card').params.config.w).toBe(345)
  })

  it('clamps overflowing insight copy and records fit metadata', () => {
    const { ops, warnings, recommendations } = compileLayoutTemplate({
      template: briefingTemplate,
      content: {
        ...briefingContent,
        insight1: 'This insight is intentionally too long for a briefing poster card. '.repeat(30),
      },
      idPrefix: 'brief',
    })
    const insight = ops.find(op => op.params.config.id === 'brief-insight-1')

    expect(warnings.some(w => w.includes('insight-1') && w.includes('clamped'))).toBe(true)
    expect(insight.params.config.fixedHeight).toBe(true)
    expect(insight.params.config.content).toContain('…')
    expect(insight.params.config.meta.fit.applied).toBe('clamp')
    expect(insight.params.config.meta.fit.before.label).toBe('overflow')
    expect(recommendations.some(item => item.slotId === 'insight-1' && item.recommendations.includes('clamp'))).toBe(true)
  })
})
