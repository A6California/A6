/**
 * Classic edits Lean + skill tools had lost (Nov 14 2026), on the real board.
 *
 * How the board is opened and how Em's change list reaches it is in
 * helpers/emBoard.js. No model is called.
 */
import { test } from '@playwright/test'
import { expect, openBoard, readBoard, emChanges, proofShot, stickyNote, mindMapNode } from './helpers/emBoard.js'
import { serveMermaidRuntimeLocally } from './helpers/mermaidRuntime.js'

test.beforeEach(async ({ page }) => {
  await serveMermaidRuntimeLocally(page)
})

const bigTextSticky = (id, text, x) => stickyNote(id, text, x, 40, { w: 240, h: 240, fontSize: 36 })

test('Ask for smaller text and the text is that size', async ({ page }) => {
  await openBoard(page, [
    bigTextSticky('a', 'Lo-fi. Input: brief and research. Output: concepts.', 40),
    bigTextSticky('b', 'Mid-fi. Input: chosen direction. Output: key screens.', 320),
    bigTextSticky('c', 'High-fi. Input: reviewed concepts. Output: designs.', 600),
  ])
  await proofShot(page, 'em-classic-parity-font-before.png')

  await emChanges(page, [{ op: 'update', ids: ['a', 'b', 'c'], fontSize: 16 }])

  const after = await readBoard(page)
  for (const sticky of after.shapes(['a', 'b', 'c'])) expect(sticky).toBeStyled({ fontSize: 16 })
  await proofShot(page, 'em-classic-parity-font-after.png')
})

test('Only the mind-map nodes Em named get a fill, and a shape takes its new outline and turn', async ({ page }) => {
  await openBoard(page, [
    mindMapNode('root', 'Design process', null, 0, 40, 200),
    mindMapNode('n1', 'Design brief', 'root', 0, 360, 80),
    mindMapNode('n2', 'Alignment and sign-off', 'root', 1, 360, 200),
    mindMapNode('n3', 'Prototype candidates', 'root', 2, 360, 320),
    { id: 'risk', type: 'primitive', x: 760, y: 160, w: 200, h: 120, props: { geo: 'rectangle', label: 'Risk', fill: '#ffffff' } },
  ])
  await proofShot(page, 'em-classic-parity-colour-before.png')

  await emChanges(page, [
    { op: 'update', ids: ['n1', 'n3'], color: 'light pink' },
    { op: 'update', id: 'risk', stroke: 'pink', strokeWidth: 3, textColor: 'red', fontWeight: 'bold', rotation: -6 },
  ])

  const after = await readBoard(page)
  // Only the two nodes Em named are filled.
  expect(after.shape('n1')).toBeFilled()
  expect(after.shape('n3')).toBeFilled()
  expect(after.shape('n2')).not.toBeFilled()
  // The outline is no longer the default dark stroke.
  expect(after.shape('risk')).not.toBeStyled({ stroke: '#2A2929' })
  // Six degrees anticlockwise is stored as 354.
  expect(after.shape('risk').rotation).toBe(354)
  await proofShot(page, 'em-classic-parity-colour-after.png')
})

test('Mermaid code becomes one drawn diagram', async ({ page }) => {
  await openBoard(page, [bigTextSticky('a', 'Design process', 40)])

  const change = await emChanges(page, [{
    op: 'create', type: 'mermaid',
    source: 'flowchart LR\n  A[Brief] --> B[Lo-fi]\n  B --> C[Mid-fi]\n  C --> D[High-fi]\n  D --> E[Prototype candidates]',
  }])

  const diagram = async () => (await readBoard(page)).shape(change.created[0].id)?.props
  await expect.poll(async () => (await diagram())?.lastGoodOutput || '', { timeout: 15_000 }).toContain('<svg')
  expect((await diagram()).renderError || '').toBe('')
  await proofShot(page, 'em-classic-parity-mermaid-after.png')
})
