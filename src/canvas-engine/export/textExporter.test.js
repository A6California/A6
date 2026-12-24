// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { extractTextFromSelection } from './textExporter.js'

const store = () => useCanvasStore.getState()

describe('textExporter UX-31 fixes', () => {
  beforeEach(() => {
    store().reset()
  })

  it('emits each frame header once when a frame and its children are selected', () => {
    store().addShape({ id: 'f1', type: 'frame', x: 0, y: 0, w: 400, h: 300, props: { label: 'Sprint' } })
    store().addShape({ id: 'n1', type: 'note', parentId: 'f1', x: 20, y: 60, w: 120, h: 80, props: { content: 'Alpha' } })
    store().addShape({ id: 'n2', type: 'note', parentId: 'f1', x: 20, y: 180, w: 120, h: 80, props: { content: 'Beta' } })

    const md = extractTextFromSelection(['f1'], 'markdown')
    expect(md.match(/## Sprint/g)).toHaveLength(1)
    expect(md).toContain('Alpha')
    expect(md).toContain('Beta')

    const plain = extractTextFromSelection(['f1'], 'plain')
    expect(plain.match(/Sprint/g)).toHaveLength(1)

    // Child positioned above frame header still emits the frame label only once.
    store().addShape({ id: 'f2', type: 'frame', x: 500, y: 100, w: 300, h: 200, props: { label: 'TopChild' } })
    store().addShape({ id: 'n3', type: 'note', parentId: 'f2', x: 520, y: 40, w: 120, h: 60, props: { content: 'Above' } })
    expect(extractTextFromSelection(['f2'], 'markdown').match(/## TopChild/g)).toHaveLength(1)
    expect(extractTextFromSelection(['f2'], 'plain').match(/TopChild/g)).toHaveLength(1)
  })

  it('handles nested frames without repeating either frame heading', () => {
    store().addShape({ id: 'outer', type: 'frame', x: 0, y: 0, w: 500, h: 400, props: { label: 'Outer' } })
    store().addShape({ id: 'inner', type: 'frame', parentId: 'outer', x: 20, y: 60, w: 400, h: 260, props: { label: 'Inner' } })
    store().addShape({ id: 'leaf', type: 'note', parentId: 'inner', x: 40, y: 120, w: 120, h: 80, props: { content: 'Leaf' } })

    const md = extractTextFromSelection(['outer'], 'markdown')
    expect(md.match(/## Outer/g)).toHaveLength(1)
    expect(md.match(/## Inner/g)).toHaveLength(1)
    expect(md).toContain('Leaf')
  })

  it('serializes HTML tables as Markdown pipe tables and tab-separated plain rows', () => {
    const html = [
      '<table>',
      '<thead><tr><th style="text-align:left">Item</th><th style="text-align:right">Owner</th></tr></thead>',
      '<tbody><tr><td style="text-align:left"><strong>Launch</strong></td><td style="text-align:right">Ana | Ops</td></tr></tbody>',
      '</table>',
    ].join('')
    store().addShape({
      id: 'tbl',
      type: 'document',
      x: 0,
      y: 0,
      w: 400,
      h: 260,
      props: { title: 'Untitled', content: html },
    })

    const md = extractTextFromSelection(['tbl'], 'markdown')
    expect(md).toBe([
      '| Item | Owner |',
      '| :--- | ---: |',
      '| **Launch** | Ana \\| Ops |',
    ].join('\n'))

    const plain = extractTextFromSelection(['tbl'], 'plain')
    expect(plain).toBe('Item\tOwner\nLaunch\tAna | Ops')
    expect(plain).not.toContain('ItemOwnerLaunchAna')
  })

  it('makes plain text export block-aware across paragraphs, headings, lists, quotes, pre, and br', () => {
    const html = [
      '<h2>Heading</h2>',
      '<p>First</p>',
      '<p>Second<br>Line 2</p>',
      '<ul><li>One</li><li>Two</li></ul>',
      '<blockquote><p>Quoted</p></blockquote>',
      '<pre><code>  indent()\n  next()</code></pre>',
      '<p><strong>Bold</strong> <em>word</em></p>',
    ].join('')
    store().addShape({
      id: 'doc',
      type: 'document',
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      props: { title: 'Untitled', content: html },
    })

    const plain = extractTextFromSelection(['doc'], 'plain')
    expect(plain).toBe([
      'Heading',
      'First',
      'Second',
      'Line 2',
      'One',
      'Two',
      'Quoted',
      '  indent()',
      '  next()',
      'Bold word',
    ].join('\n'))
    expect(plain).not.toContain('FirstSecond')
  })

  it('preserves nested ul/ol and task list indentation in Markdown mode', () => {
    const html = [
      '<ul>',
      '<li>Parent<ul><li>Child A<ol><li>Grand 1</li><li>Grand 2</li></ol></li><li>Child B</li></ul></li>',
      '</ul>',
      '<ul data-type="taskList">',
      '<li data-checked="true"><div><p>Done</p><ul><li>Sub-bullet</li></ul></div></li>',
      '</ul>',
    ].join('')
    store().addShape({
      id: 'lists',
      type: 'document',
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      props: { title: 'Untitled', content: html },
    })

    const md = extractTextFromSelection(['lists'], 'markdown')
    expect(md).toBe([
      '- Parent',
      '  - Child A',
      '    1. Grand 1',
      '    2. Grand 2',
      '  - Child B',
      '',
      '- [x] Done',
      '  - Sub-bullet',
    ].join('\n'))
  })

  it('includes labeled primitives and skips unlabeled or whitespace-only primitives', () => {
    store().addShape({ id: 'p-labeled', type: 'primitive', x: 0, y: 0, w: 120, h: 60, props: { geo: 'rectangle', label: '  API Gateway  ' } })
    store().addShape({ id: 'p-empty', type: 'primitive', x: 0, y: 100, w: 120, h: 60, props: { geo: 'rectangle', label: '' } })
    store().addShape({ id: 'p-spaces', type: 'primitive', x: 0, y: 200, w: 120, h: 60, props: { geo: 'ellipse', label: '   ' } })

    expect(extractTextFromSelection(['p-labeled', 'p-empty', 'p-spaces'], 'markdown')).toBe('API Gateway')
    expect(extractTextFromSelection(['p-labeled', 'p-empty', 'p-spaces'], 'plain')).toBe('API Gateway')
    expect(extractTextFromSelection(['p-empty', 'p-spaces'], 'markdown')).toBe('')
  })
})
