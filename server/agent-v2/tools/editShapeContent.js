/**
 * edit_shape_content — Targeted search/replace edits on shape text,
 * or an atomic full-body replace when `content` is provided.
 *
 * The model sends small search/replace pairs; the server reads the full
 * content from the request-scoped store, applies replacements, and pushes
 * the result via clientBridge. This avoids stuffing 16k+ chars into a
 * single tool-call argument.
 *
 * A6-287: Prefer `content` for full sticky rewrites ("replace this note with…").
 * Search/replace chains often leave prior bullets, glue word boundaries, and
 * paste chat meta-instructions into the note body.
 *
 * A6-290: Document full-body replace is treated as destructive. Metadata /
 * dateline / typography tweaks must use `edits`. A wipe or structure-flattening
 * replace is refused unless `allowDestructiveReplace: true`.
 */

import { isVisuallyEmpty } from '../../../src/utils/textEditTransform.js'
import { markdownToWrittenHtml } from '../../../src/canvas-engine/utils/writtenShapes.js'
import { writeItemProps } from './boardStep.js'
import { isUnstartedJournal, startJournal, targetId } from './boardJournal.js'

const DOCUMENT_TYPES = new Set(['document', 'text-document'])
const DOCUMENT_MIN_BODY_FOR_GUARD = 120
const DOCUMENT_SHRINK_RATIO = 0.55
const DOCUMENT_WIPE_CHARS = 40

export const schema = {
  type: 'function',
  function: {
    name: 'edit_shape_content',
    description: `Edit text inside a note, text, document, or mind-map node.

**Documents (research briefs / papers):** Prefer \`edits\` search/replace for datelines,
metadata, typos, and short spans. Full \`content\` replace on a non-empty document is
blocked when it would wipe or flatten the body (A6-290). Only pass \`content\` for an
intentional whole-document rewrite, and set \`allowDestructiveReplace: true\`.

**Full replace (preferred for "replace this sticky / rewrite the note"):**
Pass \`content\` with the complete body the human should see on the board.
Do NOT include chat instructions (e.g. "when done, quote…", "put all three on that sticky").
This overwrites the prior body — it does not append.

**Append:** Pass \`append\` to add to the end of the body (a note, a running list, the board journal).
Markdown or HTML. Send only the new part; never paste the existing body back.

**Targeted edits:** Pass \`edits\` as search/replace pairs when fixing a typo or a short span.
By default only the first occurrence is replaced; set occurrence to 0 to replace ALL matches.

Examples:
- Full sticky replace: { content: "- Cost avoidance\\n- Trust/risk\\n- Next ask" }
- Add to a journal: { append: "## Friday\\n- [ ] Call Sam" }
- Fix a typo: { edits: [{ search: "teh", replace: "the" }] }
- Change a document dateline: { edits: [{ search: "<p class=\\"a6-doc-meta\\">Jul 31, 2026 · Research by A6</p>", replace: "<p class=\\"a6-doc-meta\\">Aug 1, 2026 · CFO prep brief</p>" }] }
- Bold a word in HTML: { edits: [{ search: "IDEO", replace: "<strong>IDEO</strong>" }] }
- Delete a sentence: { edits: [{ search: "Remove this sentence.", replace: "" }] }
- Replace all: { edits: [{ search: "old term", replace: "new term", occurrence: 0 }] }
- Intentional full document rewrite: { content: "<h1>…</h1>…full HTML…", allowDestructiveReplace: true }`,
    parameters: {
      type: 'object',
      properties: {
        shapeId: {
          type: 'string',
          description: 'Internal ID of the shape to edit (from scene graph or read_shape_content).',
        },
        content: {
          type: 'string',
          description:
            'Full replacement body for the shape. Preferred for sticky/note rewrites. On documents, refused when it would wipe or flatten structure unless allowDestructiveReplace is true. Plain text, Markdown, or HTML; do not include chat meta-instructions.',
        },
        append: {
          type: 'string',
          description: 'Text to add at the end of the body: Markdown or HTML, only the new part. Ignored when `content` is provided.',
        },
        edits: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              search: { type: 'string', description: 'Text to find in the shape content.' },
              replace: { type: 'string', description: 'Replacement text.' },
              occurrence: {
                type: 'number',
                description: 'Which occurrence to replace (1-based). 0 = replace ALL. Default: 1 (first match only).',
              },
            },
            required: ['search', 'replace'],
          },
          description: 'Array of search/replace operations to apply in order. Preferred for document metadata/dateline edits. Ignored when `content` or `append` is provided.',
        },
        allowDestructiveReplace: {
          type: 'boolean',
          description:
            'Required to clear a non-empty body, or to wipe/flatten a document (A6-290 / A6-448). Targeted edits should use `edits` instead.',
        },
        caseSensitive: {
          type: 'boolean',
          description: 'Whether search is case-sensitive (default: true). Only applies to `edits`.',
        },
      },
      required: ['shapeId'],
    },
  },
}

/**
 * Soft-strip trailing lines that look like Em process instructions leaked
 * from the chat prompt into the note body (A6-287).
 */
export function stripTrailingChatInstructions(text) {
  if (typeof text !== 'string' || !text) return text
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  while (lines.length) {
    const last = lines[lines.length - 1].trim()
    if (!last) {
      lines.pop()
      continue
    }
    if (
      /^(when done[,:]|put (all|these|them|it)|do not ask|quote exactly|after you('ve| have)|replace the incomplete|only what('s| is) actually)/i.test(
        last,
      )
    ) {
      lines.pop()
      continue
    }
    break
  }
  return lines.join('\n').trimEnd()
}

function stripHtmlToPlain(value) {
  return String(value || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function countTag(html, tag) {
  const re = new RegExp(`<${tag}\\b`, 'gi')
  return (String(html || '').match(re) || []).length
}

function documentStructureSignals(html) {
  return {
    li: countTag(html, 'li'),
    h1: countTag(html, 'h1'),
    h2: countTag(html, 'h2'),
    h3: countTag(html, 'h3'),
    meta: countTag(html, 'p') > 0 && /a6-doc-meta/i.test(String(html || '')) ? 1 : 0,
  }
}

/**
 * Refuse document full-body replaces that wipe content or flatten research
 * structure unless the model explicitly opts in (A6-290 / A6-296).
 */
export function assessDocumentFullReplace(originalBody, nextContent, { allowDestructiveReplace = false } = {}) {
  if (allowDestructiveReplace) {
    return { ok: true, reason: null }
  }
  const original = String(originalBody || '')
  const next = String(nextContent ?? '')
  if (original.length < DOCUMENT_MIN_BODY_FOR_GUARD) {
    return { ok: true, reason: null }
  }

  const shrinkRatio = original.length === 0 ? 1 : next.length / original.length
  if (next.length < DOCUMENT_WIPE_CHARS || shrinkRatio < DOCUMENT_SHRINK_RATIO) {
    return {
      ok: false,
      reason: 'shrink',
      originalLength: original.length,
      nextLength: next.length,
      shrinkRatio,
      message:
        'Refused destructive document full replace (A6-290): new body is much shorter than the existing document. For a dateline/metadata/typo change, use `edits` search/replace. For an intentional whole-document rewrite, pass the complete HTML and set allowDestructiveReplace: true.',
    }
  }

  const before = documentStructureSignals(original)
  const after = documentStructureSignals(next)
  const lostLists = before.li >= 3 && after.li === 0
  const lostHeadings =
    before.h1 + before.h2 + before.h3 >= 1 && after.h1 + after.h2 + after.h3 === 0
  if (lostLists || lostHeadings) {
    return {
      ok: false,
      reason: 'structure',
      originalLength: original.length,
      nextLength: next.length,
      before,
      after,
      message:
        'Refused document full replace that flattens structure (A6-290): headings/lists would be lost. Prefer `edits` for metadata/dateline changes so Key findings and body HTML survive. For an intentional rewrite, pass complete structured HTML with allowDestructiveReplace: true.',
    }
  }

  return { ok: true, reason: null }
}

/**
 * Refuse any text write that would replace visible copy with an empty body.
 * Applies to notes, cards, documents, and mind-nodes (A6-448).
 */
export function assessEmptyOverwrite(originalBody, nextContent, { allowDestructiveReplace = false } = {}) {
  if (allowDestructiveReplace) return { ok: true, reason: null }
  if (!isVisuallyEmpty(nextContent) || isVisuallyEmpty(originalBody)) {
    return { ok: true, reason: null }
  }
  return {
    ok: false,
    reason: 'empty',
    originalLength: String(originalBody || '').length,
    nextLength: String(nextContent || '').length,
    message:
      'Refused to replace non-empty text with empty content (A6-448). For a header/marker/typo change, use `edits` search/replace so the rest of the body is preserved. To intentionally clear the block, set allowDestructiveReplace: true.',
  }
}

export function isDocumentShapeType(type) {
  return DOCUMENT_TYPES.has(type)
}

/**
 * Build update props that keep plain `content` and rich `htmlContent` in sync
 * so a stale htmlContent cannot hide a content rewrite (NoteShape prefers html).
 *
 * Documents store research HTML in `props.content` (not note-style htmlContent).
 * Keep that contract so exports and DocumentShape stay on the rich body (A6-290).
 */
export function buildContentUpdateProps(shapeType, nextContent, { hadHtmlContent = false } = {}) {
  const hasHtmlTags = /<[a-z][\s\S]*?>/i.test(nextContent)
  if (shapeType === 'mindnode') {
    return {
      content: hasHtmlTags ? stripHtmlToPlain(nextContent) : nextContent,
    }
  }
  if (isDocumentShapeType(shapeType)) {
    // Prefer content-only HTML for documents. Clear a stale htmlContent mirror
    // so DocumentShape cannot prefer an older rich snapshot over the new body.
    if (hadHtmlContent) {
      return { content: nextContent, htmlContent: '' }
    }
    return { content: nextContent }
  }
  if (hasHtmlTags) {
    return {
      htmlContent: nextContent,
      content: stripHtmlToPlain(nextContent),
    }
  }
  if (hadHtmlContent) {
    // Plain replacement of a previously-rich note — clear stale html so the
    // face shows the new body instead of the old rich snapshot.
    return { content: nextContent, htmlContent: '' }
  }
  return { content: nextContent }
}

function readShapeBody(shape) {
  const props = shape.props || {}
  if (props.htmlContent) return { body: props.htmlContent, hadHtmlContent: true }
  return { body: props.content || '', hadHtmlContent: false }
}

/** Words for a document's end as its HTML. */
export const documentAddition = (text) => appendToBody('document', '', stripTrailingChatInstructions(text))

/** The first write to a journal the board does not have yet. There is nothing in it to replace or find. */
function firstJournalWrite(args, ctx) {
  const words = [args.content, args.append].find((text) => typeof text === 'string' && !isVisuallyEmpty(text))
  if (!words) return { error: 'This board has no journal yet, so there is nothing in it to change. Send `append` with the text to start it with.' }
  return startJournal(ctx, documentAddition(words))
}

export async function handler(args, ctx) {
  const shapes = ctx.getStoreState?.()?.shapes
  if (shapes && isUnstartedJournal(shapes, args.shapeId)) return firstJournalWrite(args, ctx)
  return editItem({ ...args, shapeId: targetId(shapes, args.shapeId) }, ctx)
}

async function editItem(args, ctx) {
  const { shapeId, edits, caseSensitive = true } = args
  const hasFullReplace = typeof args.content === 'string'
  const hasAppend = !hasFullReplace && typeof args.append === 'string' && args.append.trim() !== ''
  if (!shapeId) return { error: 'shapeId is required' }
  if (!hasFullReplace && !hasAppend && (!Array.isArray(edits) || edits.length === 0)) {
    return { error: 'Provide `content` for a full replace, `append` to add at the end, or a non-empty `edits` array for search/replace.' }
  }

  const state = ctx.getStoreState?.()
  if (!state?.shapes) return { error: 'No canvas state available' }

  const shape = state.shapes[shapeId]
  if (!shape) return { error: `Shape ${shapeId} not found on the canvas` }
  if (!['document', 'note', 'text', 'text-document', 'mindnode'].includes(shape.type)) {
    return { error: `Shape ${shapeId} is type "${shape.type}" — edit_shape_content only works on document/note/text/mindnode.` }
  }

  const { body: originalBody, hadHtmlContent } = readShapeBody(shape)
  const originalLength = originalBody.length
  let content
  let editsApplied = 0
  let mode = 'edits'

  if (hasFullReplace) {
    mode = 'replace'
    content = stripTrailingChatInstructions(args.content)
    if (content == null) content = ''
    if (isDocumentShapeType(shape.type)) {
      const assessment = assessDocumentFullReplace(originalBody, content, {
        allowDestructiveReplace: args.allowDestructiveReplace === true,
      })
      if (!assessment.ok) {
        return {
          error: assessment.message,
          code: 'destructive_document_replace_refused',
          reason: assessment.reason,
          shapeId,
          contentLength: originalLength,
          nextLength: content.length,
          preview: originalBody.slice(0, 200),
        }
      }
    }
    editsApplied = 1
  } else if (hasAppend) {
    mode = 'append'
    content = appendToBody(shape.type, originalBody, stripTrailingChatInstructions(args.append), hadHtmlContent)
    editsApplied = 1
  } else {
    content = originalBody
    for (const edit of edits) {
      if (!edit.search) continue
      const occurrence = edit.occurrence ?? 1

      if (occurrence === 0) {
        const flags = caseSensitive ? 'g' : 'gi'
        const regex = new RegExp(escapeRegex(edit.search), flags)
        const before = content
        content = content.replace(regex, edit.replace)
        if (content !== before) editsApplied++
      } else {
        let matchIndex = 0
        let pos = 0
        const searchLower = caseSensitive ? edit.search : edit.search.toLowerCase()
        const contentForSearch = caseSensitive ? content : content.toLowerCase()

        while (pos < contentForSearch.length) {
          const idx = contentForSearch.indexOf(searchLower, pos)
          if (idx === -1) break
          matchIndex++
          if (matchIndex === occurrence) {
            content = content.slice(0, idx) + edit.replace + content.slice(idx + edit.search.length)
            editsApplied++
            break
          }
          pos = idx + 1
        }
      }
    }

    if (editsApplied === 0) {
      return {
        error: 'No search strings were found in the shape content. Use read_shape_content to verify the exact text first. For a full sticky rewrite, pass `content` instead of edits.',
        shapeId,
        contentLength: originalLength,
        preview: content.slice(0, 200),
      }
    }
  }

  const emptyOverwrite = assessEmptyOverwrite(originalBody, content, {
    allowDestructiveReplace: args.allowDestructiveReplace === true,
  })
  if (!emptyOverwrite.ok) {
    return {
      error: emptyOverwrite.message,
      code: 'empty_overwrite_refused',
      reason: emptyOverwrite.reason,
      shapeId,
      contentLength: originalLength,
      nextLength: content.length,
      preview: originalBody.slice(0, 200),
    }
  }

  const updateProps = buildContentUpdateProps(shape.type, content, { hadHtmlContent })

  console.log(
    `[Tool:edit_shape_content] ${shapeId}: mode=${mode} applied=${editsApplied}` +
      (mode === 'edits' ? `/${edits.length}` : '') +
      `, ${originalLength} → ${content.length} chars`,
  )
  const bridged = await writeItemProps(ctx, shapeId, updateProps)
  // The board refused it or never answered: say so, and keep the old body in the mirror.
  if (bridged?.error || bridged?.confirmed === false) {
    const reason = bridged.error || 'the board did not confirm it'
    return { ok: false, landed: false, reason, shapeId, confirmed: false, error: reason, locked: bridged.locked }
  }

  // Keep request-scoped mirror in sync so a follow-up read/edit sees the new body.
  if (state.shapes[shapeId]) {
    state.shapes[shapeId].props = {
      ...(state.shapes[shapeId].props || {}),
      ...updateProps,
    }
  }

  return {
    updated: shapeId,
    mode,
    editsApplied,
    totalEdits: mode === 'edits' ? edits.length : 1,
    contentLength: content.length,
    preview: content.slice(0, 200),
    ...(bridged?.confirmed === true ? { confirmed: true } : {}),
  }
}

const HTML_TAG_RE = /<[a-z][\s\S]*?>/i

/** The body with `addition` at the end, in the body's own format (HTML or plain Markdown). */
export function appendToBody(shapeType, body, addition, hadHtmlContent = false) {
  const text = String(addition || '').trim()
  const rich = isDocumentShapeType(shapeType) || hadHtmlContent || HTML_TAG_RE.test(body)
  if (rich) return `${body}${HTML_TAG_RE.test(text) ? text : markdownToWrittenHtml(text)}`
  const head = String(body || '').replace(/\s+$/, '')
  return head ? `${head}\n\n${text}` : text
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
