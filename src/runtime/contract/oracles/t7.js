/**
 * T7 trip timeline (benchmark run 5). Three scripted turns, and the shortest
 * call sequence the contract allows today for each. A turn's `check` lists
 * what is wrong with the board after it; an empty list means the turn landed.
 *
 * Since A6-587 the build is one layout recipe call (composeRecipe timeline);
 * `composeLayoutBuild` keeps the earlier hand-written tree for the tests of
 * that path (contract.scene.test.js).
 */

import { contentOf, textIds } from './helpers.js'

const day = (n, items) => ({
  type: 'stack',
  gap: 's',
  children: [
    { type: 'text', role: 'heading', text: `Day ${n}` },
    ...items.map(item => (item.travel
      ? { type: 'stack', padding: 's', fill: 'surface', children: [{ type: 'text', role: 'label', text: `Travel: ${item.travel}` }] }
      : { type: 'text', role: 'body', text: item })),
  ],
})

const LEGS = ['Travel: Fly Oslo to Bergen', 'Travel: Train Bergen to Oslo']

const leg = text => ({ text, tag: 'travel' })
/** The trip as the benchmark asks for it, for the recipe (and the lint and proof). */
export const T7_TRIP = {
  title: 'Five days in Norway',
  tags: { travel: 'blue' },
  steps: [
    { label: 'Day 1', items: [leg('Fly Oslo to Bergen'), 'Check in at the harbour hotel'] },
    { label: 'Day 2', items: ['Fløyen funicular', 'Fish market lunch'] },
    { label: 'Day 3', items: ['Bryggen walk', 'KODE art museums'] },
    { label: 'Day 4', items: ['Fjord cruise', 'Dinner at Lysverket'] },
    { label: 'Day 5', items: [leg('Train Bergen to Oslo')] },
  ],
}
/** After turn 3: cruise and walk swapped, legs in a louder colour, rain jackets on day 1. */
export const T7_TRIP_FINAL = {
  ...T7_TRIP,
  tags: { travel: 'orange' },
  steps: [
    { label: 'Day 1', items: [leg('Fly Oslo to Bergen'), 'Check in at the harbour hotel', 'Pack rain jackets'] },
    { label: 'Day 2', items: ['Fløyen funicular', 'Fish market lunch'] },
    { label: 'Day 3', items: ['Fjord cruise', 'KODE art museums'] },
    { label: 'Day 4', items: ['Bryggen walk', 'Dinner at Lysverket'] },
    { label: 'Day 5', items: [leg('Train Bergen to Oslo')] },
  ],
}

const recipe = (h, inputs, extra = {}) => h.call('execute_canvas_program', {
  goal: 'Five-day Norway trip timeline',
  mode: 'commit',
  program: { version: 1, steps: [{ op: 'composeRecipe', recipe: 'timeline', inputs, ...extra }] },
})

/** The pre-recipe build: a hand-written composeLayout tree. */
export const composeLayoutBuild = {
  async run(h, ctx) {
    const built = await h.call('execute_canvas_program', {
      goal: 'Five-day Bergen trip timeline',
      mode: 'commit',
      program: {
        version: 1,
        steps: [{
          op: 'composeLayout',
          format: 'slide',
          layout: {
            type: 'row',
            gap: 'm',
            children: [
              day(1, [{ travel: 'Fly Oslo to Bergen' }, 'Check in at the harbour hotel']),
              day(2, ['Fløyen funicular', 'Fish market lunch']),
              day(3, ['Bryggen walk', 'KODE art museums']),
              day(4, ['Fjord cruise', 'Dinner at Lysverket']),
              day(5, [{ travel: 'Train Bergen to Oslo' }]),
            ],
          },
        }],
      },
    })
    // The build says what it named each part (A6-585 phase 3).
    ctx.names = built.result?.names || {}
  },
}

export const T7 = {
  id: 'T7',
  title: 'Trip timeline',
  turns: [
    {
      ask: '5 days left to right, travel legs marked',
      async run(h, ctx) {
        const built = await recipe(h, T7_TRIP)
        // The build says what it named each part (A6-585 phase 3).
        ctx.names = built.result?.names || {}
      },
      check(board) {
        const problems = []
        for (let n = 1; n <= 5; n += 1) if (!textIds(board, `Day ${n}`).length) problems.push(`no Day ${n}`)
        if (textIds(board, 'Travel:').length !== 2) problems.push('travel legs not marked')
        return problems
      },
    },
    {
      ask: 'Swap the fjord cruise (to day 3) and the Bryggen walk (to day 4)',
      async run(h) {
        // Short text is found by what it says, and every name in one call is
        // read before anything changes, so the swap is one call.
        await h.call('change_board', { changes: [
          { op: 'update', id: 'Fjord cruise', text: 'Bryggen walk' },
          { op: 'update', id: 'Bryggen walk', text: 'Fjord cruise' },
        ] })
      },
      check(board) {
        const problems = []
        const dayOf = (text) => {
          const id = textIds(board, text)[0]
          const box = board[board[id]?.parentId]
          const heading = Object.values(board).find(s => s.parentId === box?.id && /^Day \d/.test(contentOf(board, s.id)))
          return heading ? contentOf(board, heading.id) : null
        }
        if (dayOf('Fjord cruise') !== 'Day 3') problems.push(`fjord cruise is on ${dayOf('Fjord cruise')}`)
        if (dayOf('Bryggen walk') !== 'Day 4') problems.push(`Bryggen walk is on ${dayOf('Bryggen walk')}`)
        return problems
      },
    },
    {
      ask: 'Make travel legs stand out; add "Pack rain jackets" under day 1',
      // What the check needs, read before the turn (shared with live runs).
      prepare(board, ctx) {
        // Boxes are named by their first line when built.
        ctx.legBoxes = LEGS.map(name => ctx.names?.[name]).filter(Boolean)
        ctx.legFills = ctx.legBoxes.map(id => board[id]?.props?.background)
        ctx.day1 = ctx.names?.['Day 1']
      },
      async run(h) {
        // One redo of the recipe with the new inputs: the legs take a louder
        // tag colour, day 1 gains an item, and every part keeps its id.
        await recipe(h, T7_TRIP_FINAL, { replace: 'Five days in Norway' })
      },
      check(board, ctx) {
        const problems = []
        if ((ctx.legBoxes || []).length !== 2) problems.push('travel boxes not named')
        // Any new colour counts: a live model picks its own.
        for (const [i, id] of (ctx.legBoxes || []).entries()) {
          if (String(board[id]?.props?.background ?? '').toUpperCase() === String(ctx.legFills[i] ?? '').toUpperCase()) problems.push(`travel box ${id} did not change colour`)
        }
        const jackets = textIds(board, 'Pack rain jackets')[0]
        if (!jackets) problems.push('no rain jackets item')
        else if (board[jackets].parentId !== ctx.day1) problems.push('rain jackets landed outside day 1')
        return problems
      },
    },
  ],
}
