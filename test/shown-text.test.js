import { describe, expect, it } from 'vitest'
import { findShown, replaceShown, shownLines } from '../src/utils/shownText.js'
import { planTextEdit, readShapeTextBody } from '../src/utils/textEditTransform.js'
import { editBody } from '../src/runtime/canvas-bash-edit.js'

// Nov 20: "remove the bottom grey text" on a long prompt document failed with
// `search string not found`. Em read the document as plain lines and searched
// those words; change_board searched the stored HTML.
const DOC = [
  '<h2>Who you are</h2>',
  '<p>You are {{name}}, A6&#39;s <strong>thinking</strong> partner.</p>',
  '<p>Cut &quot;Do not use an old name.&quot; Retired name.</p>',
  '<pre><code>function f(a, b) {\n  if (a &lt; b &amp;&amp; b) return &quot;x&quot;\n  return &lt;p&gt;\n}</code></pre>',
  '<p>Last line.</p>',
].join('')

describe('the shown view', () => {
  it('reads a body as the lines a person sees, code keeping its indent', () => {
    expect(shownLines(DOC)).toEqual([
      'Who you are',
      "You are {{name}}, A6's thinking partner.",
      'Cut "Do not use an old name." Retired name.',
      'function f(a, b) {',
      '  if (a < b && b) return "x"',
      '  return <p>',
      '}',
      'Last line.',
    ])
  })

  it('reads plain text as stored', () => {
    expect(shownLines('one &amp; two\n\n  three  ')).toEqual(['one &amp; two', 'three'])
  })
})

describe('change_board search means the characters Em was shown', () => {
  it('finds quotes and entities, and deletes the whole paragraph', () => {
    const plan = planTextEdit({ current: DOC, search: 'Cut "Do not use an old name." Retired name.', replace: '' })
    expect(plan.ok).toBe(true)
    expect(plan.after).not.toContain('Retired')
    expect(plan.after).not.toContain('<p></p>')
  })

  it('finds words across inline formatting', () => {
    expect(planTextEdit({ current: DOC, search: "A6's thinking partner", replace: 'x' }).ok).toBe(true)
  })

  it('never lands on markup: <p> in a search is the code sample, not a paragraph tag', () => {
    const plan = planTextEdit({ current: DOC, search: 'return <p>', replace: 'return <div>' })
    expect(plan.ok).toBe(true)
    expect(plan.after).toContain('return &lt;div&gt;')
    expect(plan.after.match(/<p>/g).length).toBe(3)
  })

  it('matches code byte for byte: symbols, quotes and indentation', () => {
    expect(findShown(DOC, 'if (a < b && b) return "x"')).toHaveLength(1)
    expect(findShown(DOC, '{\n  if (a < b')).toHaveLength(1)
    expect(findShown(DOC, '{\n if (a < b')).toHaveLength(0)
    expect(findShown(DOC, 'if (a < b && b) return “x”')).toHaveLength(0)
  })

  it('escapes what Em writes, so it shows as typed', () => {
    const plan = planTextEdit({ current: DOC, search: 'Last line.', replace: 'a < b & "c"' })
    expect(plan.after).toContain('<p>a &lt; b &amp; "c"</p>')
    expect(shownLines(plan.after).at(-1)).toBe('a < b & "c"')
  })

  it('does not guess: raw entities, curly quotes and Markdown marks are not the shown text', () => {
    expect(planTextEdit({ current: DOC, search: 'Cut &quot;Do', replace: '' }).error).toMatch(/not found/)
    expect(planTextEdit({ current: DOC, search: 'Cut “Do', replace: '' }).error).toMatch(/not found/)
    expect(planTextEdit({ current: DOC, search: '## Who you are', replace: '' }).error).toMatch(/not found/)
  })

  it('keeps plain text exact, as before', () => {
    expect(planTextEdit({ current: 'a b a b', search: 'a b', replace: 'c' })).toMatchObject({ ok: true, after: 'c c' })
  })

  it('reads a document by the body it draws', () => {
    expect(readShapeTextBody({ type: 'document', props: { content: 'old', htmlContent: '<p>rich</p>' } })).toBe('<p>rich</p>')
  })

  it('drops inline tags a replace leaves empty', () => {
    expect(replaceShown('<p>a <b>b</b> c</p>', findShown('<p>a <b>b</b> c</p>', 'a b c'), 'z')).toBe('<p>z</p>')
  })
})

describe('canvas_bash removes a line inside a code block', () => {
  it('takes the line out and keeps the HTML whole', () => {
    const body = '<p>Intro</p><pre><code>line one\n  line two\nline three</code></pre>'
    const out = editBody(body, [{ op: 'equal', old: 'Intro' }, { op: 'delete', old: '  line two' }], { html: true })
    expect(out.error).toBeUndefined()
    expect(out.body).toBe('<p>Intro</p><pre><code>line one\nline three</code></pre>')
  })

  it('removes the block once every line is gone', () => {
    const out = editBody('<p>Keep</p><pre><code>a\nb</code></pre>', [{ op: 'equal', old: 'Keep' }, { op: 'delete', old: 'a' }, { op: 'delete', old: 'b' }], { html: true })
    expect(out.body).toBe('<p>Keep</p>')
  })
})

describe('a search copied from the stored HTML', () => {
  it('says so and gives the words as shown', () => {
    const error = planTextEdit({ current: '<p>Cut &quot;Do&quot; now</p>', search: 'Cut &quot;Do', replace: '' }).error
    expect(error).toMatch(/stored HTML/)
    expect(error).toContain('"Cut "Do"')
  })
})

describe('the search and the shown lines agree (review of 486c60c)', () => {
  const PARAS = '<h2>Title</h2><p>Hello</p><p>world</p><p>End</p>'
  it('a space never crosses a paragraph break; a line break does', () => {
    expect(findShown(PARAS, 'Hello world')).toHaveLength(0)
    expect(findShown(PARAS, 'Hello\nworld')).toHaveLength(1)
    expect(findShown('<p>Hello\n   world</p>', 'Hello world')).toHaveLength(1)
    expect(shownLines('<p>Hello\n   world</p>')).toEqual(['Hello world'])
  })

  it('a code search with an indent starts at the start of a line, matched exactly', () => {
    const code = '<pre><code>  if (a &lt; b)\n    if (a &lt; b)</code></pre>'
    const two = findShown(code, '  if (a < b)')
    expect(two).toHaveLength(1)
    expect(two[0].start).toBe(code.indexOf('  if'))
    expect(findShown(code, '    if (a < b)')).toHaveLength(1)
    expect(findShown(code, '   if (a < b)')).toHaveLength(0)
  })

  it('deleting a document\'s only paragraph is found, then refused as emptying it', () => {
    const plan = planTextEdit({ current: '<p>Hello</p>', search: 'Hello', replace: '' })
    expect(plan.ok).toBe(false)
    expect(plan.refused).toBe(true)
    expect(plan.error).toMatch(/Refused/)
  })
})

describe('a replace across paragraphs', () => {
  it('puts the new words in the first block and drops the blocks it emptied', () => {
    const body = '<h2>Title</h2><p>Hello</p><p>world</p><p>End</p>'
    expect(planTextEdit({ current: body, search: 'Hello\nworld', replace: 'Hi' }).after).toBe('<h2>Title</h2><p>Hi</p><p>End</p>')
  })
})
