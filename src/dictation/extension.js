import { Extension } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { closeHistory } from '@tiptap/pm/history'
import { Fragment, Slice } from '@tiptap/pm/model'

export const dictationKey = new PluginKey('dictation')

const EMPTY = { ghost: null, last: null }

/** Words that keep their capital in the middle of a sentence. */
const KEEPS_CAPITAL = /^(I|I['’](m|ve|ll|d)|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|April|June|July|August|September|October|November|December|[A-Z]{2,})\b/

function ghostWidget({ text, partial, lead }) {
  const span = document.createElement('span')
  span.className = 'dictation-ghost'
  span.dataset.testid = 'dictation-ghost'
  span.setAttribute('aria-hidden', 'true')
  if (lead && (text || partial)) span.append(document.createTextNode(' '))
  if (text) span.append(document.createTextNode(text))
  if (partial) {
    const live = document.createElement('span')
    live.className = 'dictation-ghost__partial'
    live.textContent = text ? ` ${partial}` : partial
    span.append(live)
  }
  const caret = document.createElement('span')
  caret.className = 'dictation-ghost__caret'
  span.append(caret)
  return span
}

/**
 * Live words show as grey ghost text at the caret while you speak; nothing
 * is written to the note until you stop. The last dictation's range is kept
 * so "Show original" can swap the tidied text for exactly what was heard.
 */
export const Dictation = Extension.create({
  name: 'dictation',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: dictationKey,
      state: {
        init: () => EMPTY,
        apply(tr, value) {
          let next = value
          const meta = tr.getMeta(dictationKey)
          if (tr.docChanged) {
            // Show original lasts until you write something else; undo and redo keep it.
            const keepLast = meta || tr.getMeta('history$')
            next = {
              ghost: next.ghost && { ...next.ghost, from: tr.mapping.map(next.ghost.from, 1), to: tr.mapping.map(next.ghost.to, 1) },
              last: keepLast && next.last ? { ...next.last, from: tr.mapping.map(next.last.from, 1) } : null,
            }
          }
          if (meta) next = { ...next, ...meta }
          return next
        },
      },
      props: {
        attributes(state) {
          return dictationKey.getState(state).ghost ? { class: 'is-dictating' } : {}
        },
        decorations(state) {
          const { ghost } = dictationKey.getState(state)
          if (!ghost) return null
          const lead = fitToContext(state.doc, ghost.from, ghost.to)('x').startsWith(' ')
          return DecorationSet.create(state.doc, [
            Decoration.widget(ghost.to, () => ghostWidget({ ...ghost, lead }), { side: 1, key: `ghost:${lead}|${ghost.text}|${ghost.partial}` }),
          ])
        },
      },
    })]
  },
})

function setMeta(editor, meta) {
  if (!editor || editor.isDestroyed) return
  editor.view.dispatch(editor.state.tr.setMeta(dictationKey, meta).setMeta('addToHistory', false))
}

/** Starts live words at the selection; the dictation replaces it on stop. */
export function beginGhost(editor) {
  const { from, to } = editor.state.selection
  setMeta(editor, { ghost: { from, to, text: '', partial: '' } })
}

export function updateGhost(editor, { text = '', partial = '' }) {
  const ghost = editor && !editor.isDestroyed && dictationKey.getState(editor.state)?.ghost
  if (ghost && (ghost.text !== text || ghost.partial !== partial)) setMeta(editor, { ghost: { ...ghost, text, partial } })
}

export function clearGhost(editor) {
  if (editor && !editor.isDestroyed && dictationKey.getState(editor.state)?.ghost) setMeta(editor, { ghost: null })
}

/** Fits dictated text between `from` and `to`: spacing, and a lower-case start mid-sentence. */
export function fitToContext(doc, from, to = from) {
  const $from = doc.resolve(from)
  const $to = doc.resolve(to)
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc')
  const after = $to.parent.textBetween($to.parentOffset, $to.parent.content.size, undefined, '\ufffc')
  return fitText(before, after)
}

/** The same fit for plain text, given what comes before and after the caret. */
export function fitText(before, after) {
  const midSentence = before.trim() !== '' && !/[.?!:]["'”’)\]]?$/.test(before.trimEnd())
  return (text) => {
    let out = text
    if (midSentence && !KEEPS_CAPITAL.test(out)) out = out.charAt(0).toLowerCase() + out.slice(1)
    if (/\S$/.test(before)) out = ` ${out}`
    if (/^[\p{L}\p{N}]/u.test(after)) out = `${out} `
    return out
  }
}

/** Plain text only: model output is never parsed as HTML or Markdown. */
function replaceText(tr, from, to, text) {
  if (!/\r?\n\s*\r?\n/.test(text)) return tr.insertText(text, from, to)
  const paragraphs = text.split(/\r?\n\s*\r?\n/).map((part) =>
    tr.doc.type.schema.nodes.paragraph.create(null, part ? tr.doc.type.schema.text(part) : null))
  return tr.replaceRange(from, to, new Slice(Fragment.fromArray(paragraphs), 1, 1))
}

/**
 * Writes a dictation as two undo steps: first exactly what was heard, then
 * the tidied text over it. One ⌘Z brings back the original.
 */
export function insertDictation(editor, { raw, cleaned, via }) {
  if (!editor || editor.isDestroyed || !raw) return
  const ghost = dictationKey.getState(editor.state)?.ghost
  const size = editor.state.doc.content.size
  const pos = Math.min(ghost?.from ?? editor.state.selection.from, size)
  const replaced = Math.max(pos, Math.min(ghost?.to ?? editor.state.selection.to, size))
  const fit = fitToContext(editor.state.doc, pos, replaced)
  const rawText = fit(raw)
  const cleanText = fit(cleaned || raw)

  let tr = closeHistory(replaceText(editor.state.tr, pos, replaced, rawText))
  let end = tr.mapping.map(replaced, 1)
  tr.setMeta(dictationKey, { ghost: null, last: null })
  editor.view.dispatch(tr)
  const rawSlice = editor.state.doc.slice(pos, end)

  if (cleanText !== rawText) {
    tr = closeHistory(replaceText(editor.state.tr, pos, end, cleanText)).setMeta(dictationKey, {})
    end = tr.mapping.map(end, 1)
    editor.view.dispatch(tr)
  }
  const last = cleanText !== rawText ? { from: pos, raw: rawSlice, cleaned: editor.state.doc.slice(pos, end), via } : null
  editor.view.dispatch(closeHistory(editor.state.tr
    .setSelection(TextSelection.create(editor.state.doc, end))
    .setMeta(dictationKey, { last })
    .setMeta('addToHistory', false)))
}

/** Which version of the last dictation is in the note now: 'cleaned', 'raw', or null once edited away. */
export function lastDictation(state) {
  const last = dictationKey.getState(state)?.last
  if (!last) return null
  const at = (slice) => last.from + slice.size <= state.doc.content.size
    && state.doc.slice(last.from, last.from + slice.size).eq(slice)
  if (at(last.cleaned)) return { showing: 'cleaned', via: last.via }
  if (at(last.raw)) return { showing: 'raw', via: last.via }
  return null
}

export function toggleOriginal(editor) {
  const last = dictationKey.getState(editor.state)?.last
  const now = lastDictation(editor.state)
  if (!last || !now) return
  const [from, to] = now.showing === 'cleaned' ? [last.cleaned, last.raw] : [last.raw, last.cleaned]
  editor.view.dispatch(closeHistory(editor.state.tr.replaceRange(last.from, last.from + from.size, to)).setMeta(dictationKey, {}))
}
