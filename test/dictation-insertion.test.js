// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Dictation, beginGhost, insertDictation, lastDictation, toggleOriginal } from '../src/dictation/extension.js'

let editor
afterEach(() => editor?.destroy())

function createEditor(content = '<p></p>') {
  editor = new Editor({ extensions: [StarterKit.configure({ trailingNode: false }), Dictation], content })
  editor.commands.setTextSelection(1)
  return editor
}

describe('dictation paragraph insertion', () => {
  const raw = 'the demo went well also the budget is fine'
  const cleaned = 'The demo went well.\n\nAlso, the budget is fine.'

  it('writes real paragraphs and preserves original/cleaned toggles and undo', () => {
    createEditor()
    beginGhost(editor)
    insertDictation(editor, { raw, cleaned, via: 'em' })
    const html = '<p>The demo went well.</p><p>Also, the budget is fine.</p>'
    expect(editor.getHTML()).toBe(html)
    expect(lastDictation(editor.state)).toEqual({ showing: 'cleaned', via: 'em' })
    editor.commands.undo()
    expect(editor.getText()).toBe(raw)
    expect(lastDictation(editor.state)?.showing).toBe('raw')
    editor.commands.redo()
    expect(editor.getHTML()).toBe(html)
    toggleOriginal(editor)
    expect(editor.getHTML()).toBe(`<p>${raw}</p>`)
    toggleOriginal(editor)
    expect(editor.getHTML()).toBe(html)
    editor.commands.insertContent(' Done.')
    expect(lastDictation(editor.state)).toBe(null)
  })

  it('inserts paragraphs between surrounding text without interpreting HTML', () => {
    createEditor('<p>Before: after</p>')
    editor.commands.setTextSelection(8)
    beginGhost(editor)
    insertDictation(editor, { raw, cleaned: 'The <demo> went well.\n\nAlso, the budget is fine.', via: 'em' })
    expect(editor.getHTML()).toBe('<p>Before: The &lt;demo&gt; went well.</p><p>Also, the budget is fine. after</p>')
    toggleOriginal(editor)
    expect(editor.getText()).toBe(`Before: ${raw} after`)
  })

  it('preserves paragraph structure when cleanup is off', () => {
    createEditor()
    beginGhost(editor)
    insertDictation(editor, { raw: cleaned, cleaned, via: 'off' })
    expect(editor.state.doc.childCount).toBe(2)
    expect(lastDictation(editor.state)).toBe(null)
    editor.commands.undo()
    expect(editor.getText()).toBe('')
  })
})
