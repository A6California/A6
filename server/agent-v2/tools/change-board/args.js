/**
 * Argument reading, change descriptions, refusal formatting, and kept-arrow
 * matching for change_board.
 */

import { describeCompose } from '../changeBoardCompose.js'
import { idsOf, opOf } from './constants.js'

const EXAMPLE = '{ "goal": "Tidy notes", "changes": [{ "op": "arrange", "ids": ["<id>", "<id>"], "layout": "grid" }] }'
// Other names for the list. The tool reads them; the schema keeps one.
const LIST_ALIASES = ['operations', 'actions', 'edits', 'updates', 'items']
const MAX_LISTED = 12

function cutOff(text, what) {
  const tail = text.slice(-40).replace(/\s+/g, ' ')
  return {
    error: `Nothing was changed: ${what} ${what.endsWith('arguments') ? 'were' : 'was'} not complete JSON (${text.length} characters, ending "…${tail}"). A long call is usually cut off. Send it again, or split it into smaller change_board calls of about 40 changes each.`,
    code: 'bad_arguments',
  }
}

/** Nullish-coalescing chain helper (matches `a ?? b ?? ...` identically, including trailing null). */
function coalesce(...values) {
  let last
  for (const value of values) {
    last = value
    if (value != null) return value
  }
  return last
}

function arrangeFromUpdateShape(ids, params, args) {
  return {
    op: 'arrange',
    ids,
    layout: coalesce(params.layout, args.layout),
    columns: coalesce(params.columns, args.columns),
    gap: coalesce(params.gap, args.gap),
    x: params.x,
    y: params.y,
    align: coalesce(params.alignment, params.align, args.alignment, args.align),
  }
}

function moveFromUpdateShape(ids, params, args) {
  return {
    op: 'move',
    ids,
    x: coalesce(params.x, args.x),
    y: coalesce(params.y, args.y),
    dx: coalesce(params.dx, args.dx),
    dy: coalesce(params.dy, args.dy),
    into: coalesce(params.into, params.parentId, args.into, args.parentId),
  }
}

/**
 * update_shape's bulk form ({ targets, operation, params }), which skills
 * still teach, read as the one change it means.
 */
function fromUpdateShapeForm(args) {
  const operation = String(args.operation || '').toLowerCase()
  const ids = idsOf(args)
  const params = args.params && typeof args.params === 'object' ? args.params : {}
  if (operation === 'layout' || operation === 'arrange') return arrangeFromUpdateShape(ids, params, args)
  if (operation === 'move') return moveFromUpdateShape(ids, params, args)
  if (operation === 'delete') return { op: 'delete', ids }
  if (operation === 'align') return { op: 'align', ids, align: coalesce(params.alignment, params.align, args.alignment, args.align) }
  return null
}

function parseRawArgs(raw) {
  if (typeof raw !== 'string') return { args: raw }
  const text = raw.trim()
  if (!text) return { args: {} }
  try {
    return { args: JSON.parse(text) }
  } catch {
    return cutOff(text, "the call's arguments")
  }
}

function readRawChangesField(args) {
  if (args.changes !== undefined) return args.changes
  const alias = LIST_ALIASES.find((key) => Array.isArray(args[key]))
  return alias ? args[alias] : undefined
}

function coerceChangesValue(rawChanges) {
  let changes = rawChanges
  if (typeof changes === 'string') {
    const text = changes.trim()
    try {
      changes = JSON.parse(text)
    } catch {
      return cutOff(text, 'the "changes" list')
    }
  }
  if (changes && typeof changes === 'object' && !Array.isArray(changes)) {
    // One change with no list, or a list sent as { "1": {…}, "2": {…} }.
    const values = Object.values(changes)
    changes = changes.op || changes.operation ? [changes] : values.every((value) => value && typeof value === 'object') ? values : [changes]
  }
  return { changes }
}

function inferMissingChanges(args, notes) {
  if (args.op) {
    const { goal: _goal, ...change } = args
    return [change]
  }
  if (!args.operation || !idsOf(args).length) return undefined
  const change = fromUpdateShapeForm(args)
  if (!change) return undefined
  notes.push(`Read update_shape's form as one ${change.op} change. change_board takes a "changes" list: { "changes": [{ "op": "${change.op}", "ids": [...]${change.op === 'arrange' ? ', "layout": "grid"' : ''} }] }.`)
  return [change]
}

function missingChangesError(args) {
  const keys = Object.keys(args)
  const sent = keys.length ? `It got ${keys.map((key) => `"${key}"`).join(', ')} and no list.` : 'It got no arguments.'
  return { error: `Nothing was changed: change_board needs "changes", a list of changes, each with an "op". ${sent} For example: ${EXAMPLE}`, code: 'bad_arguments' }
}

/**
 * What Em sent, read into { goal, changes, notes } or { error }. The tool's
 * arguments can arrive as text (a call cut off mid-way does not parse), the
 * list as text, one change with no list, or update_shape's form. Each is read
 * here, so a nearly-right call lands and a broken one says exactly why.
 */
export function readChangeArgs(raw) {
  const parsed = parseRawArgs(raw)
  if (parsed.error) return parsed
  const { args } = parsed
  if (Array.isArray(args)) return { goal: '', changes: args, notes: [] }
  if (!args || typeof args !== 'object') {
    return { error: `Nothing was changed: change_board takes an object with a "changes" list, e.g. ${EXAMPLE}`, code: 'bad_arguments' }
  }
  const goal = typeof args.goal === 'string' ? args.goal : ''
  const notes = []
  const coerced = coerceChangesValue(readRawChangesField(args))
  if (coerced.error) return coerced
  const changes = coerced.changes == null ? inferMissingChanges(args, notes) : coerced.changes
  if (!Array.isArray(changes) || !changes.length) return missingChangesError(args)
  return { goal, changes, notes }
}

/** Name a new item by its words when it has no ref, so a refusal says which note it was. */
function describeCreate(change) {
  const words = String(change.text ?? change.title ?? '').replace(/\s+/g, ' ').trim()
  const name = change.ref || (words.length > 40 ? `${words.slice(0, 39)}…` : words)
  return `create ${change.type || 'note'}${name ? ` "${name}"` : ''}`
}

/** "update \"a\", \"b\"" — what a change is about, so a refusal says what it would have touched. */
export function describeChange(change, op) {
  if (!change || typeof change !== 'object') return 'not a change'
  const word = op || String(change.op || change.operation || 'no op')
  if (word === 'create') return describeCreate(change)
  if (word === 'compose') return describeCompose(change)
  if (word === 'connect') return `connect "${change.from ?? '?'}" → "${change.to ?? '?'}"`
  const ids = idsOf(change)
  if (!ids.length) return `${word}, no ids`
  return `${word} ${ids.slice(0, 3).map((id) => `"${id}"`).join(', ')}${ids.length > 3 ? ` and ${ids.length - 3} more` : ''}`
}

/** A hint for an id that is not on the board: the id it most likely meant. */
export function idHint(id, { shapes, refs, laterRefs, deletedAt }) {
  if (deletedAt.has(id)) return `it is deleted by change ${deletedAt.get(id)} earlier in this call`
  if (laterRefs.has(id)) return `ref "${id}" is made by change ${laterRefs.get(id)}; a ref works only after the create that names it`
  const lower = id.toLowerCase()
  const ids = Object.keys(shapes)
  const byId = ids.find((other) => other.toLowerCase() === lower || other.endsWith(`:${id}`) || other.endsWith(`-${id}`))
  if (byId) return `did you mean "${byId}"?`
  const byWords = ids.find((other) => {
    const props = shapes[other]?.props || {}
    return [props.title, props.label, props.content, props.text].some((value) => typeof value === 'string' && value.replace(/<[^>]+>/g, ' ').trim().toLowerCase() === lower)
  })
  if (byWords) return `that is an item's text; its id is "${byWords}"`
  if (refs.size === 0 && ids.length === 0) return 'the board is empty'
  return 'look at the board for its id'
}

/** One answer for every problem in the list: nothing applied, each change named, what to send instead. */
export function refusal(problems, total) {
  const lines = problems.slice(0, MAX_LISTED).map((p) => `- change ${p.change} (${p.what}): ${p.problem}`)
  if (problems.length > MAX_LISTED) lines.push(`- and ${problems.length - MAX_LISTED} more`)
  const onlyMissing = problems.every((p) => p.missing)
  const bad = new Set(problems.map((p) => p.change)).size
  return {
    error: `Nothing was changed: ${bad} of ${total} change${total === 1 ? '' : 's'} ${bad === 1 ? 'has a problem' : 'have problems'}, and the list applies all together or not at all. Fix ${bad === 1 ? 'it' : 'these'} and send the whole list again:\n${lines.join('\n')}`,
    code: onlyMissing ? 'unknown_target' : 'invalid_changes',
    problems: problems.slice(0, MAX_LISTED * 2),
  }
}

const boundEnd = (binding) => binding?.shapeId || binding?.boundShapeId || (typeof binding === 'string' ? binding : null)

/** Existing arrows a list deletes, by "from>to" of their bound ends (the first arrow per pair). */
function deletedArrowsByEnds(changes, shapes) {
  const byEnds = new Map()
  const ids = changes.filter((change) => change && opOf(change) === 'delete').flatMap(idsOf)
  for (const id of ids) {
    const arrow = shapes[id]
    if (arrow?.type !== 'arrow') continue
    const key = `${boundEnd(arrow.props?.startBinding)}>${boundEnd(arrow.props?.endBinding)}`
    if (!key.includes('null') && !byEnds.has(key)) byEnds.set(key, id)
  }
  return byEnds
}

/**
 * Arrows a list deletes and then connects again between the same two items,
 * the same way round (a re-route or re-label). Those arrows stay and are
 * updated in place, so a tidy never deletes and re-makes the lines, keeps
 * their direction, and asks nothing of the person. Map of change number →
 * the arrow id it keeps.
 */
export function keptArrows(changes, shapes) {
  const byEnds = deletedArrowsByEnds(changes, shapes)
  const kept = new Map()
  changes.forEach((change, index) => {
    if (!change || opOf(change) !== 'connect') return
    const key = `${change.from}>${change.to}`
    if (!byEnds.has(key)) return
    kept.set(index + 1, byEnds.get(key))
    byEnds.delete(key)
  })
  return kept
}
