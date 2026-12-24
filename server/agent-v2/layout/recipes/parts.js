/**
 * Small builders the layout recipes share: text on a type step, plain text
 * from an input, and the board's width for a set of members.
 */

import { multiplesColumns } from '../../../../src/canvas-engine/layout/flowLayout.js'
import { SPACE } from '../../../../src/canvas-engine/layout/boardTokens.js'

/** Text roles of the layout tree on the board's type steps (composeLayout BOARD_STEP). */
const STEP_OF = { title: 'title', subtitle: 'body', heading: 'heading', body: 'body', label: 'label', caption: 'meta', numeral: 'title', emphasis: 'section' }

export const clean = (value, max = 200) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

/**
 * A text leaf. `kind` is "words" (the person's: titles, items, notes; serif
 * by default) or "interface" (labels, axes, wireframe text; sans).
 */
export function text(look, role, value, { kind = 'words', tone, key, name, step, align } = {}) {
  const size = look.size(step || STEP_OF[role])
  const font = look.font(kind)
  return {
    type: 'text',
    role,
    text: value,
    ...(font ? { font } : {}),
    ...(size ? { size } : {}),
    ...(align ? { align } : {}),
    ...(tone ? look.mark(tone) : look.tone(role === 'caption' ? 'muted' : 'ink')),
    ...(key ? { key } : {}),
    ...(name ? { name } : {}),
  }
}

/** Board px for a spacing step (or the px a density shift gives past xl). */
export const px = step => (typeof step === 'number' ? step : SPACE[step] ?? 0)

/**
 * Width of a board that holds `n` members of `memberW` at most `max` per row,
 * with `gap` between them and `pad` around: the room the members need, so
 * the board hugs them.
 */
export function boardWidth(n, max, memberW, gap, pad) {
  const cols = multiplesColumns(Math.max(1, n), max)
  return Math.round(2 * px(pad) + cols * memberW + (cols - 1) * px(gap))
}

export const capitalize = s => (s ? s[0].toUpperCase() + s.slice(1) : s)
