/**
 * The named values of a kit-drawn SVG graphic, as fields a person can change.
 *
 * Em draws a graphic as a program and puts a name to the sizes, weights and
 * colours that matter (shared/svgKit.js). This shows those names in the Source
 * panel. Changing one sends the program, with that one value replaced, to the
 * runtime's sandbox (/api/kit/run), and the redrawn graphic comes back: every
 * shared point is recomputed, so nothing drifts. The program never runs in the
 * window.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { kitIntents, kitValues, readProgram, setKitValue } from '../../../shared/svgKitProgram.js'

const REDRAW_DELAY_MS = 180

/** The open board's id, from the address: /home, /canvas/<date>, /project/<name>. */
function boardIdFromLocation() {
  const [, kind, name] = (typeof window !== 'undefined' ? window.location.pathname : '').split('/')
  if (kind === 'canvas' && name) return `daily-${decodeURIComponent(name)}`
  if (kind === 'project' && name) return `project-${decodeURIComponent(name)}`
  return kind === 'home' ? 'home' : null
}

async function redraw(program) {
  const response = await fetch('/api/kit/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ program, canvasId: boardIdFromLocation() }),
  })
  if (!response.ok) return { error: 'The graphic could not be redrawn.' }
  return response.json()
}

function applyPendingValues(program, edits) {
  let edited = program
  for (const [key, typed] of Object.entries(edits)) edited = setKitValue(edited, key, typed)
  return edited
}

/**
 * The values of the graphic whose source is `source`, and a way to change one.
 * `onRedrawn(svg)` gets the new source once the sandbox has drawn it. The
 * latest change wins: an answer to an older one is dropped.
 */
export function useKitValues(shape, onRedrawn) {
  // Only an SVG graphic carries a program; a diagram's source is left alone.
  const source = shape?.props?.renderer === 'svg' ? (shape.props.source ?? '') : ''
  const saved = useMemo(() => readProgram(source), [source])
  const values = useMemo(() => (saved ? kitValues(saved.program) : []), [saved])
  const intents = useMemo(() => (saved ? kitIntents(source) : []), [saved, source])
  const [pending, setPending] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const timer = useRef(null)
  const flushRef = useRef(null)
  const pendingRef = useRef({})
  const mounted = useRef(true)
  const ticket = useRef(0)
  const program = saved?.program

  const flush = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = null
    const pendingRun = flushRef.current
    flushRef.current = null
    if (pendingRun) pendingRun()
  }, [])

  // A new source (Em's edit, an undo) is the truth again: forget unsent typing.
  // An answer still on its way for the old program must not land on top of the new one.
  useEffect(() => {
    clearTimeout(timer.current)
    timer.current = null
    flushRef.current = null
    pendingRef.current = {}
    ticket.current += 1
    setBusy(false)
    setPending({})
    setError(null)
  }, [source])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      flush()
    }
  }, [flush])

  const change = useCallback((name, value) => {
    const next = { ...pendingRef.current, [name]: value }
    pendingRef.current = next
    setPending(next)
    const run = async () => {
      timer.current = null
      flushRef.current = null
      const edited = applyPendingValues(program, next)
      if (edited === program) return
      const mine = ++ticket.current
      if (mounted.current) setBusy(true)
      const result = await redraw(edited).catch(() => ({ error: 'The graphic could not be redrawn.' }))
      if (mine !== ticket.current) return
      if (mounted.current) {
        setBusy(false)
        setError(result.error || null)
      }
      if (!result.svg) return
      try {
        await onRedrawn(result.svg)
      } catch (failed) {
        if (mounted.current) setError(String(failed?.message || failed || 'The graphic could not be drawn.'))
      }
    }
    clearTimeout(timer.current)
    flushRef.current = run
    timer.current = setTimeout(run, REDRAW_DELAY_MS)
  }, [program, onRedrawn])

  return { intents, values: values.map(entry => ({ ...entry, shown: pending[entry.name] ?? entry.value })), editedByHand: Boolean(saved?.editedByHand), busy, error, change, flush }
}

/** "barTop" → "bar top": the name as a person reads it. */
const label = name => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase()

function ValueField({ entry, onChange }) {
  const id = `kit-value-${entry.name}`
  const common = { id, 'data-testid': `kit-value-${entry.name}`, 'aria-label': label(entry.name) }
  if (entry.kind === 'number') {
    const step = Number.isInteger(Number(entry.value)) ? 1 : 0.5
    return <input {...common} className="nce-kit-values__number" type="number" step={step} value={entry.shown}
      onChange={e => onChange(entry.name, e.target.value)} onKeyDown={e => e.stopPropagation()} />
  }
  if (entry.kind === 'colour') {
    const hex = /^#[0-9a-f]{6}$/i.test(entry.shown) ? entry.shown : '#000000'
    return <input {...common} className="nce-kit-values__colour" type="color" value={hex}
      onChange={e => onChange(entry.name, e.target.value.toUpperCase())} />
  }
  return <input {...common} className="nce-kit-values__text" type="text" value={entry.shown} spellCheck={false}
    onChange={e => onChange(entry.name, e.target.value)} onKeyDown={e => e.stopPropagation()} />
}

/** The intended design Em wrote for the graphic and its parts: what each is, and what an edit should keep true. */
function KitIntents({ intents }) {
  if (!intents.length) return null
  return (
    <div className="nce-kit-values__intents" data-testid="kit-intents">
      <div className="nce-kit-values__head"><span>Intended design</span></div>
      {intents.map(({ part, intent }) => (
        <div key={part || 'whole'} className="nce-kit-values__intent">
          {part ? <span className="nce-kit-values__name">{label(part)}</span> : null}
          <span>{intent}</span>
        </div>
      ))}
    </div>
  )
}

export function KitValues({ values, intents = [], editedByHand, busy, error, onChange }) {
  if (!values.length && !intents.length) return null
  return (
    <div className="nce-kit-values" data-testid="kit-values" data-busy={busy ? 'true' : 'false'}>
      <KitIntents intents={intents} />
      <div className="nce-kit-values__head">
        <span>Values</span>
        {busy ? <span className="nce-kit-values__note">Redrawing…</span> : null}
      </div>
      {editedByHand ? (
        <div className="nce-kit-values__warn" data-testid="kit-values-warning">
          The source was edited by hand. Changing a value redraws the graphic from its program and replaces those edits.
        </div>
      ) : null}
      {error ? <div className="nce-kit-values__warn" data-testid="kit-values-error">{String(error).slice(0, 200)}</div> : null}
      <div className="nce-kit-values__grid">
        {values.map(entry => (
          <label key={entry.name} className="nce-kit-values__row" htmlFor={`kit-value-${entry.name}`}>
            <span className="nce-kit-values__name">{label(entry.name)}</span>
            <ValueField entry={entry} onChange={onChange} />
          </label>
        ))}
      </div>
    </div>
  )
}
