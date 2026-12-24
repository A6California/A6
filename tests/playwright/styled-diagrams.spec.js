import { mkdirSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { compileCanvasProgram } from '../../server/agent-v2/canvas-program/compile.js'
import { normalizeStyleCard } from '../../server/agent-v2/style/styleCard.js'
import quietEditorial from '../../server/agent-v2/style/fixtures/quiet-editorial.json' with { type: 'json' }
import pastelDoodle from '../../server/agent-v2/style/fixtures/pastel-doodle.json' with { type: 'json' }
import pocketPoster from '../../server/agent-v2/style/fixtures/pocket-poster.json' with { type: 'json' }
import mintInvitation from '../../server/agent-v2/style/fixtures/mint-invitation.json' with { type: 'json' }

/**
 * Styled diagram proof: Mermaid text in a page block becomes native boxes and
 * bound connectors in a saved style, through the same compile and batch path
 * Em's execute_canvas_program uses. Shots land in test-results/styled-diagrams.
 */

const OUT = 'test-results/styled-diagrams'

let page

test.beforeAll(async ({ browser }) => {
  mkdirSync(OUT, { recursive: true })
  page = await browser.newPage({ viewport: { width: 1600, height: 1300 } })
  await page.goto('/canvas-bench')
  await page.waitForSelector('.nce-root', { timeout: 20_000 })
})

test.afterAll(async () => {
  await page?.close()
})

async function drawStyled(card, step) {
  const normalized = normalizeStyleCard(card)
  const compiled = compileCanvasProgram({
    program: { version: 1, steps: [{ op: 'composeStyledPages', styleId: normalized.id, origin: { x: 6000, y: 6000 }, ...step }] },
    styleCards: { [normalized.id]: normalized },
  })
  expect(compiled.errors).toEqual([])
  await page.evaluate(() => window.__resetCanvas?.())
  await page.waitForTimeout(200)
  const result = await page.evaluate((batch) => window.__executeEmAction('batch', { batch }), { id: compiled.transactionId, operations: compiled.operations })
  expect(result.errors || []).toEqual([])
  expect(result.applied).toBe(compiled.operations.length)
  const frameIds = compiled.plannedAnchors.map(anchor => anchor.frameId)
  await page.evaluate((ids) => window.__canvasStore?.().zoomToShapes?.(ids), frameIds)
  await page.waitForTimeout(500)
  return { compiled, result }
}

/** One close shot per page, for side-by-side proof against the references. */
async function shotPages(compiled, name) {
  const frames = compiled.plannedAnchors.map(anchor => anchor.frameId)
  for (const [i, id] of frames.entries()) {
    await page.evaluate((ids) => window.__canvasStore?.().zoomToShapes?.(ids), [id])
    await page.waitForTimeout(400)
    const box = await page.locator(`.nce-root [data-id="${id}"]`).first().boundingBox()
    await page.screenshot({ path: `${OUT}/${name}-page-${i + 1}.png`, clip: box })
  }
}

const HOW = (items) => ({ type: 'list', label: 'How to use it', items })

const QUIET_PAGES = [
  {
    blocks: [
      { type: 'title', text: 'Catch the Loop' },
      { type: 'diagram', mermaid: 'flowchart LR\n  t[Thought] --> f[Fear] --> d[Delay] --> m[More thought]\n  m --> t' },
      { type: 'lede', text: 'Overthinking usually is not analysis.\nIt is avoidance wearing a smart outfit.' },
      { type: 'emphasis', text: 'Name the real thing you are avoiding.' },
      HOW(['Ask: what decision am I actually avoiding?', 'Write the next physical action.', 'If action exists, stop thinking and do that.']),
    ],
  },
  {
    blocks: [
      { type: 'title', text: 'Shrink the Decision' },
      { type: 'diagram', kind: 'tree', mermaid: 'flowchart TD\n  big[Big decision]:::focus --> today[Today] & week[This week] & next[Next step]' },
      { type: 'lede', text: 'You do not need a perfect life plan.\nYou need the smallest clear choice in front of you.' },
      HOW(['Ask: what is the smallest version of this choice?', 'Choose the reversible option first.', 'Decide for today, not forever.']),
    ],
  },
  {
    blocks: [
      { type: 'title', text: 'Master the Fundamentals' },
      { type: 'diagram', kind: 'pyramid', mermaid: 'flowchart TD\n  a[Top<br>Advanced tricks] --> b[Middle<br>Key patterns] --> c[Base<br>Core principles]' },
      { type: 'lede', text: 'Most people rush to advanced tactics.\nThe fastest learners build from the base first.' },
      HOW(['Identify the few moves that create most results.', 'Drill them until they feel automatic.', 'Fix weak foundations before chasing complexity.']),
    ],
  },
  {
    blocks: [
      { type: 'title', text: 'Practice Deliberately' },
      { type: 'diagram', kind: 'steps', mermaid: 'flowchart LR\n  c[Comfort zone<br>Easy. No growth.] --> s[Stretch zone<br>Where growth happens] --> p[Panic zone<br>Unsustainable]' },
      { type: 'lede', text: 'Improvement comes from focused reps,\nnot mindless repetition.' },
      HOW(['Pick one tiny skill to improve each session.', 'Slow it down and correct mistakes in real time.', 'Track one measurable standard.']),
    ],
  },
]

test('quiet editorial: flow with a loop, tree, pyramid and steps, as editable shapes', async () => {
  const { compiled } = await drawStyled(quietEditorial, {
    format: 'postcard',
    footer: 'Success Theory',
    tagline: 'The tribe of ambition',
    columns: 4,
    idPrefix: 'dia-quiet',
    pages: QUIET_PAGES,
  })
  // Every connector is bound to two nodes drawn in the same batch.
  const state = await page.evaluate(() => {
    const shapes = Object.values(window.__canvasStore().shapes)
    const arrows = shapes.filter(s => s.type === 'arrow' && s.meta?.source === 'layout:compose-page')
    const ids = new Set(shapes.map(s => s.id))
    return {
      arrows: arrows.length,
      bound: arrows.filter(a => ids.has(a.props.startBinding?.shapeId) && ids.has(a.props.endBinding?.shapeId)).length,
      nodes: shapes.filter(s => s.meta?.role?.startsWith('diagram-node')).map(s => ({ label: s.props.label, family: s.props.labelFontFamily })),
    }
  })
  expect(state.arrows).toBeGreaterThanOrEqual(7)
  expect(state.bound).toBe(state.arrows)
  expect(state.nodes.every(n => n.family === 'mono')).toBe(true)
  expect(compiled.warnings.filter(w => /overflow/i.test(w))).toEqual([])
  await page.locator('.nce-root').screenshot({ path: `${OUT}/quiet-editorial-diagrams.png` })
  await shotPages(compiled, 'quiet-editorial')
})

test('moving a node keeps its connectors attached', async () => {
  const before = await page.evaluate(() => {
    const store = window.__canvasStore()
    const node = Object.values(store.shapes).find(s => s.meta?.role === 'diagram-node-focus')
    const arrow = Object.values(store.shapes).find(s => s.type === 'arrow' && s.props.startBinding?.shapeId === node.id)
    store.updateShape(node.id, { x: node.x + 60 })
    return { nodeId: node.id, arrowId: arrow.id }
  })
  const after = await page.evaluate(({ arrowId }) => window.__canvasStore().shapes[arrowId].props.startBinding.shapeId, before)
  expect(after).toBe(before.nodeId)
})

test('pastel doodle: pastel boxes in a row with dashed curved loops and captions', async () => {
  const { compiled } = await drawStyled(pastelDoodle, {
    format: 'postcard',
    idPrefix: 'dia-pastel',
    pages: [{
      blocks: [
        { type: 'title', text: 'Design Thinking' },
        { type: 'lede', text: 'A framework for moving from product mindset to user-centric mindset.' },
        { type: 'diagram', mermaid: 'flowchart LR\n  e[Empathize] --> d[Define] --> i[Ideate] --> p[Prototype] --> t[Test]\n  t -- Learn more about users --> e\n  p -- Test to form new insights --> d' },
        { type: 'emphasis', text: 'Reveals insights and refines the problem.' },
      ],
    }, {
      blocks: [
        { type: 'title', text: 'The Habit Loop' },
        { type: 'diagram', kind: 'cycle', mermaid: 'flowchart TD\n  c[Cue] --> r[Craving] --> a[Response] --> w[Reward] --> c' },
        { type: 'lede', text: 'Change the cue and the loop changes with it.' },
      ],
    }],
  })
  await page.locator('.nce-root').screenshot({ path: `${OUT}/pastel-doodle-diagrams.png` })
  await shotPages(compiled, 'pastel-doodle')
})

test('pocket poster and mint invitation: timeline, hub and layers follow each card', async () => {
  const pocket = await drawStyled(pocketPoster, {
    format: 'postcard',
    footer: 'Pocket Guide',
    tagline: 'Fifteen hard-won principles',
    idPrefix: 'dia-pocket',
    pages: [{
      blocks: [
        { type: 'eyebrow', text: 'Principle 04' },
        { type: 'title', text: 'Ship in Small Steps' },
        { type: 'diagram', kind: 'timeline', mermaid: 'flowchart LR\n  a[Sketch] --> b[Prototype] --> c[Test] --> d[Ship] --> e[Learn]' },
        { type: 'lede', text: 'Each step is small enough to undo. That is what makes it fast.' },
      ],
    }, {
      blocks: [
        { type: 'eyebrow', text: 'Principle 05' },
        { type: 'title', text: 'Everything Touches the User' },
        { type: 'diagram', mermaid: 'flowchart TD\n  u((User)) --- a[Copy] & b[Speed] & c[Support] & d[Price] & e[Look]' },
      ],
    }],
  })
  await page.locator('.nce-root').screenshot({ path: `${OUT}/pocket-poster-diagrams.png` })
  await shotPages(pocket.compiled, 'pocket-poster')

  const mint = await drawStyled(mintInvitation, {
    format: 'postcard',
    idPrefix: 'dia-mint',
    pages: [{
      blocks: [
        { type: 'eyebrow', text: 'Invitation' },
        { type: 'title', text: 'An afternoon at the shop' },
        { type: 'diagram', kind: 'layers', mermaid: 'flowchart TD\n  a[Arrive · 14:00] --> b[Wine and a tour · 15:00] --> c[Shopping · 16:00] --> d[Close · 17:00]' },
        { type: 'lede', text: 'Drop by for a glass of wine and some good conversation.' },
      ],
    }],
  })
  await page.locator('.nce-root').screenshot({ path: `${OUT}/mint-invitation-diagrams.png` })
  await shotPages(mint.compiled, 'mint-invitation')
})

test('comparison, spectrum, tension and icons in boxes', async () => {
  const quiet = await drawStyled(quietEditorial, {
    format: 'postcard',
    footer: 'Success Theory',
    tagline: 'The tribe of ambition',
    idPrefix: 'dia-kinds-quiet',
    pages: [{
      blocks: [
        { type: 'title', text: 'Use It Under Real Conditions' },
        { type: 'diagram', kind: 'comparison', mermaid: 'flowchart LR\n  subgraph Practice [Practice]\n    p1[Calm room] --> p2[Known answers]\n  end\n  subgraph Real [Real conditions]\n    r1[Noise and stakes] --> r2[New questions]\n  end\n  Practice --> Real' },
        { type: 'lede', text: 'Skill you only use in a quiet room\nis not skill yet.' },
        HOW(['Rehearse with a clock running.', 'Practise in front of one person.', 'Change one condition each time.']),
      ],
    }, {
      blocks: [
        { type: 'title', text: 'Find the Balance' },
        { type: 'diagram', kind: 'tension', mermaid: 'flowchart LR\n  a[Speed] <--> b[Quality]\n  c[Judgment]' },
        { type: 'lede', text: 'Push one too far and the other drops.\nThe skill is in the middle.' },
        HOW(['Name what you are trading.', 'Decide which side wins today.', 'Revisit when stakes change.']),
      ],
    }],
  })
  await shotPages(quiet.compiled, 'kinds-quiet')

  const pastel = await drawStyled(pastelDoodle, {
    format: 'postcard',
    idPrefix: 'dia-kinds-pastel',
    pages: [{
      blocks: [
        { type: 'title', text: 'How a Team Ships' },
        { type: 'diagram', mermaid: 'flowchart LR\n  a[fa:fa-lightbulb Idea] --> b[fa:fa-pencil Sketch] --> c[fa:fa-users Review] --> d[fa:fa-rocket Launch]' },
        { type: 'lede', text: 'Every idea meets people before it meets the world.' },
      ],
    }, {
      blocks: [
        { type: 'title', text: 'Where Are You?' },
        { type: 'diagram', kind: 'spectrum', mermaid: 'flowchart LR\n  a[Novice] --> b[Learner] --> c[Competent] --> d[Expert]' },
        { type: 'lede', text: 'Most of the gain is in the middle of the band.' },
      ],
    }],
  })
  await shotPages(pastel.compiled, 'kinds-pastel')
  const icons = await page.evaluate(() => document.querySelectorAll('.nce-primitive__label-icon').length)
  expect(icons).toBe(4)
})
