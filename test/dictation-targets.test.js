// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Dictation, beginGhost, insertDictation, lastDictation } from '../src/dictation/extension.js'
import { focusedTarget, isLive, oneParagraph, ops, registerTarget, spliceText } from '../src/dictation/targets.js'

let editor
const cleanups = []
afterEach(() => {
  editor?.destroy()
  editor = null
  while (cleanups.length) cleanups.pop()()
  document.body.innerHTML = ''
})

describe('spliceText', () => {
  it('fits a dictation mid-sentence and over a selection', () => {
    expect(spliceText('We should', 9, 9, 'Ship it.')).toEqual({ value: 'We should ship it.', fitted: ' ship it.' })
    expect(spliceText('Plan: X then', 6, 7, 'Friday')).toEqual({ value: 'Plan: Friday then', fitted: 'Friday' })
  })

  it('keeps blank lines between paragraphs', () => {
    const { value } = spliceText('', 0, 0, 'The demo went well.\n\nAlso, the budget is fine.')
    expect(value).toBe('The demo went well.\n\nAlso, the budget is fine.')
  })
})

describe('oneParagraph', () => {
  it('turns paragraph breaks into spaces for single-idea labels', () => {
    expect(oneParagraph('The demo went well.\n\nAlso, the budget is fine.')).toBe('The demo went well. Also, the budget is fine.')
    expect(oneParagraph('one\ntwo')).toBe('one two')
  })
})

describe('editor targets', () => {
  it('replaces the selection the dictation started on, as two undo steps', () => {
    editor = new Editor({ extensions: [StarterKit.configure({ trailingNode: false }), Dictation], content: '<p>Ship on Monday please</p>' })
    editor.commands.setTextSelection({ from: 9, to: 15 })
    beginGhost(editor)
    insertDictation(editor, { raw: 'uh Friday', cleaned: 'Friday', via: 'local' })
    expect(editor.getText()).toBe('Ship on Friday please')
    expect(lastDictation(editor.state)?.showing).toBe('cleaned')
    editor.commands.undo()
    expect(editor.getText()).toBe('Ship on uh Friday please')
    editor.commands.undo()
    expect(editor.getText()).toBe('Ship on Monday please')
  })

  it('is a target only while registered and editable', () => {
    editor = new Editor({ element: document.body.appendChild(document.createElement('div')), extensions: [StarterKit, Dictation] })
    const target = { id: 't', kind: 'editor', editor, label: 'Sticky note' }
    const unregister = registerTarget(target)
    editor.view.dom.focus()
    expect(focusedTarget(editor.view.dom)).toBe(target)
    editor.setEditable(false)
    expect(isLive(target)).toBe(false)
    editor.setEditable(true)
    unregister()
    expect(isLive(target)).toBe(false)
    expect(focusedTarget(editor.view.dom)).toBe(null)
  })
})

describe('text targets', () => {
  function textarea(value) {
    const el = document.body.appendChild(document.createElement('textarea'))
    el.value = value
    const target = { id: 'em', kind: 'text', label: 'Em', getElement: () => el, setValue: vi.fn((v) => { el.value = v }) }
    cleanups.push(registerTarget(target))
    return { el, target }
  }

  it('lands the tidied text at the caret and toggles to what was said', async () => {
    const { el, target } = textarea('Note: ')
    el.setSelectionRange(6, 6)
    ops(target).begin(target)
    await ops(target).insert(target, { raw: 'um ship the the journal', cleaned: 'Ship the journal.', via: 'em' })
    expect(el.value).toBe('Note: Ship the journal.')
    expect(ops(target).last(target)).toEqual({ showing: 'cleaned', via: 'em' })
    ops(target).toggle(target)
    expect(el.value).toBe('Note: um ship the the journal')
    expect(ops(target).last(target)?.showing).toBe('raw')
    ops(target).toggle(target)
    expect(el.value).toBe('Note: Ship the journal.')
  })

  it('stops offering Show original once the text is edited away', async () => {
    const { el, target } = textarea('')
    ops(target).begin(target)
    await ops(target).insert(target, { raw: 'uh hi', cleaned: 'Hi.', via: 'local' })
    el.value = 'Something else'
    expect(ops(target).last(target)).toBe(null)
  })

  it('is not a target while disabled', () => {
    const { el, target } = textarea('')
    el.focus()
    expect(focusedTarget(el)).toBe(target)
    el.disabled = true
    expect(focusedTarget(el)).toBe(null)
  })
})
