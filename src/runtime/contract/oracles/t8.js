/**
 * T8 effort vs impact 2x2 (benchmark run 5). See t7.js for the shape. Since
 * A6-587 each turn is one layout recipe call (composeRecipe matrix);
 * `composeLayoutBuild` keeps the earlier hand-written tree.
 */

import { EMPHASIS } from '../../../canvas-engine/layout/boardTokens.js'
import { contentOf, textIds } from './helpers.js'

const at = (x, y) => texts => texts.map(text => ({ text, x, y }))
const quickWins = at('low', 'high')
const bigBets = at('high', 'high')
const fillIns = at('low', 'low')
const moneyPits = at('high', 'low')
/** The ten options as the benchmark asks for them. */
export const T8_OPTIONS = {
  title: 'Effort vs impact',
  x: { label: 'effort', low: 'low', high: 'high' },
  y: { label: 'impact', low: 'low', high: 'high' },
  items: [
    ...quickWins(['Search', 'Onboarding tips', 'Keyboard shortcuts']),
    ...bigBets(['Sync', 'Offline mode', 'Sharing']),
    ...fillIns(['Themes', 'Emoji reactions']),
    ...moneyPits(['Plugins', 'Custom fonts']),
  ],
}
/** After turn 2: Offline mode is low effort, and Dark mode joins the quick wins (11 options). */
export const T8_OPTIONS_MOVED = {
  ...T8_OPTIONS,
  items: [
    ...quickWins(['Search', 'Onboarding tips', 'Keyboard shortcuts', 'Offline mode', 'Dark mode']),
    ...bigBets(['Sync', 'Sharing']),
    ...fillIns(['Themes', 'Emoji reactions']),
    ...moneyPits(['Plugins', 'Custom fonts']),
  ],
}
/** After turn 3: the quick wins are titled "Do first" and carry the one emphasis. */
export const T8_OPTIONS_FINAL = { ...T8_OPTIONS_MOVED, titles: { 'top-left': 'Do first' }, highlight: 'top-left' }

const recipe = (h, inputs, extra = {}) => h.call('execute_canvas_program', {
  goal: 'Effort vs impact 2x2',
  mode: 'commit',
  program: { version: 1, steps: [{ op: 'composeRecipe', recipe: 'matrix', inputs, ...extra }] },
})

const quadrant = (title, items) => ({
  type: 'stack',
  gap: 's',
  padding: 'm',
  fill: 'surface',
  children: [
    { type: 'text', role: 'heading', text: title },
    ...items.map(text => ({ type: 'text', role: 'body', text })),
  ],
})

const quadrantOf = (board, text) => {
  const id = textIds(board, text)[0]
  const box = board[board[id]?.parentId]
  const heading = Object.values(board).find(s => s.parentId === box?.id && board[s.id]?.meta?.role === 'heading')
    || Object.values(board).find(s => s.parentId === box?.id && /effort/i.test(contentOf(board, s.id)))
  return heading ? contentOf(board, heading.id) : null
}

/** The pre-recipe build: a hand-written composeLayout tree. */
export const composeLayoutBuild = {
  async run(h, ctx) {
    const built = await h.call('execute_canvas_program', {
      goal: 'Effort vs impact 2x2 for ten options',
      mode: 'commit',
      program: {
        version: 1,
        steps: [{
          op: 'composeLayout',
          format: 'square',
          layout: {
            type: 'stack',
            gap: 'm',
            children: [
              { type: 'text', role: 'label', text: 'Impact (up) vs effort (right)' },
              {
                type: 'grid',
                columns: 2,
                gap: 'm',
                children: [
                  quadrant('High impact, low effort', ['Search', 'Onboarding tips', 'Keyboard shortcuts']),
                  quadrant('High impact, high effort', ['Sync', 'Offline mode', 'Sharing']),
                  quadrant('Low impact, low effort', ['Themes', 'Emoji reactions']),
                  quadrant('Low impact, high effort', ['Plugins', 'Custom fonts']),
                ],
              },
            ],
          },
        }],
      },
    })
    ctx.names = built.result?.names || {}
  },
}

export const T8 = {
  id: 'T8',
  title: 'Effort vs impact 2x2',
  turns: [
    {
      ask: '10 options in quadrants, axes labelled',
      async run(h, ctx) {
        const built = await recipe(h, T8_OPTIONS)
        ctx.names = built.result?.names || {}
      },
      check(board) {
        const problems = []
        for (const q of ['High impact, low effort', 'High impact, high effort', 'Low impact, low effort', 'Low impact, high effort']) {
          if (!textIds(board, q).length) problems.push(`no quadrant "${q}"`)
        }
        if (!textIds(board, 'Impact (up)').length) problems.push('axes not labelled')
        return problems
      },
    },
    {
      ask: 'Offline mode becomes low effort; add Dark mode',
      prepare(board, ctx) {
        // The quadrant box is named after its heading when built.
        ctx.quickWins = ctx.names?.['High impact, low effort']
      },
      async run(h) {
        // A6 sorts items into quadrants: move one and add one by redoing the matrix.
        await recipe(h, T8_OPTIONS_MOVED, { replace: 'Effort vs impact' })
      },
      check(board, ctx) {
        const problems = []
        if (quadrantOf(board, 'Offline mode') !== 'High impact, low effort') problems.push(`Offline mode is in "${quadrantOf(board, 'Offline mode')}"`)
        const dark = textIds(board, 'Dark mode')[0]
        if (!dark) problems.push('no Dark mode')
        else if (!board[dark].parentId) problems.push('Dark mode landed outside the 2x2')
        if (ctx.quickWins && board[textIds(board, 'Offline mode')[0]]?.parentId !== ctx.quickWins) problems.push('Offline mode did not move into the box')
        return problems
      },
    },
    {
      ask: 'Title the quick wins "Do first" and make it stand out',
      prepare(board, ctx) {
        ctx.quickWins = ctx.names?.['High impact, low effort']
        ctx.quickWinsFill = board[ctx.quickWins]?.props?.background
      },
      async run(h) {
        await recipe(h, T8_OPTIONS_FINAL, { replace: 'Effort vs impact' })
      },
      check(board, ctx) {
        const problems = []
        const heading = textIds(board, 'Do first')[0]
        if (!heading) problems.push('quick wins not titled "Do first"')
        // It stands out by a new fill (any colour: a live model picks its
        // own) or by the emphasis mark: a brick edge and heading.
        const box = board[ctx.quickWins]
        const newFill = String(box?.props?.background ?? '').toUpperCase() !== String(ctx.quickWinsFill ?? '').toUpperCase()
        const marked = String(box?.props?.stroke ?? '').toUpperCase() === EMPHASIS && String(board[heading]?.props?.color ?? '').toUpperCase() === EMPHASIS
        if (!newFill && !marked) problems.push('quick wins box does not stand out')
        if (heading && board[heading].parentId !== ctx.quickWins) problems.push('"Do first" is not the quick wins heading')
        return problems
      },
    },
  ],
}
