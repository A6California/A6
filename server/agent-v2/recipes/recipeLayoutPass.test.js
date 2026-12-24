import { describe, expect, it } from 'vitest'
import { buildRecipeLayoutOps, buildRecipeLayoutOpsFromQueue } from './recipeLayoutPass.js'
import { buildDailyUpdateCard } from './cardTemplate.js'

describe('recipeLayoutPass', () => {
  it('derives layout updates from pending compose ops', () => {
    const composeOps = buildDailyUpdateCard({
      recipeId: 'user-test',
      title: 'Layout test',
      imageUrl: 'https://example.com/x.jpg',
    })
    const layoutOps = buildRecipeLayoutOpsFromQueue({ recipeId: 'user-test', composeOps })
    expect(layoutOps.length).toBeGreaterThan(0)
    expect(layoutOps.every((op) => op.actionType === 'update')).toBe(true)
  })

  it('leaves a recipe delivered as one document alone (A6-634)', () => {
    const meta = { source: 'recipe:user-test' }
    const snapshot = { shapes: { d1: { id: 'd1', type: 'document', x: 100, y: 100, w: 720, h: 900, meta, props: {} } } }
    expect(buildRecipeLayoutOps({ recipeId: 'user-test', snapshot, artifactHint: { documentId: 'd1' } })).toEqual([])
    // An artifact hint saved before the fix named the document as its frame.
    expect(buildRecipeLayoutOps({ recipeId: 'user-test', snapshot, artifactHint: { frameId: 'd1', documentId: 'd1' } })).toEqual([])
  })
})
