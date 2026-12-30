/**
 * Written shapes: the docs, cards, stickies and text the Notes pane can open.
 *
 * Each board's journal is a document shape on HIDDEN_PAGE_ID. No board has a
 * page with that id, and the canvas only draws, hit-tests, selects and fits
 * shapes on the current page, so the journal stays off the board while it is
 * still saved with it and Em can read and edit it. Pinning moves it onto the
 * current page.
 */
import { markdownToSafeHtml } from './markdownToSafeHtml.js'
import { normalizeAuthoredRichHtml } from './normalizeRichHtml.js'
import { applyContentRichness, defaultNoteVariant, richnessForShape } from './stickyRichness.js'

export const HIDDEN_PAGE_ID = 'a6-hidden'
export const JOURNAL_KIND = 'board-journal'
export const JOURNAL_TITLE = 'Board journal'

/** 'doc' | 'card' | 'sticky' | 'text', or null for shapes that hold no writing. */
export function writtenKind(shape) {
  if (shape?.type === 'document') return 'doc'
  if (shape?.type === 'text') return 'text'
  if (shape?.type === 'note') return richnessForShape(shape) === 'sticky' ? 'sticky' : 'card'
  return null
}

export const isJournal = (shape) => shape?.meta?.a6Kind === JOURNAL_KIND

export const WRITTEN_FONTS = ['sans', 'serif', 'mono']

/**
 * 'sans' | 'serif' | 'mono': the family a written shape is set in. A saved
 * choice wins. Otherwise the shape keeps the face it has always shown where
 * it lives: stickies on the board and older journals in the Notes pane were
 * serif; docs, cards and text were sans. New docs and journals save 'sans'.
 */
export function writtenFont(shape) {
  const chosen = shape?.props?.fontFamily
  if (WRITTEN_FONTS.includes(chosen)) return chosen
  if (shape?.type === 'note') return defaultNoteVariant(shape.props) === 'sticky' ? 'serif' : 'sans'
  return isJournal(shape) ? 'serif' : 'sans'
}
export const isHiddenShape = (shape) => shape?.pageId === HIDDEN_PAGE_ID

export function findJournal(shapes) {
  return Object.values(shapes || {}).find(isJournal) || null
}

/**
 * The journal a board gets the first time it needs one, for both doors: the
 * Notes pane (src/services/notesPane.js) and Em (boardEngine.js). `box` only
 * matters if the journal is pinned later: nothing draws it before that.
 */
export function newJournal({ content = '', box = { x: 0, y: 0, w: 440, h: 600 } } = {}) {
  return {
    type: 'document',
    pageId: HIDDEN_PAGE_ID,
    ...box,
    props: { title: JOURNAL_TITLE, content, fontFamily: 'sans' },
    meta: { a6Kind: JOURNAL_KIND },
  }
}

/** The props that add `html` after what a written shape already says. */
export const propsWithMore = (shape, html) => writtenProps(shape, `${shapeHtml(shape)}${html}`)

/**
 * The shapes with one journal. A redo can bring back the journal Em started
 * after the Notes pane made a new one: `keptId` stays, and what the other one
 * says goes after its own words.
 */
export function withOneJournal(shapes, keptId) {
  const others = Object.values(shapes).filter((shape) => isJournal(shape) && shape.id !== keptId)
  if (!others.length || !isJournal(shapes[keptId])) return shapes
  const next = { ...shapes }
  for (const other of others) {
    const kept = next[keptId]
    next[keptId] = { ...kept, props: { ...kept.props, ...propsWithMore(kept, shapeHtml(other)) } }
    delete next[other.id]
  }
  return next
}

/** A step that writes to the board's journal, and starts it when the board has none (applyJournal in boardEngine.js). */
export const isJournalStep = (step) => step?.actionType === 'create' && step.params?.config?.journal === true

const TASK_LIST_RE = /<ul>((?:<li>\[[ xX]\](?:(?!<\/li>)[\s\S])*<\/li>)+)<\/ul>/g
const TASK_ITEM_RE = /<li>\[([ xX])\]\s*((?:(?!<\/li>)[\s\S])*)<\/li>/g

/** Markdown as editor HTML, keeping "- [ ]" task lists and "> " quotes. */
export function markdownToWrittenHtml(markdown) {
  return markdownToSafeHtml(markdown, { taskLists: false })
    .replace(TASK_LIST_RE, (_, items) => `<ul data-type="taskList">${items.replace(TASK_ITEM_RE,
      (_item, mark, text) => `<li data-type="taskItem" data-checked="${mark !== ' '}"><p>${text}</p></li>`)}</ul>`)
    .replace(/<p>&gt;\s?((?:(?!<\/p>)[\s\S])*)<\/p>/g, '<blockquote><p>$1</p></blockquote>')
}

/** The shape's body as HTML, the way its canvas face shows it. */
export function shapeHtml(shape) {
  const props = shape?.props || {}
  if (shape?.type === 'document') return props.htmlContent || props.content || ''
  return props.htmlContent || (props.content ? markdownToWrittenHtml(props.content) : '')
}

export function htmlToPlain(html) {
  return String(html || '')
    .replace(/<\/(td|th)>\s*<(td|th)/gi, '\t<$2')
    .replace(/<\/(p|h[1-6]|li|blockquote|tr)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function shapePlain(shape) {
  if (shape?.type !== 'document' && !shape?.props?.htmlContent) return String(shape?.props?.content || '').trim()
  return htmlToPlain(shapeHtml(shape))
}

export function shapeTitle(shape) {
  if (isJournal(shape)) return JOURNAL_TITLE
  const title = shape?.type === 'document' ? String(shape.props?.title || '').trim() : ''
  if (title) return title
  const firstLine = shapePlain(shape).split('\n').find((line) => line.trim())
  return firstLine ? firstLine.replace(/^[#>*\-\s]+/, '').slice(0, 80) : 'Untitled'
}

/** Props that store `html` on `shape` the way its own canvas editor would. */
export function writtenProps(shape, html) {
  if (shape?.type === 'document') {
    return shape.props?.htmlContent ? { content: html, htmlContent: '' } : { content: html }
  }
  const htmlContent = normalizeAuthoredRichHtml(html)
  // Sticky richness can drop htmlContent; clear it so an older rich body does not linger.
  return {
    htmlContent: '',
    ...applyContentRichness({ content: htmlToPlain(htmlContent), htmlContent }, richnessForShape(shape), { authored: true }),
  }
}
