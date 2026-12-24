/**
 * change_board (the lean Em profile's one change tool) on the real board:
 * the list it compiles lands as one batch, and one undo takes all of it back.
 *
 * How the board is opened and how Em's change list reaches it is in
 * helpers/emBoard.js.
 */
import { test } from '@playwright/test'
import { proofPath } from './helpers/proof.js'
import { expect, openBoard, readBoard, emChanges, undoOnce, stickyNote } from './helpers/emBoard.js'

const CITIES = ['Oslo', 'Lima', 'Cairo', 'Hanoi', 'Perth', 'Quito']
// Scattered and overlapping on purpose.
const SPOTS = [[80, 60], [150, 120], [520, 40], [300, 380], [610, 300], [90, 330]]
const [OSLO, LIMA, CAIRO, HANOI, PERTH, QUITO] = CITIES.map((_, i) => `seed-${i + 1}`)

const scatteredCityNotes = () => CITIES.map((city, i) => stickyNote(`seed-${i + 1}`, city, SPOTS[i][0], SPOTS[i][1], { w: 240, h: 240 }))

test('Everything Em changes in one reply lands together, and one undo takes all of it back', async ({ page }) => {
  await openBoard(page, scatteredCityNotes())
  const before = await readBoard(page)
  expect(before.all).toHaveLength(6)
  await page.screenshot({ path: proofPath('em-change-board-before.png') })

  // What Em would send for "tidy these, rename Oslo, drop Quito, add two notes and link them".
  const change = await emChanges(page, [
    { op: 'delete', ids: [QUITO] },
    { op: 'update', id: OSLO, text: 'Oslo (capital)', color: 'blue' },
    { op: 'arrange', ids: [OSLO, LIMA, CAIRO, HANOI, PERTH], layout: 'grid', columns: 3 },
    { op: 'create', type: 'note', text: 'Next stop', ref: 'next' },
    { op: 'create', type: 'note', text: 'After that', ref: 'after' },
    { op: 'connect', from: 'next', to: 'after', label: 'then' },
  ], { goal: 'Tidy and extend' })

  const after = await readBoard(page)
  // Deleted, edited, recoloured.
  expect(after.has(QUITO)).toBe(false)
  expect(after.shape(OSLO)).toSay('Oslo (capital)')
  expect(after.shape(OSLO)).not.toHaveSameColourAs(before.shape(OSLO))
  expect(after.shape(LIMA)).toHaveSameColourAs(before.shape(LIMA))
  // Arranged by the board: three columns, two rows.
  expect(after.shapes([OSLO, LIMA, CAIRO, HANOI, PERTH])).toFormGrid({ columns: 3, rows: 2 })
  // New notes exist, nothing overlaps, and the arrow joins them.
  const nextStop = after.shape(change.createdAs('next').id)
  const afterThat = after.shape(change.createdAs('after').id)
  expect(nextStop).toSay('Next stop')
  expect(afterThat).toSay('After that')
  expect(after.notes()).toHaveNoOverlaps()
  expect(after.arrows()[0]).toConnect(nextStop, afterThat)
  await page.screenshot({ path: proofPath('em-change-board-after.png') })

  // One undo takes the whole call back: places, words, the deleted note, and the colour.
  await undoOnce(page)
  await expect.poll(async () => (await readBoard(page)).placesAndWords()).toEqual(before.placesAndWords())
  const undone = await readBoard(page)
  expect(undone.shape(OSLO)).not.toHaveSameColourAs(after.shape(OSLO))
  expect(undone.arrows()).toHaveLength(0)
})

test('A document Em rewrites shows the new body, with no copy of the old one left behind', async ({ page }) => {
  // An older rich copy sits in htmlContent; the document shows that first.
  const plan = { id: 'doc-1', type: 'document', x: 80, y: 60, w: 480, h: 420, props: { title: 'Plan', content: 'Goals Ship it Then rest', htmlContent: '<p>Goals</p><p>Ship it</p><p>Then rest</p>' } }
  await openBoard(page, [plan])
  await expect(page.locator('.nce-root')).toContainText('Ship it')

  await emChanges(page, [{ op: 'update', id: 'doc-1', text: '## Goals\n\n- Ship it\n- Then rest' }], { goal: 'Format plan' })

  const stored = (await readBoard(page)).shape('doc-1').props
  expect(stored.htmlContent || '').toBe('')
  expect(stored.content).toMatch(/<h2[^>]*>Goals<\/h2>/)
  // What the person sees: a real heading and list items, not the old plain lines.
  await expect(page.locator('.nce-root h2', { hasText: 'Goals' })).toBeVisible()
  await expect(page.locator('.nce-root li')).toHaveCount(2)
  await page.screenshot({ path: proofPath('em-change-board-document.png') })
})
