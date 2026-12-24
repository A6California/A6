// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { getSchema } from '@tiptap/core'
import { DOMParser as PMDOMParser } from '@tiptap/pm/model'
import { htmlWithRealLists, markdownToRichHtml, markdownWithRealLists } from './realLists.js'
import { inlineRichExtensions } from '../shapes/inlineRichSchema.js'
import { sanitizeRichHtml } from './sanitizeRichHtml.js'
import { createCanvasAdapter } from '../adapters/canvasActionsAdapter.js'
import { useCanvasStore } from '../core/store.js'
import { executeEmCanvasAction } from '../../services/museCanvasActionExecutor.js'
import { bridgeOnBoard } from '../../../test/support/bridgeOnBoard.js'

const todo = (checked, text) =>
  `<li data-type="taskItem" data-checked="${checked}" class="task-item"><label><input type="checkbox"${checked ? ' checked="checked"' : ''}><span></span></label><div><p>${text}</p></div></li>`
const todos = (...items) => `<ul data-type="taskList" class="task-list">${items.join('')}</ul>`

// The list in Espen's screenshot (2026-12-01): one real bullet, the rest typed.
const BROKEN_AGENDA =
  "<p>Today's agenda</p><p>@ work</p><ul><li><p>• list of designers</p></li></ul>" +
  '<p>• mapping the planning process</p><p>• audit current prototype</p><p>@ home</p><p>• workout</p><p>• book dentist</p>'

describe('typed list marks read as the list they name', () => {
  it('reads boxes and bullets in Markdown as Markdown lists', () => {
    expect(markdownWithRealLists('☐ a\n☑ b\n• c\n- • d\n[ ] e\nplain')).toBe('- [ ] a\n- [x] b\n- c\n- d\n- [ ] e\nplain')
  })

  it('turns "- [ ]" and typed boxes into a to-do list the editor writes', () => {
    expect(markdownToRichHtml('- [ ] call Sam\n- [x] book dentist')).toBe(todos(todo(false, 'call Sam'), todo(true, 'book dentist')))
    expect(markdownToRichHtml('☐ call Sam\n✅ book dentist')).toBe(todos(todo(false, 'call Sam'), todo(true, 'book dentist')))
  })

  it('keeps bullets and numbers as they were', () => {
    expect(markdownToRichHtml('- a\n- b')).toBe('<ul><li>a</li><li>b</li></ul>')
    expect(markdownToRichHtml('1. a\n2. b')).toBe('<ol><li>a</li><li>b</li></ol>')
  })

  it('repairs the screenshot: typed bullets become one real list, with no doubled bullet', () => {
    expect(htmlWithRealLists(BROKEN_AGENDA)).toBe(
      "<p>Today's agenda</p><p>@ work</p><ul><li><p>list of designers</p></li><li><p>mapping the planning process</p></li>" +
      '<li><p>audit current prototype</p></li></ul><p>@ home</p><ul><li><p>workout</p></li><li><p>book dentist</p></li></ul>',
    )
  })

  it('a box typed into a bulleted list makes it a to-do list; a bullet typed into a to-do list makes it bullets', () => {
    const tasked = htmlWithRealLists('<ul><li><p>☐ a</p></li><li><p>b</p></li></ul>')
    expect(tasked).toBe(todos(todo(false, 'a'), todo(false, 'b')))
    expect(htmlWithRealLists(tasked.replace('<p>a</p>', '<p>• a</p>'))).toBe('<ul><li><p>a</p></li><li><p>b</p></li></ul>')
  })

  it('ticks an item when a done box is typed on it', () => {
    const list = todos(todo(false, 'a'), todo(false, 'b'))
    expect(htmlWithRealLists(list.replace('<p>b</p>', '<p>☑ b</p>'))).toBe(todos(todo(false, 'a'), todo(true, 'b')))
  })

  it('leaves text with no typed mark at a line start alone', () => {
    const html = '<p>A • in the middle</p><ul><li><p>plain</p></li></ul>'
    expect(htmlWithRealLists(html)).toBe(html)
  })

  it('writes to-dos the text editor parses as to-dos, and the sanitizer keeps', () => {
    const html = markdownToRichHtml('- [ ] a\n- [x] b')
    expect(sanitizeRichHtml(html)).toContain('data-type="taskItem"')
    const schema = getSchema(inlineRichExtensions())
    const dom = new window.DOMParser().parseFromString(html, 'text/html').body
    const doc = PMDOMParser.fromSchema(schema).parse(dom).toJSON()
    expect(doc.content[0].type).toBe('taskList')
    expect(doc.content[0].content.map((item) => item.attrs.checked)).toEqual([false, true])
  })

  it('stickies keep marks only: no to-do lists in their schema', () => {
    const names = getSchema(inlineRichExtensions({ sticky: true })).spec.nodes
    expect(names.get('taskList')).toBeUndefined()
  })
})

describe('Em changing a list in a text frame', () => {
  beforeEach(() => useCanvasStore.getState().reset())

  const addText = (htmlContent) => useCanvasStore.getState().addShape({
    id: 't', type: 'text', x: 0, y: 0, w: 320, h: 300, props: { content: 'x', htmlContent },
  })

  it('a Markdown rewrite with "- [ ]" lands as a real to-do list', async () => {
    addText("<p>Today's agenda</p><ul><li><p>workout</p></li><li><p>book dentist</p></li></ul>")
    await executeEmCanvasAction(createCanvasAdapter(null), 'update', {
      id: 't', config: { content: "Today's agenda\n- [ ] workout\n- [ ] book dentist" },
    })
    const html = useCanvasStore.getState().shapes.t.props.htmlContent
    expect(html).toContain('data-type="taskList"')
    expect(html).not.toContain('[ ]')
  })

  it('a rewrite with typed boxes, then typed bullets, ends as a real bulleted list', async () => {
    addText("<p>Today's agenda</p><ul><li><p>workout</p></li><li><p>book dentist</p></li></ul>")
    const editor = createCanvasAdapter(null)
    await executeEmCanvasAction(editor, 'update', { id: 't', config: { content: "Today's agenda\n☐ workout\n☐ book dentist" } })
    expect(useCanvasStore.getState().shapes.t.props.htmlContent).toContain('data-type="taskList"')
    await executeEmCanvasAction(editor, 'update', { id: 't', config: { content: "Today's agenda\n• workout\n• book dentist" } })
    const html = useCanvasStore.getState().shapes.t.props.htmlContent
    expect(html).toContain('<ul><li>workout</li><li>book dentist</li></ul>')
    expect(html).not.toContain('•')
  })

  it('a typed bullet sent as HTML does not double the real one', async () => {
    addText('<ul><li><p>a</p></li></ul>')
    await executeEmCanvasAction(createCanvasAdapter(null), 'update', { id: 't', config: { htmlContent: '<ul><li><p>• a</p></li></ul>' } })
    expect(useCanvasStore.getState().shapes.t.props.htmlContent).toBe('<ul><li><p>a</p></li></ul>')
  })

  it('a sticky keeps a typed bullet as typed', async () => {
    useCanvasStore.getState().addShape({ id: 's', type: 'note', x: 0, y: 0, w: 200, h: 200, props: { variant: 'sticky', content: 'x' } })
    await executeEmCanvasAction(createCanvasAdapter(null), 'update', { id: 's', config: { content: '• a\n• b' } })
    const props = useCanvasStore.getState().shapes.s.props
    expect(props.htmlContent || props.content).toContain('• a')
  })

  it("Em's own copy of the board reads the marks the same way", async () => {
    addText('<ul><li><p>a</p></li></ul>')
    const { bridge, copy } = bridgeOnBoard()
    await bridge.applyCanvasBatch({ operations: [{ id: 'u', actionType: 'update', params: { id: 't', config: { htmlContent: '<ul><li><p>☐ a</p></li></ul>' } } }] })
    expect(copy.shapes.t.props.htmlContent).toBe(todos(todo(false, 'a')))
  })
})
