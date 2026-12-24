/**
 * T10 login wireframe (benchmark run 5). See t7.js for the shape. Since
 * A6-587 each turn is one layout recipe call (composeRecipe screens);
 * `composeLayoutBuild` keeps the earlier hand-written tree.
 */

import { resolveArrowEndpoints } from '../../../canvas-engine/utils/connectorGeometry.js'
import { findByText, inside, sceneShapes, textIds } from './helpers.js'

const field = text => ({ type: 'stack', padding: 's', fill: 'surface', children: [{ type: 'text', role: 'body', text }] })
const button = text => ({ type: 'stack', padding: 's', fill: 'ink', align: 'center', children: [{ type: 'text', role: 'label', text }] })

const FORM = [
  { field: 'Email', hint: 'you@example.com' },
  { field: 'Password', secure: true },
  { button: 'Log in', primary: true },
  { link: 'Forgot password?' },
]
const SOCIAL = [{ button: 'Continue with Apple' }, { button: 'Continue with Google' }, { divider: 'or' }]
/** The login screen as the benchmark first asks for it. */
export const T10_LOGIN = { title: 'Login flow', screens: [{ name: 'Log in', title: 'Log in', parts: FORM }] }
/** After turn 2: Apple and Google above the form, an "or" divider between. */
export const T10_LOGIN_SOCIAL = { title: 'Login flow', screens: [{ name: 'Log in', title: 'Log in', parts: [...SOCIAL, ...FORM] }] }
/** After turn 3: a Forgot password screen beside it, the link pointing at it. */
export const T10_SCREENS_FINAL = {
  title: 'Login flow',
  screens: [
    { name: 'Log in', title: 'Log in', parts: [...SOCIAL, ...FORM.slice(0, 3), { link: 'Forgot password?', to: 'Forgot password' }] },
    { name: 'Forgot password', title: 'Reset password', parts: [{ field: 'Email', hint: 'you@example.com' }, { button: 'Send reset link', primary: true }] },
  ],
}

const recipe = (h, inputs, extra = {}) => h.call('execute_canvas_program', {
  goal: 'Phone login wireframe',
  mode: 'commit',
  program: { version: 1, steps: [{ op: 'composeRecipe', recipe: 'screens', inputs, ...extra }] },
})

const indexOfText = (board, text) => {
  const id = textIds(board, text, { exact: true })[0]
  const box = board[board[id]?.parentId]
  const leaf = box && board[box.parentId] ? box : board[id]
  return leaf ? { id: leaf.id, y: leaf.y } : null
}

/** The pre-recipe build: a hand-written composeLayout tree. */
export const composeLayoutBuild = {
  async run(h, ctx) {
    const built = await h.call('execute_canvas_program', {
      goal: 'Phone login wireframe',
      mode: 'commit',
      program: {
        version: 1,
        steps: [{
          op: 'composeLayout',
          format: 'story',
          layout: {
            type: 'stack',
            gap: 'm',
            padding: 'l',
            children: [
              { type: 'text', role: 'title', text: 'Log in' },
              field('Email'),
              field('Password'),
              button('Log in'),
              { type: 'text', role: 'caption', text: 'Forgot password?' },
            ],
          },
        }],
      },
    })
    ctx.names = built.result?.names || {}
  },
}

export const T10 = {
  id: 'T10',
  title: 'Login wireframe',
  turns: [
    {
      ask: 'Phone login: email, password, Log in, Forgot password link',
      async run(h, ctx) {
        const built = await recipe(h, T10_LOGIN)
        ctx.names = built.result?.names || {}
      },
      check(board) {
        const problems = []
        for (const t of ['Email', 'Password', 'Forgot password?']) if (!textIds(board, t).length) problems.push(`no ${t}`)
        return problems
      },
    },
    {
      ask: 'Apple and Google buttons above the form, "or" divider',
      prepare(board, ctx) {
        ctx.page = Object.values(ctx.names || {}).find(id => id.endsWith('-page'))
        // The login screen itself: the recipe names it; a hand-built page is the page.
        ctx.login = ctx.names?.['Log in'] || ctx.page
      },
      async run(h, ctx) {
        // The parts go above the form in the order given, in one redo.
        await recipe(h, T10_LOGIN_SOCIAL, { replace: ctx.page })
      },
      check(board) {
        const problems = []
        const email = indexOfText(board, 'Email')
        for (const t of ['Continue with Apple', 'Continue with Google', 'or']) {
          const at = indexOfText(board, t)
          if (!at) problems.push(`no "${t}"`)
          else if (!(at.y < email.y)) problems.push(`"${t}" is not above the form`)
        }
        const ys = ['Continue with Apple', 'Continue with Google', 'or'].map(t => indexOfText(board, t)?.y ?? NaN)
        if (!(ys[0] < ys[1] && ys[1] < ys[2])) problems.push('Apple, Google and "or" are out of order')
        return problems
      },
    },
    {
      ask: 'A Forgot password screen beside it, arrow from the link',
      async run(h, ctx) {
        // The second screen joins the set beside the first; the link's `to`
        // draws the arrow to it, bound at both ends.
        const made = await recipe(h, T10_SCREENS_FINAL, { replace: ctx.page })
        ctx.resetPage = made.result?.names?.['Forgot password']
      },
      prepare(board, ctx) {
        ctx.pagesBefore = new Set(Object.values(board).filter(s => s.type === 'frame' && !s.parentId).map(s => s.id))
      },
      check(board, ctx) {
        const problems = []
        // A live model's new screen is the new top-level frame.
        ctx.resetPage ||= Object.values(board).find(s => s.type === 'frame' && !s.parentId && !ctx.pagesBefore?.has(s.id))?.id
        const page = board[ctx.resetPage]
        const login = board[ctx.login] || board[ctx.page]
        if (!page) return ['no reset screen']
        if (login && !(page.x >= login.x + login.w)) problems.push('reset screen is not beside the login screen')
        const arrow = Object.values(board).find(s => s.type === 'arrow')
        if (!arrow) return [...problems, 'no arrow']
        const end = arrow.props?.endBinding?.shapeId || arrow.props?.end?.boundShapeId
        if (end !== ctx.resetPage) problems.push('arrow is not bound to the reset screen')
        // Where the arrow is drawn, not where its binding says it goes.
        // The arrowhead stops a small gap (8px) outside the edge it points at,
        // so the drawn end counts when it is within that gap of the screen.
        const { end: drawnEnd } = resolveArrowEndpoints(arrow, board)
        if (!inside({ x: drawnEnd.x, y: drawnEnd.y, w: 0, h: 0 }, page, 12)) {
          problems.push(`arrow end is drawn at ${Math.round(drawnEnd.x)},${Math.round(drawnEnd.y)}, off the reset screen`)
        }
        return problems
      },
    },
  ],
}
