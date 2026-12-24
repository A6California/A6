import { useCallback, useEffect, useRef, useState } from 'react'
import { SettingsNote, SettingsPageHeader } from '../components/settings/SettingsRow.jsx'
import { ErrorLine, Switch } from '../components/settings/controls.jsx'

const WEEK_DAYS = [
  { dow: 1, label: 'MON' },
  { dow: 2, label: 'TUE' },
  { dow: 3, label: 'WED' },
  { dow: 4, label: 'THU' },
  { dow: 5, label: 'FRI' },
  { dow: 6, label: 'SAT' },
  { dow: 0, label: 'SUN' },
]

async function fetchEditions() {
  const res = await fetch('/api/editions')
  if (!res.ok) throw new Error('Editions could not be loaded.')
  return res.json()
}

async function postEditionAction(payload) {
  const res = await fetch('/api/editions/action', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || 'Could not update that edition.')
  return data
}

function fitSpecimen(preview) {
  const bw = Math.max(1, preview?.w || 1)
  const bh = Math.max(1, preview?.h || 1)
  const scale = Math.min(24 / bw, 28 / bh)
  const width = Math.max(12, Math.round(bw * scale))
  const height = Math.max(12, Math.round(bh * scale))
  return { scale, ox: Math.round((28 - width) / 2), oy: Math.round((30 - height) / 2) }
}

function SpecimenShape({ shape, fit }) {
  const x = fit.ox + shape.dx * fit.scale
  const y = fit.oy + shape.dy * fit.scale
  const w = Math.max(4, shape.w * fit.scale)
  const h = Math.max(4, shape.h * fit.scale)
  const showLines = (shape.type === 'document' || shape.role === 'rewrite') && w >= 12 && h >= 14
  return (
    <g>
      <rect
        x={x + 0.5}
        y={y + 0.5}
        width={Math.max(3, w - 1)}
        height={Math.max(3, h - 1)}
        rx={w > 12 ? 3 : 1.5}
        fill={shape.fill || 'var(--surface-canvas)'}
        stroke="var(--text-primary)"
        strokeOpacity="0.16"
      />
      {showLines && (
        <>
          <rect x={x + 3.5} y={y + 5} width={Math.max(4, w * 0.48)} height="1.8" rx="0.9" fill="var(--text-primary)" fillOpacity="0.58" />
          <rect x={x + 3.5} y={y + 9.5} width={Math.max(4, w * 0.65)} height="1.4" rx="0.7" fill="var(--text-primary)" fillOpacity="0.22" />
          <rect x={x + 3.5} y={y + 13} width={Math.max(4, w * 0.54)} height="1.4" rx="0.7" fill="var(--text-primary)" fillOpacity="0.22" />
        </>
      )}
    </g>
  )
}

function SpecimenThumb({ preview, title }) {
  const shapes = preview?.shapes || []
  const fit = fitSpecimen(preview)
  return (
    <svg className="settings-ed__thumb" width="28" height="30" viewBox="0 0 28 30" fill="none" aria-hidden="true">
      <title>{title || 'Specimen preview'}</title>
      {shapes.length === 0 && (
        <rect x="4.5" y="2.5" width="19" height="25" rx="3" fill="var(--surface-canvas)" stroke="var(--text-primary)" strokeOpacity="0.16" />
      )}
      {shapes.map((shape, idx) => <SpecimenShape key={idx} shape={shape} fit={fit} />)}
    </svg>
  )
}

function DayDots({ days }) {
  const active = new Set(Array.isArray(days) ? days : [])
  return (
    <span className="settings-ed__dots" aria-hidden="true">
      {WEEK_DAYS.map((day) => (
        <span
          key={day.dow}
          className={`settings-ed__dot${active.has(day.dow) ? ' settings-ed__dot--on' : ''}`}
        />
      ))}
    </span>
  )
}

function RhythmChip({ item, hoveredId, onHover }) {
  const cls = [
    'settings-rhythm__chip',
    !item.enabled && 'settings-rhythm__chip--paused',
    hoveredId === item.id && 'settings-rhythm__chip--hi',
  ].filter(Boolean).join(' ')
  return (
    <button
      type="button"
      className={cls}
      title={`${item.name} — ${item.schedule?.time || item.when}`}
      onMouseEnter={() => onHover(item.id)}
      onMouseLeave={() => onHover('')}
      onFocus={() => onHover(item.id)}
      onBlur={() => onHover('')}
    >
      <span className="settings-rhythm__pip" aria-hidden="true" />
      <span className="settings-rhythm__time">{item.schedule?.time || '—'}</span>
    </button>
  )
}

function slotsForDay(editions, dow) {
  return editions
    .filter((item) => item.schedule?.days?.includes(dow))
    .sort((a, b) => String(a.schedule?.time || '').localeCompare(String(b.schedule?.time || '')))
}

function WeeklyRhythmStrip({ editions, hoveredId, onHover }) {
  const todayDow = new Date().getDay()
  return (
    <div className="settings-rhythm" data-testid="settings-editions-rhythm" aria-label="Weekly schedule">
      {WEEK_DAYS.map((day) => {
        const slots = slotsForDay(editions, day.dow)
        const isToday = day.dow === todayDow
        return (
          <div key={day.dow} className={`settings-rhythm__day${isToday ? ' settings-rhythm__day--today' : ''}`}>
            <div className="settings-rhythm__head">
              <span>{day.label}</span>
              {isToday && <span className="settings-rhythm__today" aria-hidden="true" />}
            </div>
            <div className="settings-rhythm__slots">
              {slots.length === 0 && <div className="settings-rhythm__empty" aria-hidden="true" />}
              {slots.map((item) => <RhythmChip key={item.id} item={item} hoveredId={hoveredId} onHover={onHover} />)}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function useMenuDismiss(open, wrapRef, onClose) {
  useEffect(() => {
    if (!open) return undefined
    const onPointer = (event) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target)) onClose()
    }
    const onKey = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
      wrapRef.current?.querySelector('[data-testid="settings-edition-more"]')?.focus({ preventScroll: true })
    }
    window.addEventListener('pointerdown', onPointer, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('pointerdown', onPointer, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open, wrapRef, onClose])
}

function OverflowMenuPanel({ item, busyKey, onTrigger }) {
  const running = busyKey === `run:${item.id}`
  const reverting = busyKey === `revert:${item.id}`
  const removing = busyKey === `remove:${item.id}`
  return (
    <div className="settings-ed__menu" role="menu">
      {item.kept && (
        <div className="settings-ed__menu-info">
          <div className="settings-ed__menu-kicker">Look kept</div>
          <div className="settings-ed__menu-copy">{item.kept}</div>
          {item.lastLearnedNote && <div className="settings-ed__menu-note">Learned: {item.lastLearnedNote}</div>}
        </div>
      )}
      <button type="button" role="menuitem" className="settings-ed__menu-item" disabled={running} onClick={() => onTrigger(`run:${item.id}`, { action: 'run', id: item.id })}>
        {running ? 'Starting…' : 'Run now'}
      </button>
      {item.canRevert && (
        <button type="button" role="menuitem" className="settings-ed__menu-item" disabled={reverting} onClick={() => onTrigger(`revert:${item.id}`, { action: 'revert', id: item.id })}>
          {reverting ? 'Reverting…' : 'Undo last edit'}
        </button>
      )}
      <button type="button" role="menuitem" className="settings-ed__menu-item settings-ed__menu-item--danger" disabled={removing} data-testid="settings-edition-remove" onClick={() => onTrigger(`remove:${item.id}`, { action: 'remove', id: item.id })}>
        {removing ? 'Removing…' : 'Remove'}
      </button>
    </div>
  )
}

function OverflowMenu({ item, busyKey, onAction }) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef(null)
  const close = useCallback(() => setOpen(false), [])
  useMenuDismiss(open, wrapRef, close)

  function trigger(key, payload) {
    setOpen(false)
    onAction(key, payload)
  }

  return (
    <div ref={wrapRef} className="settings-ed__menu-wrap">
      <button
        type="button"
        className="settings-ed__more"
        aria-label={`More actions for ${item.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="settings-edition-more"
        onClick={() => setOpen((was) => !was)}
      >
        ···
      </button>
      {open && <OverflowMenuPanel item={item} busyKey={busyKey} onTrigger={trigger} />}
    </div>
  )
}

function destinationText(item) {
  if (item.destinationKind === 'board') return `→ ${item.destination}`
  return item.destination || 'Daily board'
}

function EditionRowMeta({ item, paused }) {
  const timeText = `${item.schedule?.time || item.when}${paused ? ' · Paused' : ''}`
  return (
    <div className="settings-ed__body">
      <div className="settings-ed__head">
        <span className="settings-ed__name">{item.name}</span>
        {item.scheduled && item.schedule && <DayDots days={item.schedule.days} />}
        {item.scheduled && <span className="settings-ed__time">{timeText}</span>}
        <span className="settings-ed__dest" data-testid="settings-edition-destination">{destinationText(item)}</span>
      </div>
      {item.intent && <p className="settings-ed__job" data-testid="settings-edition-intent">{item.intent}</p>}
    </div>
  )
}

function EditionRowControls({ item, busyKey, onAction }) {
  const toggling = busyKey === `toggle:${item.id}`
  const running = busyKey === `run:${item.id}`
  const runCls = `settings-ed__run${item.scheduled && !running ? ' settings-ed__run--hover' : ''}`
  return (
    <div className="settings-ed__controls">
      <button type="button" className={runCls} disabled={running} data-testid="settings-edition-run" onClick={() => onAction(`run:${item.id}`, { action: 'run', id: item.id })}>
        {running ? 'Starting…' : 'Run'}
      </button>
      {item.scheduled && (
        <Switch
          checked={item.enabled}
          disabled={toggling}
          label={`${item.enabled ? 'Pause' : 'Resume'} ${item.name}`}
          testId="settings-edition-toggle"
          onChange={(next) => onAction(`toggle:${item.id}`, { action: next ? 'resume' : 'pause', id: item.id })}
        />
      )}
      <OverflowMenu item={item} busyKey={busyKey} onAction={onAction} />
    </div>
  )
}

function EditionIndexRow({ item, isFirst, hovered, onHover, busyKey, onAction }) {
  const paused = item.scheduled && !item.enabled
  const rowCls = ['settings-ed__row', paused && 'settings-ed__row--paused', hovered && 'settings-ed__row--hi'].filter(Boolean).join(' ')
  return (
    <div
      id={isFirst ? 'editions.active' : undefined}
      data-setting-id={isFirst ? 'editions.active' : undefined}
      data-testid="settings-edition-item"
      className={rowCls}
      onMouseEnter={() => onHover(item.id)}
      onMouseLeave={() => onHover('')}
    >
      <SpecimenThumb preview={item.specimenPreview} title={item.kept} />
      <EditionRowMeta item={item} paused={paused} />
      <EditionRowControls item={item} busyKey={busyKey} onAction={onAction} />
    </div>
  )
}

function EditionGroup({ title, testId, items, markFirst, hoveredId, onHover, busyKey, onAction }) {
  if (!items.length) return null
  return (
    <section className="settings-ed__group" data-testid={testId}>
      <div className="settings-ed__group-label">{title}</div>
      <div className="settings-ed__rows">
        {items.map((item, index) => (
          <EditionIndexRow
            key={item.id}
            item={item}
            isFirst={markFirst && index === 0}
            hovered={hoveredId === item.id}
            onHover={onHover}
            busyKey={busyKey}
            onAction={onAction}
          />
        ))}
      </div>
    </section>
  )
}

function legacySummaryText(items) {
  if (items.length === 1) {
    const only = items[0]
    return `1 earlier schedule · ${only.name} (${only.enabled ? 'Running' : 'Paused'})`
  }
  const active = items.filter((item) => item.enabled).length
  return active > 0 ? `${items.length} earlier schedules · ${active} running` : `${items.length} earlier schedules · all paused`
}

function LegacyRow({ item, busyKey, onAction }) {
  const toggling = busyKey === `legacy-toggle:${item.id}`
  const removing = busyKey === `legacy-remove:${item.id}`
  return (
    <div data-testid="settings-legacy-schedule-item" className={`settings-ed__row settings-ed__row--legacy${item.enabled ? '' : ' settings-ed__row--paused'}`}>
      <div className="settings-ed__body">
        <div className="settings-ed__head">
          <span className="settings-ed__name">{item.name}</span>
          <span className="settings-ed__time">{item.when}{item.enabled ? '' : ' · Paused'}</span>
        </div>
        {item.intent && <p className="settings-ed__job">{item.intent}</p>}
      </div>
      <div className="settings-ed__controls">
        <button type="button" className="settings-ed__run settings-ed__run--quiet" disabled={removing} data-testid="settings-legacy-remove" onClick={() => onAction(`legacy-remove:${item.id}`, { action: 'legacy_remove', id: item.id })}>
          {removing ? 'Removing…' : 'Remove'}
        </button>
        <Switch
          checked={item.enabled}
          disabled={toggling}
          label={`${item.enabled ? 'Pause' : 'Resume'} ${item.name}`}
          testId="settings-legacy-toggle"
          onChange={(next) => onAction(`legacy-toggle:${item.id}`, { action: next ? 'legacy_resume' : 'legacy_pause', id: item.id })}
        />
      </div>
    </div>
  )
}

function LegacyFooter({ items, busyKey, onAction }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="settings-ed__legacy" data-testid="settings-editions-legacy" id="editions.legacy" data-setting-id="editions.legacy">
      <div className="settings-ed__legacy-bar">
        <span>{legacySummaryText(items)}</span>
        <button type="button" className="settings-ed__legacy-toggle" data-testid="settings-legacy-expand" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
          {open ? 'Hide' : 'Show'}
        </button>
      </div>
      {open && (
        <div className="settings-ed__rows settings-ed__legacy-rows">
          {items.map((item) => <LegacyRow key={item.id} item={item} busyKey={busyKey} onAction={onAction} />)}
        </div>
      )}
    </section>
  )
}

function PendingBar({ runs, busyKey, onAction }) {
  return (
    <section className="settings-ed__pending" data-testid="settings-editions-pending">
      <div className="settings-ed__group-label">Waiting to land</div>
      <div className="settings-ed__rows">
        {runs.map((run) => {
          const cancelling = busyKey === `discard:${run.jobId}`
          return (
            <div key={run.jobId} className="settings-ed__row settings-ed__row--legacy">
              <div className="settings-ed__body">
                <div className="settings-ed__head">
                  <span className="settings-ed__name">{run.title}</span>
                  <span className="settings-ed__dest">→ {run.boardTitle || run.surfaceId}</span>
                </div>
              </div>
              <div className="settings-ed__controls">
                <button type="button" className="settings-ed__run settings-ed__run--quiet" disabled={cancelling} data-testid="settings-edition-discard" onClick={() => onAction(`discard:${run.jobId}`, { action: 'discard_pending', jobId: run.jobId })}>
                  {cancelling ? 'Cancelling…' : 'Cancel'}
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function noticeForAction(action, next) {
  if (action === 'run') return next.confirm || 'Started a fresh run.'
  if (action === 'discard_pending') return next.confirm || 'Cancelled waiting run.'
  return ''
}

/** Settings → Editions: monochrome weekly rhythm strip + quiet hairline index of scheduled and on-demand Editions. */
export function EditionsSettings() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busyKey, setBusyKey] = useState('')
  const [hoveredId, setHoveredId] = useState('')

  const load = useCallback(async () => {
    try {
      setData(await fetchEditions())
      setError('')
    } catch (failure) {
      setData((current) => current ?? { editions: [], legacySchedules: [], pendingRuns: [] })
      setError(failure.message)
    }
  }, [])
  useEffect(() => { load() }, [load])

  async function runAction(key, payload) {
    setBusyKey(key)
    setNotice('')
    try {
      const next = await postEditionAction(payload)
      setData({ editions: next.editions || [], legacySchedules: next.legacySchedules || [], pendingRuns: next.pendingRuns || [] })
      setError('')
      setNotice(noticeForAction(payload.action, next))
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusyKey('')
    }
  }

  const editions = data?.editions || []
  const scheduled = editions.filter((item) => item.scheduled)
  const onDemand = editions.filter((item) => !item.scheduled)
  const legacySchedules = data?.legacySchedules || []
  const pendingRuns = data?.pendingRuns || []

  return (
    <div className="settings-ed" data-testid="settings-editions">
      <SettingsPageHeader title="Editions">
        Show Em an example on any board — run it on a rhythm or on demand.
      </SettingsPageHeader>
      {error && <ErrorLine testId="settings-editions-error">{error}</ErrorLine>}
      {notice && <SettingsNote>{notice}</SettingsNote>}
      {pendingRuns.length > 0 && <PendingBar runs={pendingRuns} busyKey={busyKey} onAction={runAction} />}
      {scheduled.length > 0 && <WeeklyRhythmStrip editions={scheduled} hoveredId={hoveredId} onHover={setHoveredId} />}
      {data && editions.length === 0 && (
        <div id="editions.active" data-setting-id="editions.active" className="settings-ed__empty">
          No editions yet. Select something on a board and tell Em “make this an edition every weekday at 6”, or ask her for a starter edition.
        </div>
      )}
      <EditionGroup title="Scheduled" testId="settings-editions-list" items={scheduled} markFirst hoveredId={hoveredId} onHover={setHoveredId} busyKey={busyKey} onAction={runAction} />
      <EditionGroup title="On demand" testId="settings-editions-ondemand" items={onDemand} markFirst={scheduled.length === 0} hoveredId={hoveredId} onHover={setHoveredId} busyKey={busyKey} onAction={runAction} />
      {legacySchedules.length > 0 && <LegacyFooter items={legacySchedules} busyKey={busyKey} onAction={runAction} />}
    </div>
  )
}
