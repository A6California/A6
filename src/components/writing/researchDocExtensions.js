/**
 * TipTap extensions that let a research report survive the editor schema.
 *
 * Canvas documents are live TipTap editors, and TipTap drops anything its schema does not
 * declare. Without these, `setContent` would silently strip:
 *   - `<sup class="a6-cite">` citation markers (no superscript mark in StarterKit)
 *   - `class` on paragraphs / blockquotes (the annotation vocabulary)
 *   - `id="src-N"` on source list items (the citation validation target)
 *   - `<span class="a6-cite-sep">` separators in multi-source markers
 *
 * The class allowlist mirrors `ALLOWED_RESEARCH_CLASSES` in
 * `server/agent-v2/capabilities/research.js`. Both sides filter independently — the server so
 * model-authored HTML cannot introduce arbitrary styling hooks, the client so hand-edited or
 * pasted content cannot either.
 *
 * Note on mark nesting: TipTap/ProseMirror serializes overlapping marks with `link` outside
 * `superscript`, so assembler HTML `<sup class="a6-cite"><a>1</a></sup>` becomes
 * `<a><sup class="a6-cite">1</sup></a>` on the canvas. CSS in `writing.css` styles TipTap's
 * DOM (`a:has(> .a6-cite)`), not only the assembler nesting.
 */

import { Extension, Mark, Node, mergeAttributes } from '@tiptap/core'

export const ALLOWED_RESEARCH_CLASSES = [
  'a6-doc-meta',
  'a6-callout',
  'a6-pullquote',
  'a6-margin-note',
  'a6-cite',
  'a6-cite-sep',
  'a6-sources',
]

const ALLOWED = new Set(ALLOWED_RESEARCH_CLASSES)
const SRC_ID_RE = /^src-\d+$/

function keepAllowedClasses(value) {
  const kept = String(value || '')
    .split(/\s+/)
    .filter((c) => ALLOWED.has(c))
  return kept.length ? kept.join(' ') : null
}

const classAttribute = {
  default: null,
  parseHTML: (el) => keepAllowedClasses(el.getAttribute('class')),
  renderHTML: (attrs) => (attrs.class ? { class: attrs.class } : {}),
}

/**
 * Preserve the annotation class vocabulary on block nodes, and `id="src-N"` on list items.
 */
export const ResearchDocAttributes = Extension.create({
  name: 'researchDocAttributes',

  addGlobalAttributes() {
    return [
      {
        types: ['paragraph', 'blockquote', 'heading', 'bulletList', 'orderedList'],
        attributes: { class: classAttribute },
      },
      {
        types: ['listItem'],
        attributes: {
          id: {
            default: null,
            parseHTML: (el) => {
              const id = el.getAttribute('id') || ''
              return SRC_ID_RE.test(id) ? id : null
            },
            renderHTML: (attrs) => (attrs.id ? { id: attrs.id } : {}),
          },
        },
      },
      {
        // Citation markers are links whose `title` is the hover preview ("Title — publisher").
        // StarterKit's Link mark drops `title`, which would silently remove the preview.
        types: ['link'],
        attributes: {
          title: {
            default: null,
            parseHTML: (el) => el.getAttribute('title') || null,
            renderHTML: (attrs) => (attrs.title ? { title: attrs.title } : {}),
          },
        },
      },
    ]
  },
})

/**
 * Superscript mark — carries the `a6-cite` citation markers.
 */
export const Superscript = Mark.create({
  name: 'superscript',

  parseHTML() {
    return [{ tag: 'sup' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['sup', mergeAttributes(HTMLAttributes), 0]
  },

  addAttributes() {
    return { class: classAttribute }
  },
})

/**
 * Hairline comma between numbers in a multi-source citation marker.
 * Without this mark, TipTap unwraps the span and the separator loses `.a6-cite-sep` styling
 * (and often inherits the surrounding `a6-cite` superscript instead).
 */
export const CiteSep = Mark.create({
  name: 'citeSep',

  inclusive: false,

  parseHTML() {
    return [{ tag: 'span.a6-cite-sep' }]
  },

  renderHTML() {
    return ['span', { class: 'a6-cite-sep' }, 0]
  },
})

const alignAttribute = {
  default: null,
  parseHTML: (el) => {
    const align = el.style?.textAlign
    return ['left', 'center', 'right'].includes(align) ? align : null
  },
  renderHTML: (attrs) => (attrs.textAlign ? { style: `text-align:${attrs.textAlign}` } : {}),
}

/**
 * Tables (a pipe table Em writes, a table pasted in), kept as tables while a card
 * or document is open for editing. A schema only: cells are plain text blocks;
 * rows and columns are not edited from the toolbar.
 */
export const TableNode = Node.create({
  name: 'table',
  group: 'block',
  content: 'tableSection+',
  isolating: true,
  parseHTML: () => [{ tag: 'table' }],
  renderHTML: ({ HTMLAttributes }) => ['table', mergeAttributes(HTMLAttributes, { class: 'a6-table' }), 0],
})

export const TableSection = Node.create({
  name: 'tableSection',
  content: 'tableRow+',
  addAttributes: () => ({ kind: { default: 'tbody', parseHTML: (el) => el.tagName.toLowerCase() } }),
  parseHTML: () => [{ tag: 'thead' }, { tag: 'tbody' }],
  renderHTML: ({ node, HTMLAttributes }) => [node.attrs.kind === 'thead' ? 'thead' : 'tbody', HTMLAttributes, 0],
})

export const TableRow = Node.create({
  name: 'tableRow',
  content: '(tableCell | tableHeader)+',
  parseHTML: () => [{ tag: 'tr' }],
  renderHTML: ({ HTMLAttributes }) => ['tr', HTMLAttributes, 0],
})

export const TableCell = Node.create({
  name: 'tableCell',
  content: 'inline*',
  isolating: true,
  addAttributes: () => ({ textAlign: alignAttribute }),
  parseHTML: () => [{ tag: 'td' }],
  renderHTML: ({ HTMLAttributes }) => ['td', HTMLAttributes, 0],
})

export const TableHeader = Node.create({
  name: 'tableHeader',
  content: 'inline*',
  isolating: true,
  addAttributes: () => ({ textAlign: alignAttribute }),
  parseHTML: () => [{ tag: 'th' }],
  renderHTML: ({ HTMLAttributes }) => ['th', HTMLAttributes, 0],
})

/** The table schema: register with the other writing extensions. */
export const tableExtensions = [TableNode, TableSection, TableRow, TableCell, TableHeader]

/** Both extensions, in the order editors should register them. */
export const researchDocExtensions = [ResearchDocAttributes, Superscript, CiteSep, ...tableExtensions]
