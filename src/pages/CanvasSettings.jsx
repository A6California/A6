import { useCallback, useEffect, useRef, useState } from 'react'
import { SettingsNote, SettingsPageHeader, SettingsRow, SettingsSection } from '../components/settings/SettingsRow.jsx'
import { ErrorLine, SelectControl } from '../components/settings/controls.jsx'
import { ColorPickerButton } from '../components/ui/ColorPicker.jsx'
import { writeColorPickerMode } from '../components/ui/colorUtils.js'
import {
  A6_CANVAS_DEFAULTS,
  ARROW_WEIGHT_OPTIONS,
  BACKGROUND_OPTIONS,
  CANVAS_DEFAULTS_CHANGED_EVENT,
  COLOR_PICKER_OPTIONS,
  DAILY_START_OPTIONS,
  DASH_OPTIONS,
  FONT_OPTIONS,
  PEN_SIZE_OPTIONS,
  ROUTING_OPTIONS,
  TEXT_SIZE_OPTIONS,
  effectiveCanvasDefault,
} from '../lib/canvas-defaults.js'
import { getSetting } from '../settings/registry.js'
import { readStoredNativeColorPalette } from '../canvas-engine/utils/nativeColorPalette.js'

const FONT_CSS = {
  sans: "'Inter', system-ui, sans-serif",
  serif: 'Georgia, "Times New Roman", serif',
  mono: '"SF Mono", "Courier New", monospace',
}

async function fetchDefaults() {
  const res = await fetch('/api/canvas/defaults')
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `Could not load canvas defaults (${res.status})`)
  return data.defaults || {}
}

async function postDefaults(body) {
  const res = await fetch('/api/canvas/defaults', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `Save failed (${res.status})`)
  return data.defaults || {}
}

const controlLabel = (id) => {
  const setting = getSetting(id)
  return `${setting.section} ${setting.label.toLowerCase()}`
}

/** Option labels say which one is A6's own, so "back to default" is one pick away. */
function markDefault(options, group, key) {
  const own = A6_CANVAS_DEFAULTS[group][key]
  return options.map((option) => ({
    value: String(option.value),
    label: option.value === own ? `${option.label} (A6 default)` : option.label,
  }))
}

/** Board background in the preview; the page patterns read as plain paper at this size. */
const PREVIEW_BACKGROUND = {
  dots: 'url(#canvas-preview-dots)',
  cells: 'url(#canvas-preview-cells)',
  page: '#FFFFFF',
  pages: '#FFFFFF',
}

function arrowPath(routing) {
  if (routing === 'direct') return 'M 132 62 L 236 98'
  if (routing === 'elbow') return 'M 132 62 L 184 62 L 184 98 L 236 98'
  return 'M 132 62 C 184 62, 184 98, 236 98'
}

function dashArray(dash, width) {
  if (dash === 'dashed') return `${width * 3} ${width * 2.5}`
  if (dash === 'dotted') return `0.1 ${width * 2.5}`
  return undefined
}

/** A small board that draws each default as it is picked. */
function CanvasPreview({ saved }) {
  const v = (group, key) => effectiveCanvasDefault(saved, group, key)
  const arrowW = v('arrow', 'strokeWidth')
  const arrowColor = v('arrow', 'color')
  return (
    <svg className="settings-canvas-preview" viewBox="0 0 640 150" role="img"
      aria-label="Preview of new items on a board" data-testid="canvas-defaults-preview">
      <defs>
        <marker id="canvas-preview-head" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill={arrowColor} />
        </marker>
        <pattern id="canvas-preview-dots" width="12" height="12" patternUnits="userSpaceOnUse">
          <circle cx="6" cy="6" r="0.9" fill="rgba(0,0,0,0.28)" />
        </pattern>
        <pattern id="canvas-preview-cells" width="50" height="50" patternUnits="userSpaceOnUse">
          <path d="M 50 0 L 0 0 0 50" fill="none" stroke="rgba(0,0,0,0.1)" strokeWidth="1" />
        </pattern>
      </defs>
      {PREVIEW_BACKGROUND[saved?.board?.background] && (
        <rect x="0" y="0" width="640" height="150" fill={PREVIEW_BACKGROUND[saved.board.background]} data-testid="canvas-preview-background" />
      )}
      <g transform="translate(120 0)">
      <rect x="28" y="30" width="104" height="64" rx="6" fill={v('shape', 'fill')} stroke="rgba(0,0,0,0.12)" data-testid="canvas-preview-shape" />
      <path d={arrowPath(v('arrow', 'routing'))} fill="none" stroke={arrowColor} strokeWidth={arrowW}
        strokeDasharray={dashArray(v('arrow', 'dash'), arrowW)} strokeLinecap="round" strokeLinejoin="round"
        markerEnd="url(#canvas-preview-head)" data-testid="canvas-preview-arrow" />
      <g transform="rotate(-2 280 92)">
        <rect x="244" y="54" width="80" height="80" fill={v('sticky', 'color')} stroke="rgba(0,0,0,0.08)" data-testid="canvas-preview-sticky" />
        <text x="284" y="99" textAnchor="middle" fontSize="15" fill="rgba(0,0,0,0.8)" fontFamily={FONT_CSS[v('sticky', 'fontFamily')]}>Idea</text>
      </g>
      <text x="28" y="128" fontSize={Math.min(30, Math.max(11, v('text', 'fontSize')))} fill="rgba(0,0,0,0.85)"
        fontFamily={FONT_CSS[v('text', 'fontFamily')]} data-testid="canvas-preview-text">Text</text>
      <line x1="342" y1="28" x2="382" y2="28" stroke={v('line', 'color')} strokeWidth="1.5" strokeLinecap="round" />
      <path d="M 340 128 C 350 108, 362 140, 372 118 S 384 110, 388 122" fill="none" stroke={v('pen', 'color')}
        strokeWidth={v('pen', 'size')} strokeLinecap="round" opacity="0.88" data-testid="canvas-preview-pen" />
      </g>
    </svg>
  )
}

function CanvasLoadError({ error, loading, onRetry }) {
  return (
    <div data-testid="settings-canvas">
      <SettingsPageHeader title="Canvas" />
      {error && (
        <SettingsSection title="Canvas defaults">
          <SettingsRow
            description="Could not load your saved canvas defaults."
            below={<ErrorLine testId="canvas-defaults-error">{error}</ErrorLine>}
          >
            <button
              type="button"
              className="settings-btn"
              disabled={loading}
              onClick={onRetry}
              data-testid="canvas-defaults-retry"
            >
              {loading ? 'Retrying…' : 'Retry'}
            </button>
          </SettingsRow>
        </SettingsSection>
      )}
    </div>
  )
}

/** Settings → Canvas: how new shapes, arrows, stickies, text and pen strokes start. */
export function CanvasSettings() {
  const [saved, setSaved] = useState(null)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [loading, setLoading] = useState(true)
  const confirmedRef = useRef({})

  const applySaved = useCallback((next) => {
    confirmedRef.current = next
    setSaved(next)
    writeColorPickerMode(effectiveCanvasDefault(next, 'board', 'colorPicker'))
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const next = await fetchDefaults()
      applySaved(next)
      setLoadError('')
    } catch (err) {
      setLoadError(err?.message || 'Could not load canvas defaults.')
    } finally {
      setLoading(false)
    }
  }, [applySaved])

  useEffect(() => { load() }, [load])

  // Picks made quickly in a row: only the newest answer from the runtime is shown.
  const latest = useRef(0)

  async function save(body, optimistic) {
    setError('')
    if (optimistic) setSaved(optimistic)
    const ticket = ++latest.current
    try {
      const next = await postDefaults(body)
      if (ticket !== latest.current) return
      applySaved(next)
      window.dispatchEvent(new CustomEvent(CANVAS_DEFAULTS_CHANGED_EVENT, { detail: next }))
    } catch (err) {
      // A newer pick is on its way; its answer decides what the page shows.
      if (ticket !== latest.current) return
      setError(err.message)
      // Show what was really saved, not the pick that failed.
      fetchDefaults()
        .then((reverted) => { if (ticket === latest.current) applySaved(reverted) })
        .catch(() => { if (ticket === latest.current) applySaved(confirmedRef.current) })
    }
  }

  function set(group, key, value) {
    setSaved((current) => ({ ...current, [group]: { ...(current?.[group] || {}), [key]: value } }))
    save({ patch: { [group]: { [key]: value } } })
  }

  if (!saved) return <CanvasLoadError error={loadError} loading={loading} onRetry={load} />

  const palette = readStoredNativeColorPalette()
  const color = (group, key, id, testId) => (
    <SettingsRow id={id}>
      <ColorPickerButton
        label={controlLabel(id)}
        palette={palette}
        defaultValue={A6_CANVAS_DEFAULTS[group][key]}
        value={effectiveCanvasDefault(saved, group, key)}
        testId={testId}
        onChange={(next) => set(group, key, next)}
      />
    </SettingsRow>
  )
  const choice = (group, key, id, options, testId, toValue = String) => (
    <SettingsRow id={id}>
      <SelectControl label={controlLabel(id)} options={markDefault(options, group, key)}
        value={String(effectiveCanvasDefault(saved, group, key))} testId={testId}
        onChange={(next) => set(group, key, toValue(next))} />
    </SettingsRow>
  )
  const custom = Object.keys(saved).length > 0

  return (
    <div data-testid="settings-canvas">
      <SettingsPageHeader title="Canvas">
        How new things look when you add them. Change one on the board and the next one follows it until you reopen the board. Kept on this Mac, for this vault.
      </SettingsPageHeader>
      <CanvasPreview saved={saved} />
      <SettingsSection title="Boards">
        <SettingsRow id="canvas.background">
          <SelectControl label={controlLabel('canvas.background')} testId="canvas-default-background"
            options={[{ value: '', label: 'Last one I picked (A6 default)' }, ...BACKGROUND_OPTIONS]}
            value={saved.board?.background || ''}
            onChange={(next) => set('board', 'background', next || null)} />
        </SettingsRow>
        {choice('board', 'dailyStart', 'canvas.dailyStart', DAILY_START_OPTIONS, 'canvas-default-daily-start')}
        <SettingsRow id="canvas.colorPicker">
          <SelectControl label={controlLabel('canvas.colorPicker')} testId="canvas-default-color-picker"
            options={markDefault(COLOR_PICKER_OPTIONS, 'board', 'colorPicker')}
            value={effectiveCanvasDefault(saved, 'board', 'colorPicker')}
            onChange={(next) => {
              writeColorPickerMode(next)
              set('board', 'colorPicker', next)
            }} />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title="Shapes">
        {color('shape', 'fill', 'canvas.shapeFill', 'canvas-default-shape-fill')}
      </SettingsSection>
      <SettingsSection title="Sticky notes">
        {color('sticky', 'color', 'canvas.stickyColor', 'canvas-default-sticky-color')}
        {choice('sticky', 'fontFamily', 'canvas.stickyFont', FONT_OPTIONS, 'canvas-default-sticky-font')}
      </SettingsSection>
      <SettingsSection title="Text">
        {choice('text', 'fontFamily', 'canvas.textFont', FONT_OPTIONS, 'canvas-default-text-font')}
        {choice('text', 'fontSize', 'canvas.textSize', TEXT_SIZE_OPTIONS, 'canvas-default-text-size', Number)}
      </SettingsSection>
      <SettingsSection title="Arrows">
        {color('arrow', 'color', 'canvas.arrowColor', 'canvas-default-arrow-color')}
        {choice('arrow', 'dash', 'canvas.arrowLine', DASH_OPTIONS, 'canvas-default-arrow-line')}
        {choice('arrow', 'routing', 'canvas.arrowPath', ROUTING_OPTIONS, 'canvas-default-arrow-path')}
        {choice('arrow', 'strokeWidth', 'canvas.arrowWeight', ARROW_WEIGHT_OPTIONS, 'canvas-default-arrow-weight', Number)}
      </SettingsSection>
      <SettingsSection title="Lines">
        {color('line', 'color', 'canvas.lineColor', 'canvas-default-line-color')}
      </SettingsSection>
      <SettingsSection title="Pen">
        {color('pen', 'color', 'canvas.penColor', 'canvas-default-pen-color')}
        {choice('pen', 'size', 'canvas.penSize', PEN_SIZE_OPTIONS, 'canvas-default-pen-size', Number)}
      </SettingsSection>
      <SettingsSection title="Reset">
        <SettingsRow id="canvas.reset" below={<ErrorLine testId="canvas-defaults-error">{error}</ErrorLine>}>
          <button type="button" className="settings-btn" disabled={!custom} data-testid="canvas-defaults-reset"
            onClick={() => save({ reset: true }, {})}>
            Reset
          </button>
        </SettingsRow>
      </SettingsSection>
      <SettingsNote>Things Em adds keep their own look for now.</SettingsNote>
    </div>
  )
}
