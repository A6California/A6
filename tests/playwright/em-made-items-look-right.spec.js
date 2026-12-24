/**
 * What Em makes with change_board looks right on the board: a table is a table,
 * a heading sits on one line, a new card looks like the cards beside it, and a
 * picture's caption goes with the picture. Same harness as em-change-board.spec.js.
 */
import { test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'
import { expect, openBoard, readBoard, emChanges, inFrame, frame, planEmChanges, applyAsOneBatch } from './helpers/emBoard.js'

const TABLE = '| Category | Subtotal | Share |\n| :--- | ---: | :---: |\n| Housing | $1,275.99 | 85.3% |\n| Food | $152.25 | 10.2% |'

test('A table Em writes is drawn as a table, not as rows of pipes', async ({ page }) => {
  await openBoard(page, [])
  await emChanges(page, [{ op: 'create', type: 'note', text: `Expense Breakdown\n\n${TABLE}`, x: 80, y: 80 }], { goal: 'Summary table' })
  const table = page.locator('.nce-root table')
  await expect(table).toBeVisible()
  await expect(table.locator('tr')).toHaveCount(3)
  await expect(table.locator('th').first()).toHaveText('Category')
  await expect(page.locator('.nce-root')).not.toContainText('| Category')
  await page.screenshot({ path: proofPath('em-made-table.png') })
})

test('A heading Em adds sits on one line, however narrow a box it asked for', async ({ page }) => {
  await openBoard(page, [])
  await emChanges(page, [{ op: 'create', type: 'text', text: '# Week 1 Milestone', x: 80, y: 80, w: 200, h: 70 }], { goal: 'Heading' })
  const heading = page.locator('.nce-root h1', { hasText: 'Week 1 Milestone' })
  await expect(heading).toBeVisible()
  const lines = await heading.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight || '1')))
  expect(lines).toBe(1)
  await page.screenshot({ path: proofPath('em-made-heading.png') })
})

test('A card Em adds to a column looks like the cards already in it', async ({ page }) => {
  const kid = (id, text, y) => inFrame('col', {
    id, type: 'note', x: 40, y, w: 400, h: 240, props: { content: text, variant: 'card', fontSize: 14, fontFamily: 'sans', textAlign: 'left' },
  })
  await openBoard(page, [frame('col', 'Done', 0, 0, { w: 480, h: 640 }), kid('c1', 'Define MVP scope', 60), kid('c2', 'Ship beta', 320)])
  const change = await emChanges(page, [{ op: 'create', type: 'note', text: 'Submit to App Store', into: 'col' }], { goal: 'Add a task' })
  const made = (await readBoard(page)).shape(change.created[0].id)
  expect(made.props.variant).toBe('card')
  expect(made.props.fontSize).toBe(14)
  expect(made.props.fontFamily).toBe('sans')
  await page.screenshot({ path: proofPath('em-made-card-matches.png') })
})

test('Deleting a picture takes its caption with it', async ({ page }) => {
  await openBoard(page, [
    { id: 'img', type: 'image', x: 80, y: 80, w: 200, h: 200, props: { src: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' } },
    { id: 'cap', type: 'text', x: 100, y: 294, w: 160, h: 30, props: { content: 'SUN' } },
    { id: 'other', type: 'text', x: 100, y: 600, w: 160, h: 30, props: { content: 'Elsewhere' } },
  ])
  // Not emChanges: that helper asserts Em touched only what the list names, and the caption is the point here.
  const plan = await planEmChanges(page, [{ op: 'delete', id: 'img' }], { goal: 'Delete the sun picture' })
  expect(plan.error).toBeUndefined()
  expect(plan.notes.join(' ')).toContain('"cap"')
  const result = await applyAsOneBatch(page, plan.operations, 'Delete the sun picture')
  expect(result.success).toBe(true)
  const after = await readBoard(page)
  expect(after.has('img')).toBe(false)
  expect(after.has('cap')).toBe(false)
  expect(after.has('other')).toBe(true)
})
