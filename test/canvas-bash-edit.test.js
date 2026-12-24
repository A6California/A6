import { describe, expect, it } from 'vitest'
import { editBody, lineDiff, parseBoardText, planBoardEdits } from '../src/runtime/canvas-bash-edit.js'
import { renderLiveBoard } from '../src/runtime/canvas-bash.js'
import { summarizeBatch } from '../src/runtime/bulk-approval.js'

const note = (id, content, extra = {}) => ({ id, type: 'note', x: 0, y: 0, w: 200, h: 200, props: { content, ...extra } })
const live = (shapes) => renderLiveBoard({ surfaceId: 'home', shapes, title: 'Home' })

describe('reading a board file back', () => {
  it('groups lines by shape and keeps label lines apart', () => {
    const parsed = parseBoardText('# Home\nboard: home\n\n[n1 note] one\n[n1 note] two\n[i1 image, label] A photo\n')
    expect(parsed.shapes.get('n1').lines).toEqual(['one', 'two'])
    expect(parsed.labels.get('i1').lines).toEqual(['A photo'])
    expect(parsed.other).toEqual(['# Home', 'board: home'])
  })

  it('pairs a removed line with an added one as a change', () => {
    expect(lineDiff(['a', 'b', 'c'], ['a', 'B', 'c', 'd'])).toEqual([
      { op: 'equal', old: 'a' }, { op: 'change', old: 'b', new: 'B' }, { op: 'equal', old: 'c' }, { op: 'insert', new: 'd' },
    ])
  })
})

describe('editing a shape body in place', () => {
  it('plain text: changes, adds and removes lines and keeps blank lines', () => {
    const body = 'Pricing\n\nPro is $10 a month\nTeam is $30'
    const ops = lineDiff(['Pricing', 'Pro is $10 a month', 'Team is $30'], ['Pricing', 'Pro is $12 a month', 'Annual: two months free'])
    expect(editBody(body, ops, { html: false }).body).toBe('Pricing\n\nPro is $12 a month\nAnnual: two months free')
  })

  it('HTML: changes a paragraph in place and leaves the rest of the formatting alone', () => {
    const body = '<h1>What we charge</h1><p>Pro is $10 a month.</p><p>Read the <strong>fine print</strong>.</p>'
    const ops = lineDiff(['What we charge', 'Pro is $10 a month.', 'Read the fine print.'], ['What we charge', 'Pro is $12 & up.', 'Read the fine print.'])
    expect(editBody(body, ops, { html: true }).body)
      .toBe('<h1>What we charge</h1><p>Pro is $12 &amp; up.</p><p>Read the <strong>fine print</strong>.</p>')
  })

  it('HTML: removes a whole list item, refuses to rewrite a formatted paragraph or add one', () => {
    const body = '<ul><li>Free</li><li>Pro</li></ul><p>Read the <strong>fine print</strong>.</p>'
    expect(editBody(body, [{ op: 'delete', old: 'Free' }], { html: true }).body).toBe('<ul><li>Pro</li></ul><p>Read the <strong>fine print</strong>.</p>')
    expect(editBody(body, [{ op: 'equal', old: 'Free' }, { op: 'equal', old: 'Pro' }, { op: 'change', old: 'Read the fine print.', new: 'x' }], { html: true }).error)
      .toMatch(/formatting/)
    expect(editBody(body, [{ op: 'insert', new: 'Team' }], { html: true }).error).toMatch(/change_board/)
  })

  // A6-629: every write to a 24,000-character document failed with "Invalid regular expression".
  it('HTML: edits a document with a very long paragraph', () => {
    const long = Array.from({ length: 4000 }, (_, i) => `word${i}`).join(' ')
    const body = `<p>${long}</p><p>&lt;!-- note for editors --&gt;</p><p>Last &amp; final.</p>`
    const ops = [{ op: 'equal', old: long }, { op: 'delete', old: '<!-- note for editors -->' }, { op: 'change', old: 'Last & final.', new: 'Done.' }]
    expect(editBody(body, ops, { html: true }).body).toBe(`<p>${long}</p><p>Done.</p>`)
  })

  it('HTML: finds words split by inline tags, across tags, and through entities', () => {
    const body = '<p>Read the <strong>fi</strong>ne print.</p><p>Tom&#39;s&nbsp;cat</p>'
    expect(editBody(body, [{ op: 'equal', old: 'Read the fine print.' }, { op: 'change', old: "Tom's cat", new: 'Dog' }], { html: true }).body)
      .toBe('<p>Read the <strong>fi</strong>ne print.</p><p>Dog</p>')
    // Two paragraphs are two shown lines: a space does not cross the break between them.
    expect(editBody('<p>one</p><p>two</p>', [{ op: 'equal', old: 'one' }, { op: 'equal', old: 'two' }], { html: true }).error).toBeUndefined()
    expect(editBody('<p>one</p><p>two</p>', [{ op: 'equal', old: 'one two' }], { html: true }).error).toMatch(/could not find/)
    expect(editBody('<p>onetwo</p>', [{ op: 'equal', old: 'one two' }], { html: true }).error).toMatch(/could not find/)
  })

  it('HTML: never matches text inside a tag', () => {
    expect(editBody('<p class="pro">Pro</p>', [{ op: 'change', old: 'pro', new: 'x' }], { html: true }).error).toMatch(/could not find/)
  })
})

describe('planning canvas edits from the edited file', () => {
  const shapes = {
    n1: note('n1', 'Pro is $10 a month'),
    n2: note('n2', 'Kiln at cone 6'),
    i1: { id: 'i1', type: 'image', props: { caption: 'A photo' } },
    m1: { id: 'm1', type: 'mindnode', props: { content: 'Idea' } },
  }

  it('turns one changed line into one shape update, with the board update props', () => {
    const base = live(shapes)
    const plan = planBoardEdits({ base, text: base.replace('$10', '$12'), live: base, shapes })
    expect(plan.refused).toEqual([])
    expect(plan.changes).toEqual([{ id: 'n1', type: 'note', config: { content: 'Pro is $12 a month' }, removed: ['Pro is $10 a month'], added: ['Pro is $12 a month'] }])
  })

  it('says why it leaves a line alone', () => {
    const base = live(shapes)
    const text = base
      .replace('[i1 image, label] A photo', '[i1 image, label] A better photo')
      .replace('[m1 mindnode] Idea', '[m1 mindnode] Big idea')
      .replace('[n2 note] Kiln at cone 6\n', '')
      .concat('[zz note] A brand new note\n')
    const reasons = planBoardEdits({ base, text, live: base, shapes }).refused.map((r) => r.reason).join('\n')
    expect(reasons).toMatch(/\[zz\] is not a shape on this board; add new shapes with change_board/)
    expect(reasons).toMatch(/labels and captions of \[i1\] change with change_board/)
    expect(reasons).toMatch(/\[m1\] is a mindnode/)
    expect(reasons).toMatch(/removing every line of \[n2\].*change_board/)
  })

  it('refuses a shape that changed on the board after Em read it', () => {
    const base = live(shapes)
    const now = live({ ...shapes, n1: note('n1', 'Pro is $11 a month') })
    const plan = planBoardEdits({ base, text: base.replace('$10', '$12'), live: now, shapes })
    expect(plan.changes).toEqual([])
    expect(plan.refused[0].reason).toMatch(/changed on the board since you read it/)
  })

  it('counts as updates for the bulk-approval card', () => {
    // canvas_bash_apply sends text edits as one batch of updates; the batch is counted.
    const summary = summarizeBatch(
      { operations: ['n1', 'n2'].map((id) => ({ actionType: 'update', params: { id, config: { content: 'x' } } })) },
      { shapes },
    )
    expect(summary.counts).toMatchObject({ update: 2, delete: 0 })
  })
})
