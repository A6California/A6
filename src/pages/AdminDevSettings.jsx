import { useCallback, useEffect, useRef, useState } from 'react'
import {
  fetchAdminDevStatus,
  fetchAdminTraceDetail,
  fetchAdminTraces,
  updateAdminDevFlags,
} from '../services/adminDev.js'
import { SettingsNote, SettingsPageHeader, SettingsRow, SettingsSection } from '../components/settings/SettingsRow.jsx'
import { ErrorLine, Switch } from '../components/settings/controls.jsx'

const BUILTIN_FLAGS = Object.freeze([
  {
    key: 'voiceDebugBar',
    label: 'Voice debug bar',
    description: 'Show a compact live strip (model, phase, turns, estimated cost, worker state) above the voice pill.',
  },
])

function formatTraceTime(iso) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function formatTraceMeta(item) {
  const parts = []
  if (item.surfaceId) parts.push(item.surfaceId)
  if (item.kind === 'voice-call') {
    if (Number.isFinite(item.durationSec)) parts.push(`${item.durationSec}s`)
    if (Number.isFinite(item.estimatedCostUsd)) parts.push(`~$${item.estimatedCostUsd.toFixed(2)}`)
    if (Number.isFinite(item.turnCount)) parts.push(`${item.turnCount} turns`)
  } else if (item.kind === 'em-turn') {
    if (Number.isFinite(item.ms)) parts.push(`${(item.ms / 1000).toFixed(1)}s`)
    if (item.toolCount > 0) parts.push(`${item.toolCount} tools`)
  }
  const time = formatTraceTime(item.at)
  if (time) parts.push(time)
  return parts.join(' · ')
}

function shellQuote(text) {
  return `"${String(text || '').replace(/["\\$`]/g, '\\$&')}"`
}

function CopyButton({ value, label = 'Copy', testId }) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef(null)

  useEffect(() => () => clearTimeout(timerRef.current), [])

  const onCopy = () => {
    if (!value) return
    navigator.clipboard?.writeText(value).then(() => {
      setCopied(true)
      clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => setCopied(false), 1500)
    }).catch(() => {})
  }

  return (
    <button type="button" className="settings-btn" data-testid={testId} onClick={onCopy} disabled={!value}>
      {copied ? 'Copied' : label}
    </button>
  )
}

function CopyableLine({ label, value, testId }) {
  return (
    <div className="admin-dev-path-row">
      <div className="admin-dev-path-row__body">
        <div className="admin-dev-path-row__label">{label}</div>
        <code className="admin-dev-code" data-testid={testId}>{value || '—'}</code>
      </div>
      <CopyButton value={value} />
    </div>
  )
}

function PathsSection({ status }) {
  const sourceLabel = status.source === 'env' ? 'A6_ADMIN_DEV env override' : 'admin-dev.json'
  return (
    <SettingsSection title="Local config" testId="admin-dev-config-section">
      <SettingsRow
        id="adminDev.config"
        label="Machine config"
        description={`Enabled via ${sourceLabel}. Stored outside your vault so it persists across vaults and app updates.`}
        below={(
          <div className="admin-dev-paths">
            <CopyableLine label="Config file" value={status.configPath} testId="admin-dev-config-path" />
            <CopyableLine label="Active vault" value={status.vaultRoot} testId="admin-dev-vault-path" />
            <CopyableLine label="Traces folder" value={status.tracesDir} testId="admin-dev-traces-path" />
          </div>
        )}
      />
    </SettingsSection>
  )
}

function FlagsSection({ flags, busy, onToggle }) {
  const builtinKeys = new Set(BUILTIN_FLAGS.map((item) => item.key))
  const customKeys = Object.keys(flags || {}).filter((key) => !builtinKeys.has(key)).sort()
  return (
    <SettingsSection title="Dev flags" testId="admin-dev-flags-section">
      {BUILTIN_FLAGS.map((item) => (
        <SettingsRow key={item.key} id="adminDev.flags" label={item.label} description={item.description}>
          <Switch
            label={item.label}
            checked={flags?.[item.key] === true}
            disabled={busy}
            testId={`admin-dev-flag-${item.key}`}
            onChange={(next) => onToggle(item.key, next)}
          />
        </SettingsRow>
      ))}
      {customKeys.map((key) => (
        <SettingsRow key={key} label={key} description="Custom boolean flag from admin-dev.json.">
          <Switch
            label={key}
            checked={flags?.[key] === true}
            disabled={busy}
            testId={`admin-dev-flag-${key}`}
            onChange={(next) => onToggle(key, next)}
          />
        </SettingsRow>
      ))}
    </SettingsSection>
  )
}

function VoiceCallDetailBody({ trace }) {
  const turns = Array.isArray(trace.turns) ? trace.turns : []
  const workOutputs = Array.isArray(trace.workEvents) ? trace.workEvents : (Array.isArray(trace.workOutputs) ? trace.workOutputs : [])
  return (
    <div className="admin-dev-detail__sections">
      <div className="admin-dev-detail__meta">
        {[trace.model, trace.surfaceId, Number.isFinite(trace.durationSec) ? `${trace.durationSec}s` : '', Number.isFinite(trace.estimatedCostUsd) ? `~$${trace.estimatedCostUsd.toFixed(2)}` : '']
          .filter(Boolean).join(' · ')}
      </div>
      {trace.summary?.title && (
        <div className="admin-dev-detail__block">
          <div className="admin-dev-detail__label">Summary</div>
          <p className="admin-dev-detail__text">{trace.summary.title}</p>
        </div>
      )}
      {turns.length > 0 && (
        <div className="admin-dev-detail__block">
          <div className="admin-dev-detail__label">Transcript ({turns.length})</div>
          <div className="admin-dev-transcript">
            {turns.map((turn, idx) => (
              <div key={idx} className="admin-dev-transcript__line">
                <span className="admin-dev-transcript__role">{turn.role === 'user' ? 'You' : 'Em'}</span>
                <span>{turn.text}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      {workOutputs.length > 0 && (
        <div className="admin-dev-detail__block">
          <div className="admin-dev-detail__label">Worker tasks ({workOutputs.length})</div>
          <div className="admin-dev-transcript">
            {workOutputs.map((work, idx) => (
              <div key={idx} className="admin-dev-transcript__line">
                <span className="admin-dev-badge">{work.kind || 'work'}</span>
                <span>{work.instruction || work.summary || work.reply || ''}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function EmTurnDetailBody({ trace }) {
  const runs = Array.isArray(trace.runs) ? trace.runs : []
  const root = runs[0] || {}
  const toolRuns = runs.slice(1).filter((r) => r?.run_type === 'tool')
  return (
    <div className="admin-dev-detail__sections">
      <div className="admin-dev-detail__meta">
        {[root.extra?.metadata?.model, root.inputs?.board, toolRuns.length ? `${toolRuns.length} tool calls` : ''].filter(Boolean).join(' · ')}
      </div>
      {root.inputs?.message && (
        <div className="admin-dev-detail__block">
          <div className="admin-dev-detail__label">Input</div>
          <p className="admin-dev-detail__text">{root.inputs.message}</p>
        </div>
      )}
      {root.outputs?.reply && (
        <div className="admin-dev-detail__block">
          <div className="admin-dev-detail__label">Reply</div>
          <p className="admin-dev-detail__text">{root.outputs.reply}</p>
        </div>
      )}
      {root.error && <ErrorLine>{root.error}</ErrorLine>}
      {toolRuns.length > 0 && (
        <div className="admin-dev-detail__block">
          <div className="admin-dev-detail__label">Tools</div>
          <div className="admin-dev-tools">
            {toolRuns.map((tool, idx) => (
              <span key={tool.id || idx} className={`admin-dev-badge${tool.error ? ' admin-dev-badge--error' : ''}`}>
                {tool.name}{tool.error ? ' (err)' : ''}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function TraceDetailPane({ detail, loading, error }) {
  if (loading) return <div className="admin-dev-detail" data-testid="admin-dev-trace-detail"><SettingsNote>Loading trace…</SettingsNote></div>
  if (error) return <div className="admin-dev-detail" data-testid="admin-dev-trace-detail"><ErrorLine>{error}</ErrorLine></div>
  if (!detail?.trace) return null
  const jsonText = JSON.stringify(detail.trace, null, 2)
  const isVoice = detail.trace?.kind === 'voice-call' || String(detail.name || '').startsWith('voice-call-')
  return (
    <div className="admin-dev-detail" data-testid="admin-dev-trace-detail">
      <div className="admin-dev-detail__head">
        <code className="admin-dev-code">{detail.name}</code>
        <CopyButton value={jsonText} label="Copy JSON" testId="admin-dev-trace-copy" />
      </div>
      {isVoice ? <VoiceCallDetailBody trace={detail.trace} /> : (Array.isArray(detail.trace?.runs) ? <EmTurnDetailBody trace={detail.trace} /> : null)}
      <details className="admin-dev-raw">
        <summary className="admin-dev-raw__summary">Raw JSON</summary>
        <pre className="admin-dev-raw__pre">{jsonText}</pre>
      </details>
    </div>
  )
}

function TracesSection({ traces, loading, error, selectedName, detail, detailLoading, detailError, onRefresh, onSelect }) {
  return (
    <SettingsSection title="Traces" testId="admin-dev-traces-section">
      <SettingsRow
        id="adminDev.traces"
        label="Recent traces and voice calls"
        description="Local JSON traces from this vault’s OS app-data folder (or A6_TRACE_DIR)."
        below={(
          <div className="admin-dev-traces">
            {error && <ErrorLine>{error}</ErrorLine>}
            {!loading && !error && traces.length === 0 && (
              <SettingsNote>No local trace files found yet.</SettingsNote>
            )}
            {traces.length > 0 && (
              <div className="admin-dev-trace-list">
                {traces.map((item) => {
                  const active = item.name === selectedName
                  const badge = item.kind === 'voice-call' ? 'Voice' : (item.kind === 'em-turn' ? 'Em turn' : 'JSON')
                  return (
                    <button
                      key={item.name}
                      type="button"
                      className={`admin-dev-trace-row${active ? ' admin-dev-trace-row--active' : ''}`}
                      data-testid="admin-dev-trace-row"
                      aria-expanded={active}
                      onClick={() => onSelect(item.name)}
                    >
                      <div className="admin-dev-trace-row__top">
                        <span className={`admin-dev-badge${item.ok === false ? ' admin-dev-badge--error' : ''}`}>{badge}</span>
                        <span className="admin-dev-trace-row__title">{item.title || item.name}</span>
                      </div>
                      <div className="admin-dev-trace-row__meta">{formatTraceMeta(item)}</div>
                    </button>
                  )
                })}
              </div>
            )}
            {(selectedName || detailLoading || detailError) && (
              <TraceDetailPane detail={detail} loading={detailLoading} error={detailError} />
            )}
          </div>
        )}
      >
        <button
          type="button"
          className="settings-btn"
          data-testid="admin-dev-traces-refresh"
          disabled={loading}
          onClick={onRefresh}
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </SettingsRow>
    </SettingsSection>
  )
}

function CommandsSection({ vaultRoot }) {
  const vaultArg = shellQuote(vaultRoot)
  const commands = [
    { label: 'Voice smoke eval', value: `npm run eval:voice -- --live --smoke --vault ${vaultArg}` },
    { label: 'Voice compare + judge', value: `npm run eval:voice -- --live --compare --judge --vault ${vaultArg}` },
    { label: 'Disable Admin Dev', value: 'node scripts/admin-dev.mjs off' },
  ]
  return (
    <SettingsSection title="Commands" testId="admin-dev-commands-section">
      <SettingsRow
        id="adminDev.evals"
        label="CLI commands"
        description="Copy-ready commands pre-filled with this vault."
        below={(
          <div className="admin-dev-paths">
            {commands.map((cmd) => (
              <CopyableLine key={cmd.label} label={cmd.label} value={cmd.value} />
            ))}
          </div>
        )}
      />
    </SettingsSection>
  )
}

/** Settings → Admin Dev: machine-local developer tools hidden from public users. */
export function AdminDevSettings() {
  const [status, setStatus] = useState(null)
  const [traces, setTraces] = useState([])
  const [loadingTraces, setLoadingTraces] = useState(false)
  const [tracesError, setTracesError] = useState('')
  const [flagBusy, setFlagBusy] = useState(false)
  const [error, setError] = useState('')
  const [selectedName, setSelectedName] = useState('')
  const [detail, setDetail] = useState(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const loadTraces = useCallback(async () => {
    setLoadingTraces(true)
    setTracesError('')
    const res = await fetchAdminTraces()
    if (!mountedRef.current) return
    setLoadingTraces(false)
    if (res.error) {
      setTracesError(res.error)
      return
    }
    setTraces(res.traces)
  }, [])

  useEffect(() => {
    fetchAdminDevStatus().then((next) => {
      if (mountedRef.current) setStatus(next)
    })
    loadTraces()
  }, [loadTraces])

  async function onToggleFlag(name, value) {
    setFlagBusy(true)
    setError('')
    const res = await updateAdminDevFlags({ [name]: value })
    if (!mountedRef.current) return
    setFlagBusy(false)
    if (res?.error) {
      setError(res.error)
      return
    }
    setStatus(res)
  }

  async function onSelectTrace(name) {
    if (selectedName === name) {
      setSelectedName('')
      setDetail(null)
      setDetailError('')
      return
    }
    setSelectedName(name)
    setDetail(null)
    setDetailError('')
    setDetailLoading(true)
    const res = await fetchAdminTraceDetail(name)
    if (!mountedRef.current) return
    setDetailLoading(false)
    if (res?.error) {
      setDetailError(res.error)
      return
    }
    setDetail(res)
  }

  if (!status?.enabled) {
    return (
      <div data-testid="settings-admin-dev">
        <SettingsPageHeader title="Admin Dev">
          Local developer controls are disabled on this machine.
        </SettingsPageHeader>
      </div>
    )
  }

  return (
    <div data-testid="settings-admin-dev">
      <SettingsPageHeader title="Admin Dev">
        Machine-local developer settings, persisted outside your vault. Never shown to public users.
      </SettingsPageHeader>
      {error && <ErrorLine>{error}</ErrorLine>}
      <PathsSection status={status} />
      <FlagsSection flags={status.flags} busy={flagBusy} onToggle={onToggleFlag} />
      <TracesSection
        traces={traces}
        loading={loadingTraces}
        error={tracesError}
        selectedName={selectedName}
        detail={detail}
        detailLoading={detailLoading}
        detailError={detailError}
        onRefresh={loadTraces}
        onSelect={onSelectTrace}
      />
      <CommandsSection vaultRoot={status.vaultRoot} />
    </div>
  )
}
