import { describe, expect, it } from 'vitest'
import { buildBoardIndex } from '../../shared/boardIndex.js'
import { buildStoreState } from './store-state.js'
import { commentTurn, describeCommentTurn } from './comment-turn.js'

const PIN = 'pinaaaa1'
const longPlan = Array.from({ length: 60 }, (_, i) => `Step ${i + 1}: check the vendor list and the budget line ${i + 1}.`).join('\n')

function turnOn(shapeId, shapes) {
  const storeState = buildStoreState({ shapes })
  const boardNow = buildBoardIndex(storeState)
  const turn = commentTurn({ threadId: `pin:${PIN}`, comment: { pinId: PIN, x: 120, y: 120, shapeId } }, 'home')
  return describeCommentTurn(turn, boardNow, storeState)
}

describe('a comment pinned on a document (A6-638)', () => {
  it('carries the document text past the index label, and says to read it first', () => {
    const tail = 'The final decision: ship on Friday.'
    const content = `# Launch plan\n\n${'Context paragraph. '.repeat(40)}\n\n${tail}`
    const { line } = turnOn('doc', [
      { id: 'doc', type: 'document', x: 0, y: 0, w: 600, h: 800, props: { title: 'Launch plan', content } },
    ])
    expect(line.split('\n')[0]).toBe('[Comment pinned at (120, 120) on "# Launch plan Context paragraph. Contex…" (document)]')
    expect(line).toContain('The question is about the pinned document: read it first.')
    // The index label stops at 320 characters; the pinned text does not.
    expect(line).toContain(tail)
    expect(line).toContain('# Launch plan\n\n')
  })

  it('caps very long text and says how much there was', () => {
    const { line } = turnOn('doc', [
      { id: 'doc', type: 'document', x: 0, y: 0, w: 600, h: 800, props: { content: longPlan } },
    ])
    expect(line).toContain('Step 1: check')
    expect(line).not.toContain('Step 60:')
    expect(line).toContain(`(cut at 3000 of ${longPlan.length} characters)`)
    expect(line.length).toBeLessThan(3400)
  })

  it('reads a document written as HTML as text', () => {
    const { line } = turnOn('doc', [
      { id: 'doc', type: 'document', x: 0, y: 0, w: 600, h: 800, props: { htmlContent: `<h1>Notes</h1><p>${'First point is about pricing. '.repeat(3)}</p><p>Second point.</p>` } },
    ])
    expect(line).toContain('Notes\n\nFirst point is about pricing.')
    expect(line).toContain('Second point.')
    expect(line).not.toContain('<p>')
  })

  it('a short note only gets the read-it-first line; its words are already in the pin line', () => {
    const { line } = turnOn('n', [
      { id: 'n', type: 'note', x: 100, y: 100, w: 200, h: 120, props: { content: 'Budget' } },
    ])
    expect(line).toBe('[Comment pinned at (120, 120) on "Budget" (note)]\n[The question is about the pinned note: read it first.]')
  })

  it('a pin on an empty spot stays one line', () => {
    const { line } = turnOn(null, [
      { id: 'n', type: 'note', x: 2000, y: 2000, w: 200, h: 120, props: { content: 'Far' } },
    ])
    expect(line).toBe('[Comment pinned at (120, 120) on an empty spot]')
  })

  it('a drawing gets no text block', () => {
    const { line } = turnOn('ink', [
      { id: 'ink', type: 'draw', x: 0, y: 0, w: 300, h: 300, props: { points: [] } },
    ])
    expect(line).toBe('[Comment pinned at (120, 120) on a drawing]\n[The question is about the pinned drawing: look at it first.]')
  })

  it('a computed SVG card includes its shape id, renderer, and verbatim source', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M10 10 L90 90"/></svg>'
    const { line } = turnOn('em-svg1', [
      { id: 'em-svg1', type: 'computed', x: 0, y: 0, w: 524, h: 320, props: { renderer: 'svg', source: svg } },
    ])
    expect(line).toContain('[The question is about the pinned svg computed card (id: em-svg1): read its source and look at it first.]')
    expect(line).toContain(`Pinned svg source:\n"""\n${svg}\n"""`)
  })

  it('a computed Mermaid card defaults renderer to mermaid and caps very long source', () => {
    const longMmd = `flowchart TD\n${Array.from({ length: 300 }, (_, i) => `  N${i}[Step ${i} description here] --> N${i + 1}`).join('\n')}`
    const { line } = turnOn('em-mmd1', [
      { id: 'em-mmd1', type: 'computed', x: 0, y: 0, w: 524, h: 320, props: { source: longMmd } },
    ])
    expect(line).toContain('[The question is about the pinned mermaid computed card (id: em-mmd1): read its source and look at it first.]')
    expect(line).toContain('Pinned mermaid source:')
    expect(line).toContain(`(cut at 6000 of ${longMmd.length} characters)`)
  })

  it('a computed card with empty source still passes its id and renderer', () => {
    const { line } = turnOn('em-empty', [
      { id: 'em-empty', type: 'computed', x: 0, y: 0, w: 524, h: 320, props: { renderer: 'svg', source: '' } },
    ])
    expect(line).toBe('[Comment pinned at (120, 120) on a computed card]\n[The question is about the pinned svg computed card (id: em-empty): read its source and look at it first.]')
  })
})
