/**
 * Editorial layout tokens for Em-generated canvas pages.
 *
 * These borrow the useful parts of CSS/design-system language (tracks, box
 * model, typography, motif tokens) while compiling to native A6 artifacts.
 */

import { EDITORIAL_ACCENTS, NEUTRALS } from '../../../src/canvas-engine/layout/boardTokens.js'

export const PALETTE = {
  ink: NEUTRALS.ink,
  muted: NEUTRALS.muted,
  paper: NEUTRALS.paper,
  linen: '#F5F3F1',
  panel: NEUTRALS.surface,
  warmPanel: '#F1E6DF',
  peach: '#F0D7C2',
  charcoal: '#4A4038',
  rule: NEUTRALS.rule,
  white: NEUTRALS.white,
  transparent: 'transparent',
  accent: EDITORIAL_ACCENTS.brick,
  accentTint: EDITORIAL_ACCENTS.brickTint,
  petrol: EDITORIAL_ACCENTS.petrol,
  pine: EDITORIAL_ACCENTS.pine,
  brass: EDITORIAL_ACCENTS.brass,
}

export const TYPOGRAPHY = {
  display: {
    fontFamily: 'serif',
    fontSize: 30,
    fontWeight: 500,
    lineHeight: 1.16,
    color: PALETTE.ink,
  },
  posterTitle: {
    fontFamily: 'sans',
    fontSize: 38,
    fontWeight: 750,
    lineHeight: 1.04,
    color: PALETTE.ink,
  },
  posterKicker: {
    fontFamily: 'sans',
    fontSize: 11,
    fontWeight: 700,
    lineHeight: 1.2,
    color: PALETTE.charcoal,
  },
  posterBody: {
    fontFamily: 'serif',
    fontSize: 15,
    fontWeight: 400,
    lineHeight: 1.28,
    color: PALETTE.ink,
  },
  insight: {
    fontFamily: 'sans',
    fontSize: 14,
    fontWeight: 550,
    lineHeight: 1.25,
    color: PALETTE.ink,
  },
  insightLarge: {
    fontFamily: 'sans',
    fontSize: 17,
    fontWeight: 600,
    lineHeight: 1.22,
    color: PALETTE.ink,
  },
  action: {
    fontFamily: 'sans',
    fontSize: 13,
    fontWeight: 650,
    lineHeight: 1.2,
    color: PALETTE.white,
  },
  sectionTitle: {
    fontFamily: 'serif',
    fontSize: 28,
    fontWeight: 500,
    fontStyle: 'italic',
    lineHeight: 1.1,
    color: PALETTE.ink,
  },
  body: {
    fontFamily: 'serif',
    fontSize: 13,
    fontWeight: 400,
    lineHeight: 1.38,
    color: PALETTE.ink,
  },
  caption: {
    fontFamily: 'serif',
    fontSize: 10,
    fontWeight: 500,
    fontStyle: 'italic',
    lineHeight: 1.25,
    color: PALETTE.charcoal,
  },
  quote: {
    fontFamily: 'serif',
    fontSize: 16,
    fontWeight: 700,
    fontStyle: 'italic',
    lineHeight: 1.24,
    color: PALETTE.ink,
  },
  overlay: {
    fontFamily: 'sans',
    fontSize: 13,
    fontWeight: 600,
    lineHeight: 1.25,
    color: PALETTE.white,
  },
  footer: {
    fontFamily: 'serif',
    fontSize: 11,
    fontWeight: 400,
    lineHeight: 1.2,
    color: PALETTE.charcoal,
  },
}

export const SURFACES = {
  frame: { fill: PALETTE.linen, stroke: 'rgba(0,0,0,0.06)', strokeWidth: 1 },
  card: { fill: PALETTE.panel, stroke: 'none', strokeWidth: 0, borderRadius: 0 },
  paper: { fill: PALETTE.paper, stroke: 'none', strokeWidth: 0, borderRadius: 0 },
  image: { fill: PALETTE.peach, stroke: 'none', strokeWidth: 0, borderRadius: 0 },
}

export const MOTIFS = {
  numberedBadge: {
    size: 42,
    fill: PALETTE.white,
    stroke: 'none',
    labelFontSize: 15,
  },
  darkNumberedBadge: {
    size: 42,
    fill: PALETTE.charcoal,
    stroke: 'none',
    labelFontSize: 15,
  },
  footerRule: {
    fill: PALETTE.rule,
    h: 1.5,
  },
  strongFooterRule: {
    fill: PALETTE.ink,
    h: 1.5,
  },
}

export const FIT_POLICIES = {
  noScroll: 'no-scroll',
  allowScroll: 'allow-scroll',
  clamp: 'clamp',
}

