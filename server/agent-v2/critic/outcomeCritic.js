/**
 * Outcome critic — a separate, small model that checks Em's turn against the
 * person's goal before the turn ends.
 *
 * Em grades her own work poorly when she took the wrong path: a reply that
 * describes a poster reads "done" to the model that wrote it. The critic sees
 * only the ask, what was on the canvas, and what the turn actually produced
 * (tool calls and their results, the reply), plus the capability map Em plans
 * from. It answers one question: is what exists now the kind of thing the
 * person asked for? When it is not, it names the next step in map terms and
 * the loop gives Em one more round to do it.
 *
 * It routes on inputs and outcome, never on keywords, so it covers asks that
 * no phrase list foresaw. It fails open: no key, an error or a slow reply
 * means no verdict, and the turn ends as it would have.
 */

import { resolveA6Model } from '../../agent/shared/a6ModelRegistry.js'
import { sendChatCompletion } from '../../agent/shared/modelGateway.js'
import { CAPABILITY_MAP } from '../capabilities/toolMap.js'
import { editResultLines } from '../scene/editResult.js'

const TIMEOUT_MS = 12_000

// Tools that make or change something; a turn that used one is worth checking.
const MAKING_TOOLS = new Set([
  'execute_canvas_program', 'create_shape', 'update_shape', 'connect_shapes', 'mind_map',
  'read_style', 'create_canvas_image', 'search_and_create_document', 'transform_content',
  'edit_shape_content', 'process_meeting_notes', 'enqueue_research_report_job',
  // The lean Em profile's one change tool (tools/changeBoard.js).
  'change_board',
  // A canvas_bash edit put on the board: text edits on every profile, and built things on the bridge profile.
  'canvas_bash_apply',
])

const clip = (value, max) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** One plain line per tool call: what was asked of it and what came back. */
export function describeAction({ name, args = {}, result = {}, success = true }) {
  const status = success === false || result?.error ? `FAILED: ${clip(result?.error || 'not landed', 80)}` : 'ok'
  if (name === 'execute_canvas_program') {
    const steps = Array.isArray(args?.program?.steps) ? args.program.steps : []
    const parts = steps.map((step) => {
      const pages = Array.isArray(step?.pages) ? step.pages : step?.blocks ? [{ blocks: step.blocks }] : []
      const blocks = pages.flatMap(p => (Array.isArray(p?.blocks) ? p.blocks : [])).map(b => b?.type).filter(Boolean)
      const counts = Object.entries(blocks.reduce((acc, t) => ({ ...acc, [t]: (acc[t] || 0) + 1 }), {})).map(([t, n]) => (n > 1 ? `${t}×${n}` : t))
      const fmt = step?.format ? ` format=${step.format}` : ''
      const tpl = step?.templateId ? ` template=${step.templateId}` : ''
      const pg = pages.length ? ` pages=${pages.length}` : ''
      return `${step?.op || '?'}${tpl}${fmt}${pg}${counts.length ? ` blocks[${counts.join(', ')}]` : ''}`
    })
    const designed = status === 'ok' && steps.some(st => /composeStyledPages|applyTemplate/.test(st?.op || '') || st?.styleId || st?.templateId)
    return `execute_canvas_program: ${parts.join('; ') || 'no steps'} → ${status}${designed ? ' (a designed page now exists on the canvas)' : ''}`
  }
  if (name === 'change_board') {
    const ops = (Array.isArray(args?.changes) ? args.changes : []).map(change => change?.op).filter(Boolean)
    const counts = Object.entries(ops.reduce((acc, op) => ({ ...acc, [op]: (acc[op] || 0) + 1 }), {})).map(([op, n]) => (n > 1 ? `${op}×${n}` : op))
    return `change_board: ${counts.join(', ') || 'no changes'}${args?.goal ? ` (${clip(args.goal, 60)})` : ''} → ${status}`
  }
  if (name === 'create_shape') return `create_shape: ${args?.type || args?.shape?.type || 'shape'} ${clip(args?.content || args?.text || '', 60)} → ${status}`
  if (name === 'read_style') return `read_style on ${(args?.shapeIds || []).length} image(s) → ${status}${result?.suggestedFormat ? ` (style ${result.styleId}, format ${result.suggestedFormat})` : ''}`
  if (name === 'search_and_create_document') return `search_and_create_document: ${clip(args?.query || args?.topic || '', 80)} → ${status}`
  if (name === 'load_skill') return `load_skill ${args?.skill_id || ''} → ${status}`
  return `${name} → ${status}`
}

/** Most lines of one edit's read-back the critic is shown; the rest is counted. */
// 40: the read-back's own item limit, so a 24-note grid shows every item. Overlaps come back in each edit's own answer (scene/editResult.js).
export const CHANGE_LINES_MAX = 40
const CHANGE_LINE_CHARS = 160

/**
 * What one edit left on the board, in words: the read-back the board gave
 * after the edit landed (scene/editResult.js), the same lines Em reads. Items
 * made or changed, the box each sits in, what went. No picture. Empty for a
 * call that is not an edit or did not land.
 */
export function describeChange(result) {
  const lines = Array.isArray(result?.result?.items) ? editResultLines(result.result) : []
  // The first line says how the layout settled; the critic needs the parts.
  const parts = lines.slice(1)
  const shown = parts.slice(0, CHANGE_LINES_MAX).map(line => clip(line, CHANGE_LINE_CHARS))
  if (parts.length > shown.length) shown.push(`${parts.length - shown.length} more lines`)
  return shown
}

function describeSelection(selectedShapes = []) {
  if (!selectedShapes.length) return '(nothing selected)'
  return selectedShapes.slice(0, 6).map((s) => {
    const w = Math.round(s.w ?? s.width ?? 0)
    const h = Math.round(s.h ?? s.height ?? 0)
    const what = clip(s.visualSummary || s.content || s.contentPreview || s.label || s.alt || '', 140)
    return `- ${s.type} ${s.id}${w && h ? ` ${w}×${h}` : ''}${what ? `: ${what}` : ''}`
  }).join('\n')
}

/**
 * Whether a turn is worth a check. Not keyword-based: it looks at what the
 * turn had to work with and what it did. A short chat answer with nothing
 * selected and nothing made is left alone.
 */
export function shouldCritique({ selectedShapes = [], actions = [], reply = '' } = {}) {
  if (actions.some(a => MAKING_TOOLS.has(a.name))) return true
  if (selectedShapes.length) return true
  return String(reply).length > 900
}

export function buildCriticPrompt() {
  return [
    'You check an AI canvas assistant\'s turn before it ends. You see the person\'s message, what was selected on the canvas, every tool call the assistant made with its result, and its reply.',
    'Decide one thing: does what now exists match the KIND of thing the person asked for? Judge by goal and inputs, not by exact words. Ignore quality details; a separate check handles polish.',
    'Under an edit, indented lines show what it left on the board, read back after it landed: each item made or changed (id, type, name or text, the box it sits in, position and size), each box with its children in order, and what was deleted. Trust those lines over the reply.',
    'Typical mismatches: a visual ask (make one like this picture, the same layout, a poster, slides, a version in this look) answered with a written document, a text description, or loose hand-placed shapes; a reference image ignored when the ask points at it; a chain stopped half way (style read but nothing drawn); a page that drops the reference\'s structure (ten numbered points become a long two-column list); a promise in the reply with no tool that did it.',
    'Questions, opinions, and asks for explanation are fine as text. If the assistant asked a needed clarifying question, that fits. If the work is plausibly what was asked, it fits.',
    'An item read back as `computed mermaid` is a diagram drawn from Mermaid code, not a text block.',
    'A successful composeStyledPages or applyTemplate call means a designed page exists; notes, labels or tidy-up shapes added beside it do not undo that. Judge from the tool calls, not from how the reply is worded.',
    'Only answer fits=false when you are confident the person would say "that is not what I asked for". When unsure, fits=true.',
    '',
    'Capabilities the assistant has (takes → gives, how):',
    ...CAPABILITY_MAP.map(c => `- ${c.id}: ${c.takes} → ${c.gives}; ${c.use}`),
    '',
    'Return ONLY JSON: {"fits": true|false, "goal": "what the person expects to see, a few words", "produced": "what exists now, a few words", "next": "if it does not fit: the next step as capabilities and ids, one or two sentences; else empty"}',
  ].join('\n')
}

/**
 * What the person asked, for the critic: the message that started the turn,
 * then any they sent while the assistant worked (read mid-turn, see
 * src/runtime/muse-task.js). Without the later ones the critic judges a
 * change of course ("Actually, Lofoten instead") against the first ask and
 * sends the assistant back to it.
 */
export function criticRequestText(userMessage, sentWhileWorking = []) {
  const later = (sentWhileWorking || []).map((item) => String(item?.text || '').trim()).filter(Boolean)
  if (!later.length) return userMessage
  return [
    userMessage,
    '',
    'Sent while the assistant worked (where they differ, the latest message is what the person wants now):',
    ...later.map((text) => `- "${text}"`),
  ].join('\n')
}

/**
 * `seeChanges`: under each edit, what it left on the board (describeChange).
 * Off, the critic reads one line per call, as it did before.
 */
export function buildCriticInput({ userText, selectedShapes, actions, reply, seeChanges = true }) {
  const actionLines = actions.flatMap((a) => [
    `- ${describeAction(a)}`,
    ...(seeChanges ? describeChange(a.result).map(line => `    ${line}`) : []),
  ])
  return [
    `Person's message: ${clip(userText, 800)}`,
    '',
    'Selected on the canvas:',
    describeSelection(selectedShapes),
    '',
    'Tool calls this turn:',
    actionLines.length ? actionLines.join('\n') : '(none)',
    '',
    `Assistant reply: ${clip(reply, 1200) || '(empty)'}`,
  ].join('\n')
}

export function parseCriticVerdict(raw) {
  const text = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  try {
    const parsed = JSON.parse(text.slice(start, end + 1))
    if (typeof parsed.fits !== 'boolean') return null
    return {
      fits: parsed.fits,
      goal: clip(parsed.goal, 160),
      produced: clip(parsed.produced, 160),
      next: clip(parsed.next, 400),
    }
  } catch {
    return null
  }
}

/**
 * `input` is the text the critic read, kept for the turn's trace.
 * `seeChanges`, `prompt` and `inputOverride` exist so scripts/critic-eval.mjs
 * can compare variants on the same turns; the app uses the defaults.
 * @returns {Promise<{fits:boolean, goal:string, produced:string, next:string, model:string, input:string}|null>}
 */
export async function critiqueOutcome({ userText, selectedShapes = [], actions = [], reply = '', apiKey, fetchImpl = globalThis.fetch, model, signal, seeChanges = true, prompt = null, inputOverride = null } = {}) {
  if (!apiKey || typeof fetchImpl !== 'function') return null
  const chosen = model || resolveA6Model('critic')
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  // inputOverride: the eval replays the exact text a turn's critic read (from its trace).
  const input = typeof inputOverride === 'string' ? inputOverride : buildCriticInput({ userText, selectedShapes, actions, reply, seeChanges })
  try {
    const res = await sendChatCompletion({
      apiKey,
      body: {
        model: chosen,
        temperature: 0,
        messages: [
          { role: 'system', content: prompt || buildCriticPrompt() },
          { role: 'user', content: input },
        ],
      },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      fetchImpl,
    })
    if (!res.ok) return null
    const data = await res.json()
    const verdict = parseCriticVerdict(data?.choices?.[0]?.message?.content)
    return verdict ? { ...verdict, model: chosen, input } : null
  } catch {
    return null
  }
}

/** The note Em gets when the critic says the turn missed the goal. */
export function criticCorrection(verdict) {
  return [
    'Outcome check (A6\'s critic, not the person): this turn does not yet give the person what they asked for.',
    `They expect: ${verdict.goal || 'see the message'}. What exists now: ${verdict.produced || 'see above'}.`,
    `Next: ${verdict.next || 'finish the chain from the capability map.'}`,
    'Do it now with tools. Keep any reply short; do not apologise at length or describe the critic.',
  ].join('\n')
}
