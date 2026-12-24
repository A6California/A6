/**
 * What change_board learned from the Skills for Em audit, on the real board.
 *
 * How the board is opened and how Em's change list reaches it is in
 * helpers/emBoard.js. No model is called.
 */
import { test } from '@playwright/test'
import { expect, openBoard, readBoard, emChanges, planEmChanges, applyAsOneBatch, proofShot, stickyNote, card, frame, inFrame } from './helpers/emBoard.js'

test('An arrow is drawn the way Em asked: curved, bent at right angles or straight, solid or dashed', async ({ page }) => {
  await openBoard(page, [stickyNote('start', 'Start', 80, 80), stickyNote('check', 'Check', 480, 420), stickyNote('ship', 'Ship', 880, 80)])
  await emChanges(page, [
    { op: 'connect', from: 'start', to: 'check' },
    { op: 'connect', from: 'check', to: 'ship' },
  ])
  await proofShot(page, 'em-change-board-arrows-before.png')

  // New arrows are curved until Em says otherwise.
  const arrows = (await readBoard(page)).arrows()
  expect(arrows).toHaveLength(2)
  const [startToCheck, checkToShip] = arrows
  expect(startToCheck).toBeStyled({ routing: 'curved' })
  expect(checkToShip).toBeStyled({ routing: 'curved' })

  await emChanges(page, [
    { op: 'update', id: startToCheck.id, routing: 'elbow' },
    { op: 'update', id: checkToShip.id, routing: 'straight', arrowheadStart: 'arrow', dash: 'dashed' },
  ])
  const after = await readBoard(page)
  expect(after.shape(startToCheck.id)).toBeStyled({ routing: 'elbow' })
  // The board's own word for a straight arrow is "direct".
  expect(after.shape(checkToShip.id)).toBeStyled({ routing: 'direct', arrowheadStart: 'arrow', arrowheadEnd: 'arrow', dash: 'dashed' })
  await proofShot(page, 'em-change-board-arrows-after.png')
})

test('When Em tidies, edges line up exactly and a row reads in order', async ({ page }) => {
  const prices = [['Basic', 220], ['Team', 340], ['Business', 280], ['Enterprise', 400]]
  const steps = [['Plan', 120], ['Build', 260], ['Test', 180], ['Ship', 320]]
  const PRICES = ['p0', 'p1', 'p2', 'p3']
  const STEPS = ['s0', 's1', 's2', 's3']
  await openBoard(page, [
    // Price cards of different widths, ragged on both sides.
    ...prices.map(([text, w], i) => card(`p${i}`, text, [40, 160, 80, 300][i], 40 + i * 170, w, 140)),
    // Step cards of different heights, in a loose two-by-two.
    ...steps.map(([text, h], i) => card(`s${i}`, text, 760 + (i % 2) * 300, 40 + Math.floor(i / 2) * 360, 240, h)),
  ])
  await proofShot(page, 'em-change-board-align-before.png')

  await emChanges(page, [
    { op: 'align', ids: PRICES, align: 'right' },
    { op: 'arrange', ids: STEPS, layout: 'row', align: 'bottom', gap: 24 },
  ])
  const after = await readBoard(page)
  expect(after.shapes(PRICES)).toShareRightEdge()
  expect(after.shapes(STEPS)).toShareBottomEdge()
  expect(after.shapes(STEPS)).toRunLeftToRight()
  await proofShot(page, 'em-change-board-align-after.png')
})

test('A frame keeps its contents: notes moved in belong to it, and a new frame holds its own notes', async ({ page }) => {
  await openBoard(page, [
    frame('done', 'Done', 760, 40, { w: 300, h: 300 }),
    inFrame('done', stickyNote('shipped', 'Shipped', 792, 104)),
    stickyNote('alpha', 'Alpha', 40, 40), stickyNote('beta', 'Beta', 280, 40),
    stickyNote('gamma', 'Gamma', 40, 280), stickyNote('delta', 'Delta', 280, 280),
  ])
  await proofShot(page, 'em-change-board-frame-before.png')

  const change = await emChanges(page, [
    { op: 'move', ids: ['alpha', 'gamma'], into: 'done' },
    { op: 'create', type: 'frame', label: 'Risks', ref: 'risks' },
    { op: 'create', type: 'note', text: 'Launch slips', into: 'risks' },
    { op: 'create', type: 'note', text: 'Costs grow', into: 'risks' },
    { op: 'create', type: 'note', text: 'Scope creeps', into: 'risks' },
  ], { view: { x: 0, y: 0, w: 1600, h: 900 } })

  const after = await readBoard(page)
  // Done keeps its note and takes the two that moved in.
  const done = after.shape('done')
  for (const moved of after.shapes(['shipped', 'alpha', 'gamma'])) {
    expect(moved).toBelongTo(done)
    expect(moved).toSitInside(done)
  }
  // Risks is new and holds its three notes.
  const risks = after.shape(change.createdAs('risks').id)
  const riskNotes = after.insideFrame(risks)
  expect(riskNotes).toHaveLength(3)
  for (const riskNote of riskNotes) expect(riskNote).toSitInside(risks)
  // Beta and Delta stay where they were.
  expect(after.shape('beta')).toBeAt(280, 40)
  expect(after.shape('delta')).toBeAt(280, 280)
  await page.setViewportSize({ width: 2000, height: 1000 })
  await proofShot(page, 'em-change-board-frame-after.png')
})

test('A new item arrives at a size that fits its purpose: a document is not sticky-sized', async ({ page }) => {
  const changes = [
    { op: 'create', type: 'document', title: 'Offsite plan', text: '## Goals\n\n- Agree the roadmap\n- Meet the new team\n\n## Agenda\n\n1. Morning: review\n2. Afternoon: plan', x: 80, y: 80 },
    { op: 'create', type: 'frame', label: 'Ideas', x: 560, y: 80 },
    { op: 'create', type: 'rectangle', label: 'Owner', x: 560, y: 480 },
  ]
  const forScale = stickyNote('ref', 'A sticky, for scale', 1120, 80)

  // Before: the same creates without the planned size, as change_board sent them.
  await openBoard(page, [forScale])
  const withoutSizes = await planEmChanges(page, changes)
  // Only the creates carry a size; a layout step that spaces the new items has none.
  for (const op of withoutSizes.operations) {
    if (!op.params?.config) continue
    delete op.params.config.w
    delete op.params.config.h
  }
  await applyAsOneBatch(page, withoutSizes.operations)
  const [crampedDocument] = (await readBoard(page)).ofType('document')
  expect(crampedDocument.w).toBeLessThan(300)
  await proofShot(page, 'em-change-board-doc-size-before.png')

  await openBoard(page, [forScale])
  await emChanges(page, changes)
  const after = await readBoard(page)
  // A-paper sizes (noteSizeDefaults.js PAPER, since 6 Dec): a document is an A4 page, a frame A2 landscape.
  expect(after.ofType('document')[0]).toHaveSize(680, 960)
  expect(after.ofType('frame')[0]).toHaveSize(1920, 1360)
  // The board stores a rectangle as a "primitive".
  expect(after.ofType('primitive')[0]).toHaveSize(160, 100)
  await proofShot(page, 'em-change-board-doc-size-after.png')
})

test('Frames Em arranges take their notes along', async ({ page }) => {
  const topics = [['animals', 'Animals', ['Otter', 'Heron']], ['fruit', 'Fruit', ['Mango', 'Plum']], ['tools', 'Tools', ['Hammer', 'Chisel']]]
  // Three frames side by side, two notes in each.
  await openBoard(page, topics.flatMap(([id, label, words], i) => [
    frame(id, label, 40 + i * 520, 40),
    ...words.map((word, j) => inFrame(id, stickyNote(`${id}-${j}`, word, 40 + i * 520 + 24 + j * 224, 100))),
  ]))
  await proofShot(page, 'em-change-board-frames-carry-before.png')

  await emChanges(page, [{ op: 'arrange', ids: ['animals', 'fruit', 'tools'], layout: 'column', gap: 40 }])
  const after = await readBoard(page)
  expect(after.shape('fruit')).toBeBelow(after.shape('animals'))
  for (const [id] of topics) {
    for (const carried of after.shapes([`${id}-0`, `${id}-1`])) expect(carried).toSitInside(after.shape(id))
  }
  await proofShot(page, 'em-change-board-frames-carry-after.png')
})

test('An arrow stays joined and keeps its look when Em moves what it joins', async ({ page }) => {
  await openBoard(page, [stickyNote('brief', 'Brief', 80, 80), stickyNote('draft', 'Draft', 480, 80), stickyNote('aside', 'Aside', 80, 480)])
  await emChanges(page, [{ op: 'connect', from: 'brief', to: 'draft', routing: 'elbow', dash: 'dashed' }])
  const [arrow] = (await readBoard(page)).arrows()
  await proofShot(page, 'em-change-board-arrow-follows-before.png')

  await emChanges(page, [{ op: 'move', ids: ['draft'], x: 700, y: 480 }])

  const after = await readBoard(page)
  const moved = after.shape(arrow.id)
  expect(after.shape('draft')).toBeAt(700, 480)
  expect(moved).toConnect(after.shape('brief'), after.shape('draft'))
  expect(moved).toBeStyled({ routing: 'elbow', dash: 'dashed' })
  await proofShot(page, 'em-change-board-arrow-follows-after.png')
})
