/**
 * Em asks before deleting three or more of your items.
 *
 * One or two deletes go ahead: undo covers them. At three, the change waits
 * for your answer and nothing on the board changes until you give it. Apply
 * lets it through; Cancel leaves everything as it was and Em is told so.
 *
 * What is real here: the change tool, the rule that decides when to ask
 * (src/runtime/bulk-approval.js) and the board. What stands in: the person's
 * answer is given the way the Apply and Cancel buttons give it, without the
 * card being clicked. The card itself is shown and clicked in
 * muse-task-checklist.spec.js. No model is called.
 */
import { test } from '@playwright/test'
import { expect, openBoard, readBoard, undoOnce, stickyNote, proofShot } from './helpers/emBoard.js'
import { handler as changeBoardTool } from '../../server/agent-v2/tools/changeBoard.js'
import { resolveApproval, withBulkApproval } from '../../src/runtime/bulk-approval.js'

const fourNotes = () => [
  stickyNote('idea-1', 'Ship onboarding', 80, 80),
  stickyNote('idea-2', 'Fix sync bug', 320, 80),
  stickyNote('idea-3', 'Plan Q4', 560, 80),
  stickyNote('idea-4', 'Write docs', 800, 80),
]

const wordsOnBoard = async (page) => (await readBoard(page)).notes().map((note) => note.props.content).sort()

/**
 * Em sends a change list in a turn that has the ask-first rule on. When the
 * rule asks, `whenAsked` sees the board as it is while the question waits,
 * then answers 'apply' or 'cancel'.
 */
async function emSendsInATurn(page, changes, { whenAsked } = {}) {
  const before = await readBoard(page)
  const shapes = Object.fromEntries(before.all.map((shape) => [shape.id, shape]))
  const toolCtx = { getStoreState: () => ({ shapes }) }
  const asks = []
  const turn = withBulkApproval(async () => ({}), {
    toolCtx,
    sseWriter: {
      write(event) {
        if (event.type !== 'approval_request') return
        asks.push(event)
        Promise.resolve(whenAsked ? whenAsked(event) : 'cancel').then((answer) => resolveApproval(event.approvalId, answer === 'apply'))
      },
    },
  })
  const run = (action, params) => page.evaluate(([type, args]) => window.__executeEmAction(type, args), [action, params])
  const told = await changeBoardTool({ goal: 'Tidy up', changes }, {
    ...toolCtx,
    viewport: { x: 0, y: 0, w: 1280, h: 800 },
    clientBridge: turn.guardBridge({ applyCanvasBatch: (batch) => run('batch', { batch }) }),
  })
  await page.waitForTimeout(300)
  return { told, asks }
}

test('Em asks before deleting three of your notes, and nothing is deleted while she waits', async ({ page }) => {
  await openBoard(page, fourNotes())
  const all = await wordsOnBoard(page)
  let whileWaiting = null

  const { asks } = await emSendsInATurn(page, [{ op: 'delete', ids: ['idea-1', 'idea-2', 'idea-3'] }], {
    whenAsked: async () => {
      whileWaiting = await wordsOnBoard(page)
      return 'apply'
    },
  })

  // Asked once, about three deletes, naming the notes.
  expect(asks).toHaveLength(1)
  expect(asks[0].counts.delete).toBe(3)
  expect(asks[0].labels).toEqual(['Ship onboarding', 'Fix sync bug', 'Plan Q4'])
  // While the question waited, all four notes were still there.
  expect(whileWaiting).toEqual(all)
  // After Apply, the three are gone and the fourth is untouched.
  expect(await wordsOnBoard(page)).toEqual(['Write docs'])
  await proofShot(page, 'em-asks-first-applied.png')

  // And one undo brings all three back.
  await undoOnce(page)
  await expect.poll(() => wordsOnBoard(page)).toEqual(all)
})

test('When you cancel, every note stays and Em is told the change was not applied', async ({ page }) => {
  await openBoard(page, fourNotes())
  const before = await readBoard(page)

  const { told, asks } = await emSendsInATurn(page, [{ op: 'delete', ids: ['idea-1', 'idea-2', 'idea-3'] }], {
    whenAsked: () => 'cancel',
  })

  expect(asks).toHaveLength(1)
  expect((await readBoard(page)).all).toEqual(before.all)
  expect(JSON.stringify(told)).toContain('The user chose not to apply these changes.')
  expect(JSON.stringify(told)).not.toContain('deleted')
})

test('Deleting two of your notes goes ahead without asking', async ({ page }) => {
  await openBoard(page, fourNotes())

  const { asks } = await emSendsInATurn(page, [{ op: 'delete', ids: ['idea-1', 'idea-2'] }])

  expect(asks).toHaveLength(0)
  expect(await wordsOnBoard(page)).toEqual(['Plan Q4', 'Write docs'])
})

test('Adding three new notes does not ask: new work applies and undo covers it', async ({ page }) => {
  await openBoard(page, fourNotes())

  const { asks } = await emSendsInATurn(page, [
    { op: 'create', type: 'note', text: 'Pricing page' },
    { op: 'create', type: 'note', text: 'Hire designer' },
    { op: 'create', type: 'note', text: 'Dark mode' },
  ])

  expect(asks).toHaveLength(0)
  expect(await wordsOnBoard(page)).toHaveLength(7)
})
