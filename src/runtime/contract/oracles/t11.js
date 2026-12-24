/**
 * T11 customer journey (benchmark run 7). See t7.js for the shape. Each turn
 * is one layout recipe call (composeRecipe journey): five stages, then Share
 * inserted between Cook and Reorder, then the focus on First box with its
 * tag and one opportunity under its pain point.
 */

import { EMPHASIS } from '../../../canvas-engine/layout/boardTokens.js'
import { contentOf, textIds } from './helpers.js'

const stage = (label, does, feels, pain) => ({ label, cells: { Does: does, Feels: feels, 'Pain point': pain } })
const DISCOVER = stage('Discover', 'Sees a friend\'s post and a 50%-off first box ad, browses the menu', 'Curious, but unsure it is worth the price', 'Hard to see what it costs after the intro discount ends')
const SIGN_UP = stage('Sign up', 'Picks plan size, diet and delivery day, then enters a card', 'Hopeful, a bit overwhelmed by choices', 'Long form and too many plan options before seeing any meals')
const FIRST_BOX = stage('First box', 'Box arrives; unpacks the ingredients and works out what goes where', 'Excited, then anxious about freshness and waste', 'Box lands while they are at work; unclear what to refrigerate first')
const COOK = stage('Cook', 'Follows the recipe card for the first meal on a weeknight', 'Proud when it works, stressed by timing', '"30 minutes" takes 50, with prep steps hidden on the back')
const SHARE = stage('Share', 'Posts a photo of the meal or tells a friend', 'Proud, wants a little credit for cooking', 'Referral link is buried in account settings')
const REORDER = stage('Reorder', 'Decides to keep, skip or pause next week and picks meals', 'Weighing value against effort', 'Misses the cut-off and gets a box they did not want')

const BASE = {
  title: 'First-time meal-kit customer journey',
  subtitle: 'From first ad to second order: what they do, feel, and where it breaks',
  lanes: ['Does', 'Feels', 'Pain point'],
}
/** Turn 1: five stages, three lanes. */
export const T11_JOURNEY = { ...BASE, stages: [DISCOVER, SIGN_UP, FIRST_BOX, COOK, REORDER] }
/** Turn 2: Share between Cook and Reorder, the same three lanes. */
export const T11_JOURNEY_SHARE = { stages: [DISCOVER, SIGN_UP, FIRST_BOX, COOK, SHARE, REORDER] }
/** Turn 3: First box is the focus, tagged, with one opportunity under its pain point. */
export const T11_JOURNEY_FINAL = {
  ...BASE,
  stages: [DISCOVER, SIGN_UP, { ...FIRST_BOX, focus: true, tag: 'Biggest drop-off' }, COOK, SHARE, REORDER],
  opportunities: { 'First box': 'Text a 2-minute setup video the day it arrives' },
}

const recipe = (h, inputs, extra = {}) => h.call('execute_canvas_program', {
  goal: 'Customer journey map',
  mode: 'commit',
  program: { version: 1, steps: [{ op: 'composeRecipe', recipe: 'journey', inputs, ...extra }] },
})

const byName = (board, name) => Object.values(board).find(s => s.meta?.name === name)
const headers = board => Object.values(board)
  .filter(s => s.type === 'text' && /^stage:[^:]+:head:text$/.test(s.meta?.key || ''))
  .sort((a, b) => a.x - b.x)
  .map(s => contentOf(board, s.id))

export const T11 = {
  id: 'T11',
  title: 'Customer journey',
  turns: [
    {
      ask: 'Five stages; what they do, feel, and one pain point each',
      async run(h, ctx) {
        const built = await recipe(h, T11_JOURNEY)
        ctx.names = built.result?.names || {}
      },
      check(board) {
        const problems = []
        const want = ['1 Discover', '2 Sign up', '3 First box', '4 Cook', '5 Reorder']
        if (headers(board).join('|') !== want.join('|')) problems.push(`stage headers read ${headers(board).join(', ')}`)
        for (const lane of ['Does', 'Feels', 'Pain point']) if (!textIds(board, lane, { exact: true }).length) problems.push(`no "${lane}" row label`)
        if (Object.values(board).filter(s => s.type === 'arrow').length !== 4) problems.push('not four arrows between the stages')
        return problems
      },
    },
    {
      ask: 'Add Share between Cook and Reorder, same three rows',
      prepare(board, ctx) {
        ctx.reorder = byName(board, 'Stage 5 · Reorder')?.id
      },
      async run(h) {
        await recipe(h, T11_JOURNEY_SHARE, { replace: BASE.title })
      },
      check(board, ctx) {
        const problems = []
        const want = ['1 Discover', '2 Sign up', '3 First box', '4 Cook', '5 Share', '6 Reorder']
        if (headers(board).join('|') !== want.join('|')) problems.push(`stage headers read ${headers(board).join(', ')}`)
        if (ctx.reorder && byName(board, 'Stage 6 · Reorder')?.id !== ctx.reorder) problems.push('Reorder did not keep its id')
        for (const lane of ['Does', 'Feels', 'Pain point']) if (!byName(board, `${lane} · Share`)) problems.push(`Share has no ${lane} cell`)
        if (Object.values(board).filter(s => s.type === 'arrow').length !== 5) problems.push('not five arrows between the stages')
        return problems
      },
    },
    {
      ask: 'First box is the biggest drop-off: make it stand out, add one opportunity',
      async run(h) {
        await recipe(h, T11_JOURNEY_FINAL, { replace: BASE.title })
      },
      check(board) {
        const problems = []
        const column = byName(board, 'Stage 3 · First box')
        if (String(column?.props?.stroke || '').toUpperCase() !== EMPHASIS) problems.push('First box has no brick outline')
        if (!textIds(board, 'Biggest drop-off').length) problems.push('no "Biggest drop-off" tag')
        const opportunity = byName(board, 'Opportunity · First box')
        if (!opportunity || !textIds(board, 'Text a 2-minute setup video').some(id => board[id].parentId === opportunity.id)) problems.push('no opportunity under First box')
        const pain = byName(board, 'Pain point · First box')
        if (opportunity && pain && !(opportunity.y > pain.y)) problems.push('the opportunity is not under the pain point')
        const marked = Object.values(board).filter(s => String(s.props?.stroke || '').toUpperCase() === EMPHASIS)
        if (marked.length !== 1) problems.push(`${marked.length} parts carry the brick outline`)
        return problems
      },
    },
  ],
}
