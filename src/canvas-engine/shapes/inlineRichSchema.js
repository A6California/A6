/**
 * The TipTap schema for note/text shapes, shared by the inline editor and by
 * paste, so pasted text is stored in the shape it will have once you edit it.
 */
import { generateHTML, generateJSON } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import Highlight from '@tiptap/extension-highlight'
import { TextStyle } from '@tiptap/extension-text-style'
import Color from '@tiptap/extension-color'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import { highlightInkColor, isLegacyWhiteHighlight } from '../utils/textHighlightPalette'
import { Dictation } from '../../dictation/extension.js'
import { tableExtensions } from '../../components/writing/researchDocExtensions.js'

const A6Highlight = Highlight.extend({
  addAttributes() {
    const parent = this.parent?.() || {}
    const baseColor = parent.color || {}
    return {
      ...parent,
      color: {
        ...baseColor,
        parseHTML: (element) => {
          const raw = element.getAttribute('data-color') || element.style?.backgroundColor || null
          return raw && !isLegacyWhiteHighlight(raw) ? raw : null
        },
        renderHTML: (attributes) => {
          if (!attributes.color) return {}
          return {
            'data-color': attributes.color,
            style: `background-color: ${attributes.color}; color: ${highlightInkColor(attributes.color)}`,
          }
        },
      },
    }
  },
})

/**
 * @param {{ sticky?: boolean }} [options]
 */
export function inlineRichExtensions({ sticky = false } = {}) {
  return [
    StarterKit.configure({
      // Sticky: marks-only schema so H1/H2/lists cannot be authored or kept
      // (toolbar + stripper stay honest). Rich: headings/lists for cards/text
      // (A6-329 / canvas richness tiers).
      heading: sticky ? false : {},
      bulletList: sticky ? false : {},
      orderedList: sticky ? false : {},
      blockquote: false,
      codeBlock: false,
      horizontalRule: false,
      // Link clicks while editing place the caret; ⌘/Ctrl-click opens
      // (attachDocumentLinkActivation). Default openOnClick fights word-select.
      link: { openOnClick: false },
    }),
    A6Highlight.configure({
      multicolor: true,
      HTMLAttributes: { class: 'nce-mark' },
    }),
    TextStyle,
    Color.configure({ types: [TextStyle.name] }),
    Dictation,
    // Cards and text hold to-do lists, written as the Notes pane and documents write them.
    ...(sticky ? [] : [
      TaskList.configure({ HTMLAttributes: { class: 'task-list' } }),
      TaskItem.configure({ nested: true, HTMLAttributes: { class: 'task-item' } }),
    ]),
    // A table in a card stays a table while editing; stickies carry no tables.
    ...(sticky ? [] : tableExtensions),
  ]
}

let richExtensions = null

/**
 * Re-reads HTML through the rich text-shape schema. Blocks the editor cannot
 * hold (quotes, rules, code blocks) become the paragraphs it would turn them
 * into on first click, so display and edit show the same thing.
 * @param {string} html
 * @returns {string}
 */
export function fitHtmlToInlineEditor(html) {
  if (!html) return ''
  richExtensions ||= inlineRichExtensions()
  return generateHTML(generateJSON(html, richExtensions), richExtensions)
}
