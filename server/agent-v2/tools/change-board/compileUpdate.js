/**
 * Update-op compilation and inline text-edit extraction for change_board.
 */

import { heldByLock, lockStops } from '../../../../src/canvas-engine/core/boardLocks.js'
import { isVisuallyEmpty } from '../../../../src/utils/textEditTransform.js'
import { keepDocumentHead } from '../../../../src/canvas-engine/utils/documentHead.js'
import { hasMarkdownTable, markdownToSafeHtml } from '../../../../src/canvas-engine/utils/markdownToSafeHtml.js'
import { normalizeRichHtml } from '../../../../src/canvas-engine/utils/normalizeRichHtml.js'
import { preserveRichCardHtml } from '../../../../src/canvas-engine/utils/richRewrite.js'
import { defaultNoteVariant } from '../../../../src/canvas-engine/utils/stickyRichness.js'
import { frameLayoutAfterBatch, parseAutoLayout, parseLayoutItem } from '../changeBoardLayout.js'
import { isUnstartedJournal, journalStep } from '../boardJournal.js'
import { documentAddition } from '../editShapeContent.js'
import {
  MARK_TRANSFORM_BY_KIND,
  MARK_TYPES,
  STYLE_KEYS,
  TEXT_EDIT_TYPES,
  addToFrame,
  arrowStyleOf,
  documentBody,
  finite,
  frameNamed,
  idsOf,
  isDocumentType,
  lookOf,
  normalizeConnectAnchor,
  numbersOf,
  outOfFrame,
  plannedSize,
  quoted,
  stripFence,
} from './constants.js'

function markEditsFromSpecs(specs) {
  if (!Array.isArray(specs)) return []
  const edits = []
  for (const spec of specs) {
    if (!spec || typeof spec.text !== 'string' || !spec.text.trim()) continue
    const kind = MARK_TRANSFORM_BY_KIND[spec.style] ? spec.style : 'highlight'
    const color = typeof spec.color === 'string' && spec.color.trim() ? spec.color.trim() : undefined
    const occurrence = Number.isInteger(spec.occurrence) && spec.occurrence >= 0 ? spec.occurrence : undefined
    edits.push({ kind, value: spec.text, batched: true, ...(color ? { color } : {}), ...(occurrence != null ? { occurrence } : {}) })
  }
  return edits
}

function clearMarksEditOf(clearMarks) {
  if (clearMarks === true) return [{ kind: 'clear_marks', value: 'highlight', batched: true }]
  if (typeof clearMarks === 'string' && ['highlight', 'underline', 'all'].includes(clearMarks.toLowerCase())) {
    return [{ kind: 'clear_marks', value: clearMarks.toLowerCase(), batched: true }]
  }
  return []
}

/** append, clearMarks, bold, highlight, underline and marks on an update, as text edits to run after the board list. */
function textEditsOf(change) {
  const edits = [...clearMarksEditOf(change.clearMarks)]
  if (typeof change.append === 'string' && change.append.trim()) edits.push({ kind: 'append', value: change.append })
  const sharedColor = typeof change.markColor === 'string' && change.markColor.trim() ? change.markColor.trim() : null
  for (const kind of ['bold', 'highlight', 'underline']) {
    const words = (Array.isArray(change[kind]) ? change[kind] : [change[kind]]).filter((word) => typeof word === 'string' && word.trim())
    for (const word of words) edits.push({ kind, value: word, ...(sharedColor ? { color: sharedColor } : {}) })
  }
  return [...edits, ...markEditsFromSpecs(change.marks)]
}

/**
 * Look words, a frame exit and a find-and-replace go through the board's
 * style edit, as classic update_shape did: it says when a word did not land.
 */
function updateStyle(change) {
  const finds = typeof change.search === 'string' && change.search !== ''
  return {
    ...lookOf(change, STYLE_KEYS),
    ...(outOfFrame(change) ? { parentId: null } : {}),
    ...(finds ? { search: change.search, replace: typeof change.replace === 'string' ? change.replace : '' } : {}),
  }
}

/** Reads an update's arrow words, new text and look into `u`. False after naming a problem. */
function readUpdateLook(s, u) {
  const { change, n, what, ids } = u
  const line = arrowStyleOf(change)
  if (line.error) {
    s.problem(n, what, line.error)
    return false
  }
  // dash is drawn by shapes too; routing and ends only by arrows.
  if (Object.keys(line.style).some((key) => key !== 'dash')) {
    const notArrows = ids.filter((id) => s.typeOf(id) !== 'arrow')
    if (notArrows.length) {
      s.problem(n, what, `routing and arrowheads are for arrows; ${quoted(notArrows)} ${notArrows.length === 1 ? 'is not an arrow' : 'are not arrows'}.`)
      return false
    }
  }
  const newWords = [change.text, change.content].find((value) => typeof value === 'string' && !isVisuallyEmpty(value))
  const style = updateStyle(change)
  if (style.search && newWords) {
    s.problem(n, what, 'give either text (the whole new text) or search and replace (some words), not both.')
    return false
  }
  Object.assign(u, { line, newWords, style })
  return true
}

/** Queues an update's append, bold and highlight to run after the board list. False after naming a problem. */
function queueTextEdits(s, u) {
  const { change, n, what, ids } = u
  const partEdits = textEditsOf(change)
  u.partEdits = partEdits
  if (!partEdits.length) return true
  if (u.newWords) {
    s.problem(n, what, 'give either text (the whole new text) or append, bold or highlight, not both.')
    return false
  }
  const made = ids.filter((id) => !s.shapes[id])
  if (made.length) {
    s.problem(n, what, `append, bold and highlight work on items already on the board; ${quoted(made)} ${made.length === 1 ? 'is' : 'are'} new in this call, so give the whole text in its create.`)
    return false
  }
  const wrong = partEdits.flatMap((edit) => ids.filter((id) => !(edit.kind === 'append' ? TEXT_EDIT_TYPES : MARK_TYPES).has(s.shapes[id]?.type)).map((id) => `${edit.kind} on "${id}" (a ${s.shapes[id]?.type})`))
  if (wrong.length) {
    s.problem(n, what, `${wrong.join(', ')}: that item has no text to ${partEdits[0].kind === 'append' ? 'add to' : 'mark'}.`)
    return false
  }
  for (const id of ids) for (const edit of partEdits) s.textEdits.push({ change: n, what: `update "${id}"`, id, ...edit })
  s.counts.update += ids.length
  return true
}

/** New Mermaid or SVG code on an update, or null after naming the items that are not diagrams or SVG graphics. */
function updateSource(s, u) {
  const { change, n, what, ids } = u
  const rerender = typeof change.source === 'string' && change.source.trim()
  if (!rerender) return rerender
  const notDiagrams = ids.filter((id) => s.typeOf(id) !== 'computed')
  if (!notDiagrams.length) return rerender
  s.problem(n, what, `source is code for a diagram or SVG graphic; ${quoted(notDiagrams)} ${notDiagrams.length === 1 ? 'is not a diagram' : 'are not diagrams'}.`)
  return null
}

/** Validate autoLayout and layoutItem on an update; attaches per-id layout map onto `u`. */
function readUpdateLayoutFields(s, u, config) {
  const { change, n, what, ids } = u
  if (Object.prototype.hasOwnProperty.call(change, 'autoLayout')) {
    const notFrames = ids.filter((id) => s.typeOf(id) !== 'frame')
    if (notFrames.length) {
      s.problem(n, what, `autoLayout is only for frames; ${quoted(notFrames)} ${notFrames.length === 1 ? 'is not a frame' : 'are not frames'}.`)
      return false
    }
    const perId = new Map()
    for (const id of ids) {
      const parsed = parseAutoLayout(change.autoLayout, frameLayoutAfterBatch(s, id))
      if (parsed.error) { s.problem(n, what, parsed.error); return false }
      const nextLayout = parsed.clear ? null : parsed.layout
      perId.set(id, nextLayout)
      s.frameLayouts.set(id, nextLayout)
    }
    u.perIdLayout = perId
  }
  if (Object.prototype.hasOwnProperty.call(change, 'layoutItem')) {
    const parsed = parseLayoutItem(change.layoutItem)
    if (parsed.error) { s.problem(n, what, parsed.error); return false }
    config.layoutItem = parsed.clear ? null : parsed.item
  }
  return true
}

/** Reads what an update sets on each item into `u`: text, title, place, size, frame. False after naming a problem. */
function readUpdateConfig(s, u) {
  const { change, n, what } = u
  const rerender = updateSource(s, u)
  if (rerender === null) return false
  const config = {
    ...lookOf(change, ['dash', 'label']),
    // Explicit empty label hides a frame's label strip.
    ...(change.label === '' ? { label: '' } : {}),
    ...(rerender ? { source: stripFence(change.source) } : {}),
    ...u.line.style,
    // An empty string is not a rewrite: it would blank the item.
    ...(u.newWords ? { content: u.newWords } : {}),
    ...(typeof change.title === 'string' ? { title: change.title } : {}),
  }
  if (!readUpdateLayoutFields(s, u, config)) return false
  // An update that names a frame puts the items inside it, as move into does.
  const into = frameNamed(s, change, n, what)
  if (into === false) return false
  if (into) config.parentId = into
  Object.assign(config, numbersOf(change, ['x', 'y', 'w', 'h']))
  Object.assign(u, { rerender, config, into })
  return true
}

/** The config for one item; a rewritten document keeps its head and drops its older rich copy. */
function documentRewriteConfig(shape, config) {
  if (!isDocumentType(shape?.type) || typeof config.content !== 'string') return { ...config }
  const content = keepDocumentHead(shape?.props?.htmlContent || shape?.props?.content, documentBody(config.content))
  return { ...config, content, ...(shape?.props?.htmlContent ? { htmlContent: '' } : {}) }
}

/** A shape's words are its label: an update's text on a primitive speaks the vocabulary its create does. */
function primitiveTextAsLabel(shape, config) {
  if (shape?.type !== 'primitive' || typeof config.content !== 'string' || config.label !== undefined) return config
  const { content, ...rest } = config
  return { ...rest, label: content }
}

/** A rich card rewrite keeps its leading heading/table (or renders Markdown) instead of flattening to plain text. */
function cardRewriteConfig(shape, config) {
  if (shape?.type !== 'note' || defaultNoteVariant(shape?.props) === 'sticky') return config
  if (typeof config.content !== 'string' || config.htmlContent) return config
  const existingHtml = shape?.props?.htmlContent
  if (typeof existingHtml === 'string' && existingHtml) {
    const preserved = preserveRichCardHtml(existingHtml, config.content)
    return preserved ? { ...config, htmlContent: preserved } : config
  }
  if (hasMarkdownTable(config.content)) {
    return { ...config, htmlContent: normalizeRichHtml(markdownToSafeHtml(config.content)) }
  }
  return config
}

function boundEndShapeId(props, primary, legacy) {
  return props?.[primary]?.shapeId || props?.[legacy]?.boundShapeId || null
}

/** Apply fromAnchor / toAnchor updates on an existing arrow while preserving its bound shapeIds. */
function applyArrowAnchorUpdate(shape, config, change) {
  if (shape?.type !== 'arrow') return config
  const fromA = normalizeConnectAnchor(change.fromAnchor, 'fromAnchor').anchor
  const toA = normalizeConnectAnchor(change.toAnchor, 'toAnchor').anchor
  if (!fromA && !toA) return config
  const out = { ...config }
  const startId = boundEndShapeId(shape.props, 'startBinding', 'start')
  const endId = boundEndShapeId(shape.props, 'endBinding', 'end')
  if (fromA && startId) out.startBinding = { shapeId: startId, anchor: fromA }
  if (toA && endId) out.endBinding = { shapeId: endId, anchor: toA }
  return out
}

/** Will the board leave this item alone because it is locked? Then the rest of the change leaves it alone too. */
const leftAlone = (s, id) => heldByLock(s.shapes, id) && lockStops('update')

/** One item's update. A rewritten document also drops its older rich copy. */
function emitItemUpdate(s, u, id) {
  const { change, n, config, into, perIdLayout } = u
  const shape = s.shapes[id]
  const baseConfig = perIdLayout?.has(id) ? { ...config, layout: perIdLayout.get(id) } : config
  // A document shows htmlContent before content, so an older rich copy
  // is cleared with the rewrite or the board would keep the old body.
  const base = cardRewriteConfig(shape, primitiveTextAsLabel(shape, documentRewriteConfig(shape, baseConfig)))
  const forItem = applyArrowAnchorUpdate(shape, base, change)
  const operation = { id: `change-${n}-${id}`, actionType: 'update', params: { id, config: forItem } }
  s.emit(operation, n, `update "${id}"`, 'update')
  s.counts.update += 1
  if (leftAlone(s, id)) return
  // Inside the frame, unless the update gave the place itself.
  const placedByHand = finite(change.x) !== undefined || finite(change.y) !== undefined
  const index = Number.isInteger(change.index) && change.index >= 0 ? change.index : undefined
  if (into && id !== into) s.reparented.add(id)
  if (outOfFrame(change)) s.reparented.add(id)
  if (into && id !== into && !placedByHand) addToFrame(s, into, { id, size: plannedSize(shape, change), operation, ...(index !== undefined ? { index } : {}) })
}

function emitUpdate(s, u) {
  const { change, n, what, ids, style, config, partEdits, rerender, perIdLayout } = u
  const setsAnchors = change.fromAnchor != null || change.toAnchor != null
  const setsConfig = Object.keys(config).length > 0 || Boolean(perIdLayout?.size) || setsAnchors
  const setsStyle = Object.keys(style).length > 0
  if (!setsConfig && !setsStyle) {
    if (!partEdits.length) s.problem(n, what, 'update needs something to set: text, title, label, autoLayout, layoutItem, x, y, w, h, a look word such as color or fontSize, search and replace, append, bold, or an arrow\'s routing.')
    return
  }
  if (partEdits.length) s.counts.update -= ids.length
  const open = ids.filter((id) => !leftAlone(s, id))
  s.textEdits = s.textEdits.filter((edit) => edit.change !== n || open.includes(edit.id))
  // After the text: a rewrite refits a note and would reset its font size.
  const restyle = (targets, counted) => {
    if (setsStyle && targets.length) s.emit({ id: `change-${n}-look`, actionType: 'manipulate', params: { operation: 'style', targets, params: style } }, n, what, counted)
  }
  // With no other step the look names the locked items too, so the board can say it left them.
  if (!setsConfig) {
    restyle(ids, 'update')
    s.counts.update += ids.length
    return
  }
  for (const id of ids) emitItemUpdate(s, u, id)
  restyle(open)
  // New Mermaid or SVG code is drawn once it is saved.
  if (rerender && open.length) s.emit({ id: `change-${n}-render`, actionType: 'manipulate', params: { operation: 'render', targets: open } }, n, what)
}

/** What an update of a journal that is not started may say: its target and its words. */
const JOURNAL_START_KEYS = new Set(['op', 'operation', 'id', 'ids', 'target', 'targets', 'shapeId', 'shapeIds', 'append', 'text', 'content'])

/** The first write to the board's journal: one step, which starts it. */
function compileJournalStart(s, change, n, what) {
  const words = [change.append, change.text, change.content].filter((value) => typeof value === 'string' && !isVisuallyEmpty(value))
  const other = Object.keys(change).filter((key) => !JOURNAL_START_KEYS.has(key))
  if (words.length !== 1 || other.length) {
    s.problem(n, what, `this board has no journal yet, and it starts with words: give only append, with the text to put in it${other.length ? `. Leave out ${other.join(', ')}` : ''}.`)
    return
  }
  s.emit(journalStep(`change-${n}`, documentAddition(words[0])), n, what, 'update')
  s.counts.update += 1
}

export function compileUpdate(s, change, n, what) {
  const asked = idsOf(change)
  if (asked.length === 1 && !s.refs.has(asked[0]) && isUnstartedJournal(s.shapes, asked[0])) {
    compileJournalStart(s, change, n, what)
    return
  }
  if (!asked.length) {
    s.problem(n, what, 'update needs "id" or "ids".')
    return
  }
  const u = { change, n, what, ids: s.resolveAll(asked, n, what) }
  if (readUpdateLook(s, u) && queueTextEdits(s, u) && readUpdateConfig(s, u)) emitUpdate(s, u)
}
