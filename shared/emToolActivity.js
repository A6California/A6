/**
 * Em's thinking/doing trace: one plain line per tool call, and for searches
 * one line saying what came back. The loop sends the first as a `thinking`
 * event when a call starts; the panel adds the second from `tool_invoked`.
 * Lines name what Em is doing in the person's words, never a raw tool name.
 */

const MAX_DETAIL = 72

function clip(text, max = MAX_DETAIL) {
  const value = String(text || '').replace(/\s+/g, ' ').trim()
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

function quoted(list, max = 3) {
  const items = (Array.isArray(list) ? list : [list]).map((q) => clip(q, 32)).filter(Boolean)
  if (!items.length) return ''
  const shown = items.slice(0, max).map((q) => `“${q}”`).join(', ')
  return items.length > max ? `${shown} +${items.length - max}` : shown
}

const plural = (n, word) => `${n} ${n === 1 ? word : /(s|sh|ch|x)$/.test(word) ? `${word}es` : `${word}s`}`

/** Fixed lines. Kept word for word where tests and saved traces already use them. */
const STATIC = {
  observe_canvas: 'Scanning the canvas.',
  read_shape_content: 'Reading canvas text.',
  read_style: 'Studying the reference style.',
  list_styles: 'Looking through saved styles.',
  glance: 'Glancing at the board.',
  create_shape: 'Adding shapes to the canvas.',
  update_shape: 'Updating canvas shapes.',
  edit_shape_content: 'Editing canvas text.',
  transform_content: 'Formatting canvas text.',
  execute_canvas_program: 'Building the canvas update.',
  delete_shapes: 'Removing shapes from the canvas.',
  connect_shapes: 'Connecting shapes.',
  place: 'Placing shapes on the canvas.',
  navigate_canvas: 'Moving the view.',
  read_map: 'Reading the mind-map.',
  mind_map: 'Updating the mind-map.',
  save_custom_skill: 'Saving a skill.',
  create_canvas_image: 'Making an image.',
  search_and_create_document: 'Researching and writing a document.',
  enqueue_research_report_job: 'Starting a research report.',
  process_meeting_notes: 'Reading the meeting notes.',
  canvas_bash_apply: 'Putting your text edits on the board.',
  manage_task: 'Updating the plan.',
  read_page: 'Reading the page.',
  capture_page: 'Capturing the page.',
  reference_hunt: 'Hunting for references.',
  log_feedback: 'Noting your feedback.',
  report_bug: 'Filing a bug report.',
  follow_up_bug: 'Adding to a bug report.',
  check_in: 'Setting a check-in.',
  editions: 'Working on an edition.',
  manage_running_work: 'Coordinating running work.',
  // Quiet gesture: Em reacting to a message never clutters the trace list.
  react_to_message: '',
}

const RUNNING_WORK_ACTION_LINES = {
  steer: 'Updating the running work.',
  stop: 'Stopping the running work.',
  queue_followup: 'Queuing a follow-up.',
}

const EDITION_ACTION_LINES = {
  save: 'Saving an edition.',
  update: 'Updating an edition.',
  run: 'Running an edition.',
  list: 'Checking your editions.',
  starters: 'Looking through starter editions.',
  clone_starter: 'Placing a starter edition.',
  pause: 'Pausing an edition.',
  resume: 'Resuming an edition.',
  skip: 'Skipping the next edition.',
  revert: 'Reverting the last edition change.',
  discard_pending: 'Cancelling the waiting run.',
  remove: 'Removing an edition.',
}

function readPageActivityLine(a) {
  let host = ''
  try { host = a.url ? new URL(a.url).hostname.replace(/^www\./i, '') : '' } catch { /* ignore */ }
  if (a.section && host) return `Reading “${clip(a.section, 32)}” on ${host}.`
  if (host) return `Reading ${host}.`
  return STATIC.read_page
}

const DYNAMIC_ACTIVITY = {
  editions: (a) => EDITION_ACTION_LINES[a.action] || STATIC.editions,
  manage_running_work: (a) => RUNNING_WORK_ACTION_LINES[a.action] || STATIC.manage_running_work,
  read_page: readPageActivityLine,
}

/** The "doing" line for one tool call, with what it is looking for when that helps. */
export function toolActivityLine(name, args = {}) {
  const a = args && typeof args === 'object' ? args : {}
  if (Object.prototype.hasOwnProperty.call(DYNAMIC_ACTIVITY, name)) return DYNAMIC_ACTIVITY[name](a)
  switch (name) {
    case 'canvas_bash':
      return a.command ? `Searching your boards (bash): ${clip(a.command)}` : 'Searching your boards (bash).'
    case 'search_workspace':
      return a.queries?.length ? `Searching your boards for ${quoted(a.queries)}.` : 'Searching your boards.'
    case 'read_conversation':
      if (a.board) return `Reading the conversation on ${clip(a.board, 40)}.`
      if (a.queries?.length) return `Searching past conversations for ${quoted(a.queries)}.`
      return 'Listing past conversations.'
    case 'recall_research':
      return a.query ? `Checking saved research for ${quoted(a.query)}.` : 'Checking saved research.'
    case 'web_search':
      return a.query ? `Searching the web for ${quoted(a.query, 1)}.` : 'Searching the web.'
    case 'memory':
      if (a.action === 'save') return 'Saving a note to memory.'
      return a.query ? `Checking memory for ${quoted(a.query, 1)}.` : 'Checking memory.'
    case 'load_skill':
      return a.skill_id ? `Loading the ${clip(String(a.skill_id).replace(/[-_]+/g, ' '), 40)} skill.` : 'Loading a skill.'
    default:
      if (Object.prototype.hasOwnProperty.call(STATIC, name)) return STATIC[name]
      return `Using ${String(name || 'a tool').replace(/_/g, ' ')}.`
  }
}

/** Files a canvas_bash answer came from: `/canvases/x.md:…` lines or bare paths from `grep -l`. */
function bashFiles(stdout) {
  const files = new Set()
  for (const line of String(stdout || '').split('\n')) {
    const match = line.match(/^(?:\/canvases\/)?((?:notes\/|conversations\/)?[^\s:/]+\.md)(?::|$)/)
    if (match) files.add(match[1])
  }
  return files.size
}

function canvasBashOutcome(r, success) {
  if (r.error || success === false) return 'That search did not run.'
  if (r.exitCode === 1 && !String(r.stdout || '').trim()) return 'No match.'
  if (r.exitCode && r.exitCode !== 0) return r.failed ? `That command failed: ${r.failed}.` : 'That command failed.'
  const lines = String(r.stdout || '').split('\n').filter((line) => line.trim()).length
  if (!lines) return 'No match.'
  const files = bashFiles(r.stdout)
  const where = files ? ` in ${plural(files, 'file')}` : ''
  return `Found ${plural(lines, 'line')}${where}${r.truncated ? ' (cut short)' : ''}.`
}

function loadSkillOutcome(r, success) {
  if (r.error || success === false) return ''
  if (!Array.isArray(r.extendedBy) || !r.extendedBy.length) return ''
  const names = r.extendedBy.map((s) => clip(String(s).replace(/[-_]+/g, ' '), 32)).join(', ')
  return `Applied your ${names} preferences.`
}

/** The "found" line after a search finishes, or '' when there is nothing worth a line. */
export function toolOutcomeLine(name, result, success = true) {
  const r = result && typeof result === 'object' ? result : {}
  if (name === 'canvas_bash') return canvasBashOutcome(r, success)
  if (name === 'canvas_bash_apply') {
    if (r.declined) return 'Not applied.'
    if (!r.applied) return r.error ? 'The board did not take those edits.' : 'Nothing to apply.'
    const skipped = Array.isArray(r.notApplied) && r.notApplied.length ? `, ${plural(r.notApplied.length, 'line')} left for the canvas tools` : ''
    return `Changed ${plural(r.applied, 'shape')}${skipped}.`
  }
  if (name === 'search_workspace') {
    if (r.error || success === false) return 'That search did not run.'
    const matches = Array.isArray(r.matches) ? r.matches : []
    if (!matches.length) return 'No match.'
    const boards = new Set(matches.map((m) => m.boardTitle)).size
    return `Found ${plural(matches.length, 'match')} on ${plural(boards, 'board')}.`
  }
  if (name === 'read_conversation') {
    if (r.error || success === false) return ''
    if (Array.isArray(r.matches)) return r.matches.length ? `Found ${plural(r.matches.length, 'message')}.` : 'No match.'
    if (Array.isArray(r.messages)) return r.messages.length ? `Read ${plural(r.messages.length, 'message')}.` : ''
    return ''
  }
  if (name === 'load_skill') return loadSkillOutcome(r, success)
  return ''
}
