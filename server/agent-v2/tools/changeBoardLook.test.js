import { describe, expect, it } from 'vitest'
import { compileChanges } from './changeBoard.js'
import { captionsOfImage, snugNoteBoxes, textBoxSize } from './changeBoardLook.js'

let n = 0
const newId = () => `new-${++n}`
const run = (changes, shapes = {}) => {
  n = 0
  return compileChanges({ changes }, { shapes, newId })
}
const creates = (out) => out.operations.filter((op) => op.actionType === 'create').map((op) => op.params.config)

describe('a title is as wide as its words', () => {
  it('widens a heading the model gave a narrow box, to one line', () => {
    const out = run([{ op: 'create', type: 'text', text: '# Week 1 Milestone', w: 200, h: 70 }])
    const [text] = creates(out)
    expect(text.w).toBeGreaterThanOrEqual(260)
    expect(text.w).toBeLessThanOrEqual(400)
  })

  it('sizes a title to its words when no box is given', () => {
    const wide = textBoxSize('# Weekend errands and a few other things to do', {})
    const narrow = textBoxSize('# Weekend errands', {})
    expect(narrow.w).toBeLessThan(wide.w)
    expect(narrow.w).toBeGreaterThan(200)
  })

  it('keeps a wider box the model asked for, and leaves paragraphs their width', () => {
    expect(textBoxSize('Hi', { w: 500 }).w).toBe(500)
    const paragraph = 'A longer thought.\nOn two lines.'
    expect(textBoxSize(paragraph, { w: 300 }).w).toBe(300)
  })
})

describe('a new card looks like the cards in its column', () => {
  const card = (id, extra = {}) => ({ id, type: 'note', x: 40, y: 100, w: 400, h: 240, parentId: 'col', props: { variant: 'card', fontSize: 14, fontFamily: 'sans', textAlign: 'left', content: 'Task' }, ...extra })
  const board = () => ({
    col: { id: 'col', type: 'frame', x: 0, y: 0, w: 480, h: 700, props: { label: 'Done' } },
    a: card('a'),
    b: card('b', { y: 360 }),
  })

  it('takes the cards\' kind, type and size into the same column', () => {
    const out = run([{ op: 'create', type: 'note', text: 'Another task', into: 'col' }], board())
    const [made] = creates(out)
    expect(made.variant).toBe('card')
    expect(made.fontSize).toBe(14)
    expect(made.textAlign).toBe('left')
    expect(out.operations.find((op) => op.params.operation === 'style')?.params.params.fontFamily).toBe('sans')
  })

  it('takes the look into a new column too, from the cards in the board\'s frames', () => {
    const out = run([
      { op: 'create', type: 'frame', label: 'Launch Day', ref: 'launch' },
      { op: 'create', type: 'note', text: 'Submit to App Store', into: 'launch' },
    ], board())
    const note = creates(out).find((config) => config.content)
    expect(note.variant).toBe('card')
    expect(note.fontSize).toBe(14)
  })

  it('leaves what the model said alone', () => {
    const out = run([{ op: 'create', type: 'note', text: 'Big', into: 'col', fontSize: 30 }], board())
    expect(creates(out)[0].fontSize).toBe(30)
  })

  it('sizes a small card like the small cards already there', () => {
    const shapes = {
      p: { id: 'p', type: 'note', x: 0, y: 0, w: 152, h: 152, props: { variant: 'sticky', content: 'House' } },
      q: { id: 'q', type: 'note', x: 200, y: 0, w: 152, h: 152, props: { variant: 'sticky', content: 'Tree' } },
    }
    const out = run([{ op: 'create', type: 'note', text: 'Door' }], shapes)
    const [made] = creates(out)
    expect([made.w, made.h]).toEqual([152, 152])
  })

  it('matches nearest scaled-down neighbours with slight size variation and ignores far-away defaults (A6-612)', () => {
    const shapes = {
      a: { id: 'a', type: 'note', x: 80, y: 80, w: 160, h: 150, props: { variant: 'sticky', fontSize: 14, content: 'One' } },
      b: { id: 'b', type: 'note', x: 280, y: 80, w: 170, h: 160, props: { variant: 'sticky', fontSize: 14, content: 'Two' } },
      c: { id: 'c', type: 'note', x: 490, y: 80, w: 160, h: 170, props: { variant: 'sticky', fontSize: 14, content: 'Three' } },
      f1: { id: 'f1', type: 'note', x: 4200, y: 3200, w: 240, h: 240, props: { variant: 'sticky', fontSize: 36, content: 'Far 1' } },
      f2: { id: 'f2', type: 'note', x: 4500, y: 3200, w: 240, h: 240, props: { variant: 'sticky', fontSize: 36, content: 'Far 2' } },
      f3: { id: 'f3', type: 'note', x: 4800, y: 3200, w: 240, h: 240, props: { variant: 'sticky', fontSize: 36, content: 'Far 3' } },
      f4: { id: 'f4', type: 'note', x: 5100, y: 3200, w: 240, h: 240, props: { variant: 'sticky', fontSize: 36, content: 'Far 4' } },
    }
    n = 0
    const out = compileChanges({ changes: [{ op: 'create', type: 'note', text: 'Four' }] }, { shapes, viewport: { x: 0, y: 0, w: 1280, h: 800 }, newId })
    const [made] = creates(out)
    expect(made.fontSize).toBe(14)
    expect(made.w).toBeGreaterThanOrEqual(160)
    expect(made.w).toBeLessThanOrEqual(170)
    expect(made.h).toBeGreaterThanOrEqual(150)
    expect(made.h).toBeLessThanOrEqual(170)
  })

  it('picks majority scale on 2-vs-1 disagreement and falls back to defaults on an even split (A6-612)', () => {
    const twoToOne = {
      a: { id: 'a', type: 'note', x: 80, y: 80, w: 160, h: 160, props: { variant: 'sticky', fontSize: 14, content: 'One' } },
      b: { id: 'b', type: 'note', x: 280, y: 80, w: 170, h: 160, props: { variant: 'sticky', fontSize: 14, content: 'Two' } },
      c: { id: 'c', type: 'note', x: 500, y: 80, w: 240, h: 240, props: { variant: 'sticky', fontSize: 36, content: 'Big' } },
    }
    const majority = run([{ op: 'create', type: 'note', text: 'Next' }], twoToOne)
    expect(creates(majority)[0].fontSize).toBe(14)
    expect(creates(majority)[0].w).toBe(165)
    expect(creates(majority)[0].h).toBe(160)

    const split = {
      ...twoToOne,
      d: { id: 'd', type: 'note', x: 780, y: 80, w: 240, h: 240, props: { variant: 'sticky', fontSize: 36, content: 'Big 2' } },
    }
    const tied = run([{ op: 'create', type: 'note', text: 'Tie' }], split)
    expect(creates(tied)[0].fontSize).toBeUndefined()
    expect(creates(tied)[0].w).toBeUndefined()
  })
})

describe('a note is as tall as its words need', () => {
  it('cuts a tall empty box, the same for every note in the row', () => {
    const out = run([
      { op: 'create', type: 'card', text: 'House', w: 215, h: 365, x: 0, y: 0 },
      { op: 'create', type: 'card', text: 'Tree and a long line of words here', w: 215, h: 365, x: 260, y: 0 },
    ])
    const [a, b] = creates(out)
    expect(a.h).toBe(b.h)
    expect(a.h).toBeLessThan(200)
  })

  it('keeps a box the words fill', () => {
    const text = Array.from({ length: 24 }, (_, i) => `Line ${i} of a long card`).join('\n')
    const out = run([{ op: 'create', type: 'card', text, w: 400, h: 240, x: 0, y: 0 }])
    expect(creates(out)[0].h).toBeGreaterThanOrEqual(240)
  })

  it('snugNoteBoxes ignores notes that were not given a box', () => {
    const entry = { size: { w: 240, h: 240 }, operation: { params: { config: {} } } }
    snugNoteBoxes([entry])
    expect(entry.size.h).toBe(240)
  })
})

describe('a table', () => {
  it('goes in a card, not a sticky that shows the pipes', () => {
    const out = run([{ op: 'create', type: 'note', text: '| Category | Subtotal |\n| --- | --- |\n| Rent | $1,200 |' }])
    expect(creates(out)[0].variant).toBe('card')
  })
})

describe('a picture takes its caption with it', () => {
  const shapes = () => ({
    img: { id: 'img', type: 'image', x: 0, y: 0, w: 200, h: 200, props: {} },
    cap: { id: 'cap', type: 'text', x: 20, y: 214, w: 160, h: 30, props: { content: 'SUN' } },
    far: { id: 'far', type: 'text', x: 20, y: 600, w: 160, h: 30, props: { content: 'Elsewhere' } },
  })

  it('finds the caption just under it', () => {
    expect(captionsOfImage(shapes(), 'img')).toEqual(['cap'])
  })

  it('deletes the caption with the picture, and says so', () => {
    const out = run([{ op: 'delete', id: 'img' }], shapes())
    expect(out.operations[0].params.targets).toEqual(['img', 'cap'])
    expect(out.notes.join(' ')).toContain('cap')
  })

  it('gives a caption to the picture it sits under, not the one above', () => {
    const two = {
      ...shapes(),
      lower: { id: 'lower', type: 'image', x: 0, y: 250, w: 200, h: 200, props: {} },
    }
    expect(captionsOfImage(two, 'lower')).toEqual([])
    expect(captionsOfImage(two, 'img')).toEqual(['cap'])
  })
})
