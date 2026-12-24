import { normalizeSchedule } from './schedule.js'
import { normalizeRecipeAppearance, warnUnknownKeys } from './recipeAppearance.js'

export const USER_RECIPE_SCHEMA_VERSION = 2

const TEMPLATES = new Set(['daily_briefing', 'meeting_notes'])
const EXECUTION_MODES = new Set(['template', 'template_plus_layout', 'agent'])
const LAYOUT_VARIANTS = new Set(['document_only', 'classic', 'spatial'])
const SLOTS = new Set(['morning', 'evening'])
const TRIGGERS = new Set(['manual', 'schedule', 'uploaded_asset', 'canvas_activity', 'transcript_import'])
const INPUT_TYPES = new Set(['web_search', 'url', 'uploaded_image', 'recent_canvas_work', 'memory', 'document', 'transcript'])
const TASK_TYPES = new Set(['briefing', 'summary', 'critique', 'inspiration_board', 'meeting_breakdown'])
const DESTINATIONS = new Set(['daily_canvas'])
const OUTPUT_FORMATS = new Set(['card', 'document'])
const SECTIONS = new Set(['previous_work', 'summary', 'signals', 'question', 'references', 'image', 'critique', 'decisions', 'action_items', 'topics', 'open_questions'])
const LENGTHS = new Set(['short', 'medium'])
const IMAGE_POLICIES = new Set(['auto', 'required', 'none'])
const RECIPE_KEYS = new Set(['schemaVersion', 'id', 'template', 'name', 'description', 'intent', 'executionMode', 'layoutVariant', 'slot', 'trigger', 'schedule', 'inputs', 'task', 'output'])
const OUTPUT_KEYS = new Set(['destination', 'format', 'sections', 'length', 'tone', 'imagePolicy', 'layoutVariant', 'appearance'])

export function createUserRecipeId(name, suffix = Date.now().toString(36)) {
  const slug = String(name || 'recipe')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'recipe'
  return `user-${slug}-${suffix}`
}

export function normalizeUserRecipeConfig(input = {}, { id } = {}) {
  const errors = []
  const warnings = []
  warnUnknownKeys(input, RECIPE_KEYS, '', warnings)
  const template = input.template || 'daily_briefing'
  checkSupported(template, TEMPLATES, 'template', errors)

  const name = String(input.name || 'Custom briefing').trim().slice(0, 80)
  const recipeId = String(id || input.id || createUserRecipeId(name)).trim()
  const trigger = normalizeTrigger(triggerInput(input), errors, warnings)
  const inputs = normalizeInputs(input.inputs, errors, warnings)
  const task = normalizeTask(input.task, errors)
  const output = normalizeOutput(input.output, errors, warnings)

  if (!name) errors.push('Recipe name is required.')
  if (!inputs.length) {
    warnings.push('No inputs were provided; Em will rely on recent canvas work and the recipe lens.')
  }

  const intent = normalizeIntent(input, { task, output, trigger }, warnings)
  const executionMode = normalizeExecutionMode(input.executionMode, warnings)
  const layoutVariant = normalizeLayoutVariant(input.layoutVariant || input.output?.layoutVariant, warnings)
  const slot = normalizeSlot(input.slot, warnings)

  const config = {
    schemaVersion: USER_RECIPE_SCHEMA_VERSION,
    id: recipeId,
    template,
    name,
    description: String(input.description || '').trim().slice(0, 240),
    intent,
    executionMode,
    layoutVariant,
    slot,
    trigger,
    inputs,
    task,
    output: {
      ...output,
      layoutVariant,
    },
  }

  return recipeResult(config, errors, warnings)
}

/** The trigger as given, or one made from a bare schedule (manual when there is none). */
function triggerInput(input) {
  return input.trigger || { type: input.schedule ? 'schedule' : 'manual', schedule: input.schedule }
}

/** The answer: the recipe and its summary only when nothing is wrong. */
function recipeResult(config, errors, warnings) {
  const ok = errors.length === 0
  return {
    ok,
    recipe: ok ? config : null,
    errors,
    warnings,
    summary: ok ? summarizeUserRecipeConfig(config) : null,
  }
}

/** Add an error when `value` is not one of `allowed`. */
function checkSupported(value, allowed, label, errors) {
  if (!allowed.has(value)) errors.push(`Unsupported ${label}: ${value}`)
}

export function summarizeUserRecipeConfig(config) {
  if (config.intent) {
    const triggerText = config.trigger.type === 'schedule'
      ? config.trigger.schedule.human
      : triggerHuman(config.trigger.type)
    return `${config.name}: ${triggerText}. ${config.intent}`
  }
  const triggerText = config.trigger.type === 'schedule'
    ? config.trigger.schedule.human
    : triggerHuman(config.trigger.type)
  const inputText = config.inputs.map((input) => input.type.replace(/_/g, ' ')).join(', ') || 'recent work'
  const sections = config.output.sections.map((section) => section.replace(/_/g, ' ')).join(', ')
  return `${config.name}: ${triggerText}; ${config.task.type.replace(/_/g, ' ')} from ${inputText}; outputs ${sections} to the daily canvas.`
}

function normalizeIntent(input, { task, output, trigger }, warnings) {
  if (input.intent) {
    return String(input.intent).trim().slice(0, 800)
  }
  if (input.task?.prompt) {
    warnings.push('Mapped task.prompt into intent brief.')
    return String(input.task.prompt).trim().slice(0, 800)
  }
  const lens = task?.lens ? `Lens: ${task.lens}. ` : ''
  const sections = (output?.sections || []).join(', ')
  const schedule = trigger?.type === 'schedule' ? `Runs ${trigger.schedule?.human || 'on schedule'}. ` : ''
  return `${lens}${schedule}Deliver a ${task?.type || 'briefing'} with ${sections || 'signals and references'} on the daily canvas.`.trim()
}

function normalizeExecutionMode(value, warnings) {
  const mode = String(value || 'template').trim()
  if (!EXECUTION_MODES.has(mode)) {
    warnings.push(`Unknown executionMode "${mode}" — using template.`)
    return 'template'
  }
  if (mode === 'agent') {
    warnings.push('Full agent execution on cron is beta-only; template_plus_layout is used for scheduled runs until agent mode ships.')
    return 'template_plus_layout'
  }
  return mode
}

function normalizeLayoutVariant(value, warnings) {
  const variant = String(value || 'document_only').trim()
  if (!LAYOUT_VARIANTS.has(variant)) {
    warnings.push(`Unknown layoutVariant "${variant}" — using document_only.`)
    return 'document_only'
  }
  return variant
}

function normalizeSlot(value, warnings) {
  const slot = String(value || 'morning').trim()
  if (!SLOTS.has(slot)) {
    warnings.push(`Unknown slot "${slot}" — using morning.`)
    return 'morning'
  }
  return slot
}

function normalizeTrigger(trigger, errors, warnings) {
  const type = String(trigger?.type || 'manual').trim()
  if (!TRIGGERS.has(type)) {
    errors.push(`Unsupported trigger type: ${type}`)
    return { type: 'manual' }
  }

  if (type === 'schedule') {
    const normalized = normalizeSchedule(trigger.schedule || {})
    errors.push(...normalized.errors)
    warnings.push(...normalized.warnings)
    return {
      type,
      schedule: normalized.schedule,
    }
  }

  if (type === 'uploaded_asset' || type === 'canvas_activity' || type === 'transcript_import') {
    warnings.push(`${triggerHuman(type)} triggers are draftable in v1 but require a manual preview/run until event hooks are added.`)
  }

  return { type }
}

function normalizeInputs(inputs, errors, warnings) {
  if (!Array.isArray(inputs)) return []
  return inputs
    .map((input) => normalizeInput(input, errors, warnings))
    .filter(Boolean)
    .slice(0, 8)
}

function webSearchInput(input, type, errors) {
  const query = String(input.query || '').trim().slice(0, 240)
  if (!query) errors.push('web_search inputs need a query.')
  return {
    type,
    query,
    preferredDomains: normalizeStringList(input.preferredDomains, 6, 80),
    includeImages: input.includeImages !== false,
  }
}

function urlInput(input, type, errors) {
  const url = String(input.url || '').trim()
  if (!isHttpUrl(url)) errors.push('url inputs need an http(s) URL.')
  return { type, url }
}

function uploadedImageInput(input, type, errors, warnings) {
  const imageUrl = String(input.imageUrl || input.url || '').trim()
  if (imageUrl && !isHttpUrl(imageUrl) && !imageUrl.startsWith('data:image/')) {
    errors.push('uploaded_image inputs need an imageUrl that is http(s) or a data:image URL.')
  }
  if (!imageUrl) warnings.push('uploaded_image input has no imageUrl yet; Em can fill it when the upload is available.')
  return {
    type,
    imageUrl,
    citation: String(input.citation || '').trim().slice(0, 180),
    prompt: String(input.prompt || '').trim().slice(0, 240),
  }
}

function transcriptInput(input, type, _errors, warnings) {
  const text = String(input.text || '').trim().slice(0, 120_000)
  if (!text) warnings.push('transcript input has no text yet; Em can fill it when the transcript is available.')
  return { type, text, format: String(input.format || 'auto').trim(), title: String(input.title || '').trim().slice(0, 120) }
}

/** Each input type's reader: (input, type, errors, warnings) => the input as saved. */
const INPUT_READERS = new Map([
  ['web_search', webSearchInput],
  ['url', urlInput],
  ['uploaded_image', uploadedImageInput],
  ['recent_canvas_work', (input, type) => ({ type, lookbackDays: clampInteger(input.lookbackDays, 1, 30, 7) })],
  ['memory', (input, type) => ({ type, topic: String(input.topic || '').trim().slice(0, 160) })],
  ['document', (input, type) => ({ type, title: String(input.title || '').trim().slice(0, 120), text: String(input.text || '').trim().slice(0, 6000) })],
  ['transcript', transcriptInput],
])

function normalizeInput(input, errors, warnings) {
  const type = String(input?.type || '').trim()
  if (!INPUT_TYPES.has(type)) {
    errors.push(`Unsupported input type: ${type || 'missing'}`)
    return null
  }
  const read = INPUT_READERS.get(type)
  return read ? read(input, type, errors, warnings) : null
}

function normalizeTask(task = {}, errors) {
  const type = String(task.type || 'briefing').trim()
  if (!TASK_TYPES.has(type)) errors.push(`Unsupported task type: ${type}`)
  return {
    type,
    lens: String(task.lens || '').trim().slice(0, 160),
    prompt: String(task.prompt || '').trim().slice(0, 500),
  }
}

function normalizeOutput(output = {}, errors, warnings) {
  const destinationType = output.destination?.type || output.destination || 'daily_canvas'
  checkSupported(destinationType, DESTINATIONS, 'destination', errors)

  const format = output.format || 'card'
  checkSupported(format, OUTPUT_FORMATS, 'output format', errors)

  const normalizedSections = outputSections(output, errors)

  const length = output.length || 'short'
  checkSupported(length, LENGTHS, 'length', errors)

  const imagePolicy = output.imagePolicy || 'auto'
  checkSupported(imagePolicy, IMAGE_POLICIES, 'image policy', errors)
  requireImageSection(imagePolicy, normalizedSections, warnings)

  return {
    destination: { type: destinationType },
    format,
    sections: normalizedSections,
    length,
    tone: String(output.tone || 'concise, useful, editorial').trim().slice(0, 160),
    imagePolicy,
    ...outputAppearance(output, warnings),
  }
}

/** The known sections asked for (an error for each unknown one), or the default set. */
function outputSections(output, errors) {
  const sections = normalizeStringList(output.sections, 8, 40)
    .filter((section) => {
      if (SECTIONS.has(section)) return true
      errors.push(`Unsupported section: ${section}`)
      return false
    })
  return sections.length ? sections : ['previous_work', 'signals', 'question', 'references', 'image']
}

/** A required image policy adds the image section when it is missing. */
function requireImageSection(imagePolicy, sections, warnings) {
  if (imagePolicy === 'required' && !sections.includes('image')) {
    warnings.push('Image policy is required, so the image section was added.')
    sections.push('image')
  }
}

/** Optional delivery look, plus a warning for each output key that is not kept. */
function outputAppearance(output, warnings) {
  warnUnknownKeys(output, OUTPUT_KEYS, 'output', warnings)
  const appearance = normalizeRecipeAppearance(output.appearance, warnings)
  return appearance ? { appearance } : {}
}

function normalizeStringList(value, limit, itemLimit) {
  return (Array.isArray(value) ? value : [])
    .map((item) => String(item || '').trim().slice(0, itemLimit))
    .filter(Boolean)
    .slice(0, limit)
}

function isHttpUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function clampInteger(value, min, max, fallback) {
  const num = Number(value)
  return Number.isInteger(num) ? Math.min(max, Math.max(min, num)) : fallback
}

function triggerHuman(type) {
  if (type === 'uploaded_asset') return 'Uploaded image/asset'
  if (type === 'canvas_activity') return 'Canvas activity'
  if (type === 'transcript_import') return 'Transcript import'
  return 'Manual'
}
