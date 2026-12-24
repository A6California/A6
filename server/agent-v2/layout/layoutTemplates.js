/**
 * Layout templates — human-inspired, reusable canvas compositions.
 *
 * Templates are data: a frame, CSS-inspired grid tracks, semantic surfaces,
 * motifs, and role-typed content slots. The compiler resolves all geometry into
 * native A6 artifacts so the board remains fully editable.
 */

import { FIT_POLICIES, PALETTE } from './editorialTokens.js'

export { PALETTE }

/**
 * magazine-3col — the human-inspired layout from the ATLAS / Pathstone board.
 *
 * A desktop-fit frame anchoring a 3-column, magazine-style hierarchy:
 *   col 1: display title  +  long body document
 *   col 2: footnotes/stakeholders caption  +  hero image
 *   col 3: section headline  +  body + pull-quote  +  footer
 */
const magazine3col = {
  id: 'magazine-3col',
  name: 'Magazine — 3 column',
  description:
    'Desktop-fit editorial layout with a display title, a long body column, a hero image, ' +
    'and a right column with a headline, supporting text and a pull-quote. Use for rich, ' +
    'narrative single-page write-ups that mix prose, a key image, and a standout quote.',
  frame: {
    w: 1200,
    h: 760,
    padding: 40,
    label: 'Untitled',
    background: PALETTE.linen,
  },
  grid: {
    // CSS Grid-inspired tracks. The centre column is slightly wider so the hero
    // image reads as the emotional anchor, not just another equal cell.
    columns: ['1fr', '1.08fr', '1fr'],
    rows: [108, 252, 112, 96, 44],
    gap: 16,
  },
  surfaces: [
    { id: 'title-card', col: [1, 1], row: [1, 1], surface: 'card', requiresContentKey: 'title' },
    { id: 'body-card', col: [1, 1], row: [2, 5], surface: 'paper', requiresContentKey: 'body' },
    { id: 'footnotes-card', col: [2, 2], row: [1, 1], surface: 'card', requiresContentKey: 'footnotes' },
    { id: 'hero-card', col: [2, 2], row: [2, 5], surface: 'image', requiresAnyContentKey: ['hero', 'heroOverlay'] },
    { id: 'advisor-card', col: [3, 3], row: [1, 4], surface: 'card', requiresContentKey: 'headline' },
    { id: 'footer-card', col: [3, 3], row: [5, 5], surface: 'paper', requiresContentKey: 'footer' },
  ],
  slots: [
    {
      id: 'title',
      role: 'title',
      shape: 'text',
      col: [1, 1],
      row: [1, 1],
      typography: 'display',
      padding: { x: 18, y: 16 },
      contentKey: 'title',
      fitPolicy: FIT_POLICIES.clamp,
    },
    {
      id: 'body',
      role: 'body',
      shape: 'text',
      col: [1, 1],
      row: [2, 5],
      typography: 'body',
      padding: { x: 18, y: 18 },
      contentKey: 'body',
      fitPolicy: FIT_POLICIES.noScroll,
    },
    {
      id: 'footnotes',
      role: 'footnotes',
      shape: 'text',
      col: [2, 2],
      row: [1, 1],
      typography: 'caption',
      padding: { x: 12, y: 12 },
      contentKey: 'footnotes',
      optional: true,
      fitPolicy: FIT_POLICIES.clamp,
    },
    {
      id: 'hero',
      role: 'hero-image',
      shape: 'image',
      col: [2, 2],
      row: [2, 5],
      padding: 0,
      contentKey: 'hero',
      optional: true,
    },
    {
      id: 'headline',
      role: 'headline',
      shape: 'text',
      col: [3, 3],
      row: [1, 1],
      typography: 'sectionTitle',
      padding: { x: 18, y: 18 },
      contentKey: 'headline',
      fitPolicy: FIT_POLICIES.clamp,
    },
    {
      id: 'aside',
      role: 'body',
      shape: 'text',
      col: [3, 3],
      row: [2, 3],
      typography: 'body',
      padding: { x: 18, y: 12 },
      contentKey: 'aside',
      optional: true,
      fitPolicy: FIT_POLICIES.noScroll,
    },
    {
      id: 'quote',
      role: 'quote',
      shape: 'text',
      col: [3, 3],
      row: [4, 4],
      typography: 'quote',
      padding: { x: 18, y: 6 },
      contentKey: 'quote',
      optional: true,
      fitPolicy: FIT_POLICIES.clamp,
      densityGoal: { min: 0.25, ideal: 0.76, max: 1.1 },
    },
    {
      id: 'footer',
      role: 'footer',
      shape: 'text',
      col: [3, 3],
      row: [5, 5],
      typography: 'footer',
      padding: { x: 0, y: 0 },
      contentKey: 'footer',
      optional: true,
    },
  ],
  motifs: [
    { id: 'body-badge', type: 'badge', text: '1', anchor: 'body-card', align: 'top-right' },
    { id: 'hero-badge', type: 'badge', text: '2', anchor: 'hero-card', align: 'top-right', fill: PALETTE.white, stroke: 'rgba(0,0,0,0.08)', strokeWidth: 1 },
    { id: 'advisor-badge', type: 'badge', text: '3', anchor: 'advisor-card', align: 'top-right', variant: 'dark' },
    { id: 'footer-rule-1', type: 'rule', anchor: 'footer-card', offsetY: 0 },
    { id: 'footer-rule-2', type: 'rule', anchor: 'footer-card', offsetY: 28 },
    { id: 'footer-rule-3', type: 'rule', anchor: 'footer-card', offsetY: 42, variant: 'strong' },
    {
      id: 'hero-overlay-panel',
      type: 'overlayPanel',
      anchor: 'hero-card',
      contentKey: 'heroOverlay',
      align: 'bottom-right',
      maxWidth: 210,
      optional: true,
    },
    {
      id: 'hero-overlay',
      type: 'overlayText',
      anchor: 'hero-card',
      contentKey: 'heroOverlay',
      align: 'bottom-right',
      maxWidth: 184,
      optional: true,
    },
  ],
}

/**
 * briefing-poster — a concise executive poster / one-page brief.
 *
 * Designed for recommendations, decision memos, strategy summaries, and
 * workshop outputs where the content is a small set of crisp points rather than
 * a long narrative with a hero image.
 */
const briefingPoster = {
  id: 'briefing-poster',
  name: 'Briefing Poster',
  description:
    'Desktop-fit executive poster with a strong title band, thesis panel, key insight cards, ' +
    'a standout callout, and an action strip. Use for concise recommendations, strategy briefs, ' +
    'decision memos, or workshop summaries that need to be scanned quickly.',
  frame: {
    w: 1200,
    h: 760,
    padding: 44,
    label: 'Briefing',
    background: PALETTE.linen,
  },
  grid: {
    columns: ['1.12fr', '1fr', '1fr'],
    rows: [118, 150, 150, 112, 48],
    gap: 18,
  },
  adaptive: {
    variantGroup: 'insight-count',
    variants: ['two-insight', 'three-insight', 'four-insight'],
  },
  surfaces: [
    { id: 'title-band', col: [1, 3], row: [1, 1], surface: 'paper', requiresContentKey: 'title' },
    { id: 'thesis-panel', col: [1, 1], row: [2, 4], surface: 'card', requiresContentKey: 'thesis' },
    { id: 'insight-1-card', col: [2, 2], row: [2, 2], surface: 'paper', requiresContentKey: 'insight1' },
    { id: 'insight-2-card', col: [3, 3], row: [2, 2], surface: 'paper', requiresContentKey: 'insight2' },
    { id: 'insight-3-card', col: [2, 2], row: [3, 3], surface: 'paper', requiresContentKey: 'insight3' },
    { id: 'insight-4-card', col: [3, 3], row: [3, 3], surface: 'paper', requiresContentKey: 'insight4' },
    { id: 'callout-card', col: [2, 3], row: [4, 4], surface: 'card', requiresContentKey: 'callout' },
    {
      id: 'action-strip',
      col: [1, 3],
      row: [5, 5],
      surface: 'card',
      requiresContentKey: 'nextStep',
      style: { fill: PALETTE.charcoal, stroke: 'none' },
    },
  ],
  slots: [
    {
      id: 'kicker',
      role: 'kicker',
      shape: 'text',
      col: [1, 1],
      row: [1, 1],
      typography: 'posterKicker',
      padding: { x: 22, y: 18 },
      contentKey: 'kicker',
      optional: true,
      fitPolicy: FIT_POLICIES.clamp,
      densityGoal: { min: 0.18, ideal: 0.35, max: 0.65 },
      copyHint: 'Short label, 2-4 words.',
    },
    {
      id: 'title',
      role: 'title',
      shape: 'text',
      col: [1, 2],
      row: [1, 1],
      typography: 'posterTitle',
      padding: { left: 22, right: 18, top: 38, bottom: 12 },
      contentKey: 'title',
      fitPolicy: FIT_POLICIES.clamp,
      densityGoal: { min: 0.2, ideal: 0.55, max: 0.9 },
      copyHint: 'Concise decision/recommendation title, 3-8 words.',
    },
    {
      id: 'subtitle',
      role: 'subtitle',
      shape: 'text',
      col: [3, 3],
      row: [1, 1],
      typography: 'caption',
      padding: { x: 22, y: 28 },
      contentKey: 'subtitle',
      optional: true,
      fitPolicy: FIT_POLICIES.clamp,
      densityGoal: { min: 0.15, ideal: 0.35, max: 0.75 },
      copyHint: 'Audience, context, or date in one short line.',
    },
    {
      id: 'thesis',
      role: 'body',
      shape: 'text',
      col: [1, 1],
      row: [2, 4],
      typography: 'posterBody',
      padding: { x: 22, y: 22 },
      contentKey: 'thesis',
      fitPolicy: FIT_POLICIES.noScroll,
      densityGoal: { min: 0.7, ideal: 0.84, max: 0.96 },
      copyHint: 'Core argument in 90-120 words, compact HTML allowed; fill the thesis panel when source facts support it.',
    },
    {
      id: 'insight-1',
      role: 'insight',
      shape: 'text',
      col: [2, 2],
      row: [2, 2],
      typography: 'insight',
      padding: { left: 22, right: 64, top: 22, bottom: 18 },
      contentKey: 'insight1',
      fitPolicy: FIT_POLICIES.clamp,
      densityGoal: { min: 0.42, ideal: 0.72, max: 0.9 },
      copyHint: 'One sharp key point, 10-22 words.',
      adaptive: { variantGroup: 'insight-count', shrinkText: true, expandSlot: true },
    },
    {
      id: 'insight-2',
      role: 'insight',
      shape: 'text',
      col: [3, 3],
      row: [2, 2],
      typography: 'insight',
      padding: { left: 22, right: 64, top: 22, bottom: 18 },
      contentKey: 'insight2',
      fitPolicy: FIT_POLICIES.clamp,
      densityGoal: { min: 0.42, ideal: 0.72, max: 0.9 },
      copyHint: 'One sharp key point, 10-22 words.',
      adaptive: { variantGroup: 'insight-count', shrinkText: true, expandSlot: true },
    },
    {
      id: 'insight-3',
      role: 'insight',
      shape: 'text',
      col: [2, 2],
      row: [3, 3],
      typography: 'insight',
      padding: { left: 22, right: 64, top: 22, bottom: 18 },
      contentKey: 'insight3',
      optional: true,
      fitPolicy: FIT_POLICIES.clamp,
      densityGoal: { min: 0.42, ideal: 0.72, max: 0.9 },
      copyHint: 'Optional third key point, 10-22 words.',
      adaptive: { variantGroup: 'insight-count', shrinkText: true, expandSlot: true },
    },
    {
      id: 'insight-4',
      role: 'insight',
      shape: 'text',
      col: [3, 3],
      row: [3, 3],
      typography: 'insight',
      padding: { left: 22, right: 64, top: 22, bottom: 18 },
      contentKey: 'insight4',
      optional: true,
      fitPolicy: FIT_POLICIES.clamp,
      densityGoal: { min: 0.42, ideal: 0.72, max: 0.9 },
      copyHint: 'Optional fourth key point, 10-22 words.',
      adaptive: { variantGroup: 'insight-count', shrinkText: true, expandSlot: true },
    },
    {
      id: 'callout',
      role: 'quote',
      shape: 'text',
      col: [2, 3],
      row: [4, 4],
      typography: 'quote',
      padding: { x: 26, y: 18 },
      contentKey: 'callout',
      optional: true,
      fitPolicy: FIT_POLICIES.clamp,
      densityGoal: { min: 0.35, ideal: 0.68, max: 0.9 },
      copyHint: 'Standout recommendation or principle, 12-26 words.',
    },
    {
      id: 'next-step',
      role: 'footer',
      shape: 'text',
      col: [1, 3],
      row: [5, 5],
      typography: 'action',
      padding: { x: 22, y: 14 },
      contentKey: 'nextStep',
      optional: true,
      fitPolicy: FIT_POLICIES.clamp,
      densityGoal: { min: 0.2, ideal: 0.55, max: 0.85 },
      copyHint: 'Concrete next action in one sentence.',
    },
  ],
  motifs: [
    { id: 'thesis-badge', type: 'badge', text: '0', anchor: 'thesis-panel', align: 'top-right', variant: 'dark' },
    { id: 'insight-1-badge', type: 'badge', text: '1', anchor: 'insight-1-card', align: 'top-right' },
    { id: 'insight-2-badge', type: 'badge', text: '2', anchor: 'insight-2-card', align: 'top-right' },
    { id: 'insight-3-badge', type: 'badge', text: '3', anchor: 'insight-3-card', align: 'top-right' },
    { id: 'insight-4-badge', type: 'badge', text: '4', anchor: 'insight-4-card', align: 'top-right' },
    { id: 'action-rule-top', type: 'rule', anchor: 'action-strip', offsetY: 0, variant: 'strong' },
  ],
}

/**
 * editorial-2col — a compact editorial page with two real reading columns.
 *
 * This is deliberately a page primitive rather than a six-page recipe. A
 * sequence of these pages can be composed by applyTemplateSeries, while each
 * page remains an independent, editable frame.
 */
const editorial2col = {
  id: 'editorial-2col',
  name: 'Editorial — 2 column',
  description:
    'Portrait editorial page with a headline, optional deck, and two independent body columns. ' +
    'Use for draft stories, essays, zines, and multi-page narratives where the requested columns ' +
    'must exist as spatial structure rather than being described inside one text box.',
  frame: {
    w: 760,
    h: 980,
    padding: 42,
    label: 'Editorial page',
    background: PALETTE.linen,
  },
  grid: {
    columns: ['1fr', '1fr'],
    rows: [84, 58, '1fr', 44],
    gap: 18,
  },
  surfaces: [
    { id: 'title-band', col: [1, 2], row: [1, 2], surface: 'paper', requiresContentKey: 'title' },
    { id: 'left-column-paper', col: [1, 1], row: [3, 3], surface: 'paper', requiresContentKey: 'leftColumn' },
    { id: 'right-column-paper', col: [2, 2], row: [3, 3], surface: 'paper', requiresContentKey: 'rightColumn' },
    { id: 'footer-paper', col: [1, 2], row: [4, 4], surface: 'paper', requiresContentKey: 'footer' },
  ],
  slots: [
    {
      id: 'title',
      role: 'title',
      shape: 'text',
      col: [1, 2],
      row: [1, 1],
      typography: 'display',
      padding: { x: 20, y: 16 },
      contentKey: 'title',
      fitPolicy: FIT_POLICIES.clamp,
      copyHint: 'Short editorial headline, ideally 3-9 words.',
    },
    {
      id: 'deck',
      role: 'subtitle',
      shape: 'text',
      col: [1, 2],
      row: [2, 2],
      typography: 'caption',
      padding: { left: 20, right: 20, top: 8, bottom: 8 },
      contentKey: 'deck',
      optional: true,
      fitPolicy: FIT_POLICIES.clamp,
      copyHint: 'One-sentence deck or drafting prompt.',
    },
    {
      id: 'left-column',
      role: 'body',
      shape: 'text',
      col: [1, 1],
      row: [3, 3],
      typography: 'body',
      padding: { x: 22, y: 22 },
      contentKey: 'leftColumn',
      fitPolicy: FIT_POLICIES.noScroll,
      copyHint: 'First half of the page narrative as compact HTML paragraphs.',
    },
    {
      id: 'right-column',
      role: 'body',
      shape: 'text',
      col: [2, 2],
      row: [3, 3],
      typography: 'body',
      padding: { x: 22, y: 22 },
      contentKey: 'rightColumn',
      fitPolicy: FIT_POLICIES.noScroll,
      copyHint: 'Second half of the page narrative as compact HTML paragraphs.',
    },
    {
      id: 'footer',
      role: 'footer',
      shape: 'text',
      col: [1, 2],
      row: [4, 4],
      typography: 'footer',
      padding: { x: 12, y: 10 },
      contentKey: 'footer',
      optional: true,
      fitPolicy: FIT_POLICIES.clamp,
      copyHint: 'Page number, source note, or invitation for the next drafting pass.',
    },
  ],
  motifs: [],
}

export const LAYOUT_TEMPLATES = {
  [magazine3col.id]: magazine3col,
  [briefingPoster.id]: briefingPoster,
  [editorial2col.id]: editorial2col,
}

export function getLayoutTemplate(id) {
  return LAYOUT_TEMPLATES[id] || null
}

export function listLayoutTemplates() {
  return Object.values(LAYOUT_TEMPLATES).map(({ id, name, description }) => ({ id, name, description }))
}
