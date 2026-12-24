/**
 * Settings → Canvas: how new things look when you draw them.
 *
 * The person picks a starting style per tool (shape fill, arrow line, sticky
 * colour, text font, pen). The runtime keeps the choice in OS app-data
 * (`canvas-defaults.json`, src/runtime/canvas-defaults-setting.js), so it is
 * per Mac and per vault, never board content. The canvas starts every tool
 * from it (`applyCanvasDefaults` in src/canvas-engine/core/store.js); changing
 * a style on the canvas still carries to the next item until the board reloads.
 *
 * A missing value means "A6's own default". Shared by the runtime and the UI.
 */

/** A6's own starting style. Must match DEFAULT_TOOL_STYLES in the canvas store (tested). */
export const A6_CANVAS_DEFAULTS = Object.freeze({
  shape: Object.freeze({ fill: '#FAE4E0' }),
  sticky: Object.freeze({ color: '#F5CA49', fontFamily: 'serif' }),
  text: Object.freeze({ fontFamily: 'serif', fontSize: 32 }),
  arrow: Object.freeze({ color: '#2A2928', dash: 'dashed', routing: 'curved', strokeWidth: 2 }),
  line: Object.freeze({ color: '#2A2928' }),
  pen: Object.freeze({ color: '#1A1A1A', size: 4 }),
  // No fixed background: a new board shows the one last picked on any board.
  board: Object.freeze({ colorPicker: 'grid', dailyStart: 'calendar' }),
})

/** Default color picker layout across Settings and canvas toolbars. */
export const COLOR_PICKER_OPTIONS = [
  { value: 'grid', label: 'Paper grid' },
  { value: 'sliders', label: 'OKLCH sliders' },
]

/** Background for boards that have no pattern of their own (src/lib/canvas-view.js). */
export const BACKGROUND_OPTIONS = [
  { value: 'cells', label: 'Cells (A1–L12)' },
  { value: 'off', label: 'Blank' },
  { value: 'dots', label: 'Dots' },
  { value: 'page', label: 'A6 page' },
  { value: 'pages', label: 'A6 grid' },
]

/**
 * What a daily board is given the first time it is opened on its own day
 * (src/canvas-engine/core/dailyLeafSeed.js). A named choice, not an on/off, so
 * another way to start the day can join the list.
 */
export const DAILY_START_OPTIONS = [
  { value: 'calendar', label: 'Calendar sheet' },
  { value: 'none', label: 'Nothing' },
]

export const FONT_OPTIONS = [
  { value: 'sans', label: 'Sans' },
  { value: 'serif', label: 'Serif' },
  { value: 'mono', label: 'Mono' },
]
export const TEXT_SIZE_OPTIONS = [12, 14, 18, 24, 32, 36, 48, 64].map((size) => ({ value: size, label: `${size}` }))
export const DASH_OPTIONS = [
  { value: 'solid', label: 'Solid' },
  { value: 'dashed', label: 'Dashed' },
  { value: 'dotted', label: 'Dotted' },
]
export const ROUTING_OPTIONS = [
  { value: 'direct', label: 'Straight' },
  { value: 'curved', label: 'Curved' },
  { value: 'elbow', label: 'Elbow' },
]
export const ARROW_WEIGHT_OPTIONS = [
  { value: 2, label: 'Thin' },
  { value: 4, label: 'Medium' },
  { value: 6, label: 'Thick' },
]
export const PEN_SIZE_OPTIONS = [
  { value: 2, label: 'Fine' },
  { value: 4, label: 'Medium' },
  { value: 8, label: 'Bold' },
]

const hex = (value) => {
  if (typeof value !== 'string') return undefined
  const v = value.trim()
  return /^#[0-9a-fA-F]{6}$/.test(v) ? v.toUpperCase() : undefined
}
const oneOf = (options) => (value) => (options.some((option) => option.value === value) ? value : undefined)

/** Each field and how a saved value is checked. Anything else is dropped. */
const FIELDS = {
  shape: { fill: hex },
  sticky: { color: hex, fontFamily: oneOf(FONT_OPTIONS) },
  text: { fontFamily: oneOf(FONT_OPTIONS), fontSize: oneOf(TEXT_SIZE_OPTIONS) },
  arrow: { color: hex, dash: oneOf(DASH_OPTIONS), routing: oneOf(ROUTING_OPTIONS), strokeWidth: oneOf(ARROW_WEIGHT_OPTIONS) },
  line: { color: hex },
  pen: { color: hex, size: oneOf(PEN_SIZE_OPTIONS) },
  board: {
    background: oneOf(BACKGROUND_OPTIONS),
    colorPicker: oneOf(COLOR_PICKER_OPTIONS),
    dailyStart: oneOf(DAILY_START_OPTIONS),
  },
}

/** Keep only known, valid values: `{ arrow: { routing: 'elbow' } }`. Empty groups are left out. */
export function normalizeCanvasDefaults(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [group, fields] of Object.entries(FIELDS)) {
    const src = raw[group]
    if (!src || typeof src !== 'object') continue
    const kept = {}
    for (const [key, check] of Object.entries(fields)) {
      const value = check(src[key])
      if (value !== undefined) kept[key] = value
    }
    if (Object.keys(kept).length) out[group] = kept
  }
  return out
}

/**
 * Merge a patch into saved defaults. `null` (or A6's own value) for a field
 * clears it, so "A6 default" is never stored as a pinned value.
 */
export function mergeCanvasDefaults(saved, patch) {
  const next = {}
  const base = normalizeCanvasDefaults(saved)
  for (const group of Object.keys(FIELDS)) {
    const merged = { ...(base[group] || {}) }
    const changes = patch?.[group]
    if (changes && typeof changes === 'object') {
      for (const [key, value] of Object.entries(changes)) {
        if (value === null || value === A6_CANVAS_DEFAULTS[group]?.[key]) delete merged[key]
        else merged[key] = value
      }
    }
    next[group] = merged
  }
  return normalizeCanvasDefaults(next)
}

/** The value a control shows: the saved one, else A6's. */
export function effectiveCanvasDefault(saved, group, key) {
  return saved?.[group]?.[key] ?? A6_CANVAS_DEFAULTS[group]?.[key]
}

/**
 * The pattern a board with no choice of its own shows: the saved default,
 * else the one last picked anywhere (`lastBackground`).
 */
export function defaultBoardBackground(defaults, lastBackground) {
  return normalizeCanvasDefaults(defaults).board?.background ?? lastBackground ?? null
}

/** Saved defaults → canvas tool-style patches, keyed by the store's tool names. */
export function toolStylesFromCanvasDefaults(defaults) {
  const d = normalizeCanvasDefaults(defaults)
  const out = {}
  if (d.shape) out.primitive = { ...d.shape }
  if (d.sticky) out.sticky = { ...d.sticky }
  if (d.text) out.text = { ...d.text }
  if (d.arrow) out.arrow = { ...d.arrow }
  if (d.line) out.line = { ...d.line }
  if (d.pen) out.draw = { ...d.pen }
  return out
}

/** Window event the Settings page sends after a save; detail = the saved defaults. */
export const CANVAS_DEFAULTS_CHANGED_EVENT = 'a6:canvas-defaults-changed'
