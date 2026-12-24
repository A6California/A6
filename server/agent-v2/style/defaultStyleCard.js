/**
 * Built-in read-only default style card (`a6-editorial`).
 *
 * Gives fresh vaults a composed house editorial look out of the box for styled
 * pages, live layouts, and style-driven diagrams. Any saved vault style card
 * (including a user-saved `styles/a6-editorial.json`), local board look, or
 * explicit user preference overrides this default.
 */

import { normalizeStyleCard } from './styleCard.js'

export const DEFAULT_STYLE_ID = 'a6-editorial'

export const A6_EDITORIAL_STYLE_CARD = Object.freeze(normalizeStyleCard({
  id: DEFAULT_STYLE_ID,
  name: 'A6 Editorial',
  about: 'A6 house editorial style: warm paper, ink-to-stone tonal neutrals, one Brick accent, borderless figure/ground cards, Georgia serif display and body paired with Inter sans headings, and crisp orthogonal diagrams.',
  confidence: 'high',
  page: {
    orientation: 'portrait',
    aspect: '4:5',
    series: true,
  },
  palette: {
    paper: '#FDFCFB',
    ink: '#1A1917',
    muted: '#5E5955',
    surface: '#F5F3F0',
    rule: '#D9D6D1',
    accents: ['#B4361C'],
  },
  type: {
    display: {
      family: 'serif',
      character: 'Georgia editorial serif display',
      weight: 500,
      case: 'title',
      tracking: 'tight',
      scale: 3.2,
      italic: false,
    },
    heading: {
      family: 'sans',
      character: 'Inter crisp sans-serif section heading',
      weight: 600,
      case: 'upper',
      tracking: 'wide',
      scale: 1.2,
      italic: false,
    },
    body: {
      family: 'serif',
      character: 'Georgia clean editorial serif body',
      weight: 400,
      case: 'sentence',
      tracking: 'normal',
      scale: 1,
      italic: false,
    },
    label: {
      family: 'sans',
      character: 'Inter uppercase micro-label',
      weight: 600,
      case: 'upper',
      tracking: 'wide',
      scale: 0.8,
      italic: false,
    },
    emphasis: {
      family: 'serif',
      character: 'Georgia italic serif emphasis',
      weight: 500,
      case: 'sentence',
      tracking: 'normal',
      scale: 1.3,
      italic: true,
    },
  },
  grid: {
    columns: 1,
    margin: 0.08,
    gutter: 0.03,
    align: 'left',
  },
  spacing: {
    density: 'balanced',
    unit: 0.02,
  },
  hierarchy: [
    'eyebrow',
    'title',
    'rule',
    'diagram',
    'lede',
    'heading',
    'body',
    'emphasis',
  ],
  line: {
    weight: 'hairline',
    character: 'none',
    corners: 'rounded',
  },
  motifs: [
    {
      id: 'hairline-rule',
      role: 'divider',
      description: 'crisp 1px warm-stone hairline rule across the page below the title and between sections',
      position: 'below title and between sections',
      repeats: true,
    },
  ],
  diagrams: {
    preferred: ['flow', 'comparison', 'layers', 'steps', 'tree', 'timeline'],
    look: 'Borderless warm-stone figure/ground cards joined by crisp 1px orthogonal elbow connectors, with one focal Brick accent node.',
  },
  imagery: 'illustration',
  illustration: {
    use: true,
    brief: 'Monocle-style architectural ink contour (0.75px detail, 1.5px form) with flat stone washes and restrained single Brick spot accents on warm paper, zero gradients or drop shadows.',
    palette: ['#1A1917', '#B4361C', '#F5F3F0', '#FDFCFB'],
    size: 'spot',
  },
  variation: 'Use borderless tonal figure/ground grouping and reserve Brick for a single focal accent; prefer direct labeling and small multiples over pie charts. User preference or a local board or vault style always overrides these defaults.',
  avoid: [
    'gradients',
    'drop shadows',
    'muted rainbow or multi-accent palettes',
    'outlines around every box',
    'pie charts',
    'centered body text',
  ],
}))
