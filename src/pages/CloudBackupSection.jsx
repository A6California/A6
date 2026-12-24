import { useCallback, useEffect, useState } from 'react'
import { describeLastRun, describeProgress, progressFraction } from './cloudBackupText.js'
import { SettingsNote, SettingsPageHeader, SettingsRow, SettingsSection } from '../components/settings/SettingsRow.jsx'
import { ErrorLine, StatusLine, Switch } from '../components/settings/controls.jsx'

async function cloudApi(path, body) {
  const res = await fetch(`/api/cloud/${path}`, body === undefined
    ? undefined
    : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
  return data
}

function sinceLabel(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `Since ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}. `
}

/** Bug reports and 👎 saved here until this Mac connects (src/sync/bug-reports.js). */
export function waitingReportsText(count) {
  const what = count === 1 ? '1 report for the A6 team is' : `${count} reports for the A6 team are`
  return `${what} waiting on this Mac. Connect and A6 sends ${count === 1 ? 'it' : 'them'}.`
}

/** The note under Connect, or nothing when no report is waiting. */
function waitingReportsNote(count) {
  if (!(count > 0)) return null
  return <p className="settings-note" data-testid="cloud-waiting-reports" role="status">{waitingReportsText(count)}</p>
}

function CloudOfflineRow({ error, busy, onRetry }) {
  return (
    <SettingsRow
      id="backup.connection"
      description="The local runtime did not answer. Try again in a moment."
      below={error && <ErrorLine testId="cloud-status-error">{error}</ErrorLine>}
    >
      <button className="settings-btn" type="button" onClick={onRetry} disabled={busy} data-testid="cloud-retry">
        Retry
      </button>
    </SettingsRow>
  )
}

function CloudPollErrorRow({ error, busy, onRetry }) {
  return (
    <SettingsRow description={<ErrorLine testId="cloud-status-error">{error}</ErrorLine>}>
      <button className="settings-btn" type="button" onClick={onRetry} disabled={busy} data-testid="cloud-retry">
        Retry
      </button>
    </SettingsRow>
  )
}

function CloudDisconnectedRow({ waiting, busy, waitingReports, onConnect }) {
  return (
    <SettingsRow
      id="backup.connection"
      label="Connect to A6 Beta"
      description={waiting ? 'Finish signing in in your browser, then come back.' : 'Sign in to A6 Beta once, then click Allow.'}
      below={waitingReportsNote(waitingReports)}
    >
      <button className="settings-btn settings-btn--primary" type="button" onClick={onConnect} disabled={busy} data-testid="cloud-connect">
        Connect to A6 Beta
      </button>
    </SettingsRow>
  )
}

function CloudConnectedRows({ status, host, busy, running, finishing, onDisconnect, onToggleNightly, onBackUpNow }) {
  return (
    <>
      <SettingsRow id="backup.connection" label="Connected to A6 Beta" description={`${sinceLabel(status.connectedAt)}${host}`}>
        <button className="settings-btn" type="button" onClick={onDisconnect} disabled={busy || running} data-testid="cloud-disconnect">
          Disconnect
        </button>
      </SettingsRow>
      <SettingsRow id="backup.nightly">
        <Switch
          label="Back up every night"
          checked={Boolean(status.nightly)}
          disabled={busy}
          testId="cloud-nightly"
          onChange={onToggleNightly}
        />
      </SettingsRow>
      <SettingsRow
        id="backup.now"
        description={running ? undefined : <span data-testid="cloud-last-run" role="status">{describeLastRun(status.lastRun)}</span>}
        below={running && (
          <div className="settings-progress" data-testid="cloud-progress">
            <StatusLine>{finishing ? 'Finishing…' : describeProgress(status.progress)}</StatusLine>
            <div
              className="settings-progress__track"
              role="progressbar"
              aria-label="Backup progress"
              aria-valuemin={0}
              aria-valuemax={status.progress?.total || 0}
              aria-valuenow={status.progress?.done || 0}
            >
              <div className="settings-progress__fill" style={{ width: `${(finishing ? 1 : progressFraction(status.progress)) * 100}%` }} />
            </div>
          </div>
        )}
      >
        <button className="settings-btn settings-btn--primary" type="button" onClick={onBackUpNow} disabled={busy || running} data-testid="cloud-sync-now">
          {running ? 'Backing up…' : 'Back up now'}
        </button>
      </SettingsRow>
    </>
  )
}

/** Settings → Backup: connect once, then a nightly one-way copy to A6 Beta. */
export function CloudBackupSection() {
  const [status, setStatus] = useState(null)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pollError, setPollError] = useState('')
  const [waiting, setWaiting] = useState(false)
  const [starting, setStarting] = useState(false)
  const [sawRun, setSawRun] = useState(false)

  const refresh = useCallback(async () => {
    try {
      setStatus(await cloudApi('status'))
      setPollError('')
    } catch (err) {
      setPollError(err?.message || 'The local runtime did not answer.')
    } finally {
      setLoaded(true)
    }
  }, [])

  useEffect(() => { refresh() }, [refresh])

  // While the browser sign-in is open, check back until it lands.
  useEffect(() => {
    if (!waiting || status?.connected) return undefined
    const timer = setInterval(refresh, 2000)
    return () => clearInterval(timer)
  }, [waiting, status?.connected, refresh])

  // While a backup runs, poll often so the bar moves with each board.
  const running = Boolean(status?.running || starting)
  // The run ended but "Back up now" has not answered yet: hold the bar full.
  const finishing = Boolean(starting && sawRun && !status?.running)
  useEffect(() => {
    if (status?.running) setSawRun(true)
  }, [status?.running])
  useEffect(() => {
    if (!running) return undefined
    const timer = setInterval(refresh, 600)
    return () => clearInterval(timer)
  }, [running, refresh])

  async function act(fn) {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
      refresh()
    }
  }

  // "Back up now" answers when the whole run ends; show progress meanwhile.
  const backUpNow = () => {
    setSawRun(false)
    setStarting(true)
    act(() => cloudApi('sync-now', {})).finally(() => setStarting(false))
  }

  const connect = () => act(async () => {
    const { authorizeUrl } = await cloudApi('connect', {})
    window.open(authorizeUrl, '_blank', 'noopener')
    setWaiting(true)
  })

  const connected = Boolean(status?.connected)
  const host = status?.origin ? status.origin.replace(/^https?:\/\//, '') : 'A6 Beta'

  return (
    <div data-testid="settings-cloud">
      <SettingsPageHeader title="Backup">
        A one-way copy of your boards in A6 Beta. Your vault folder stays the original.
      </SettingsPageHeader>
      <SettingsSection title="A6 Beta">
        {loaded && !status && (
          <CloudOfflineRow error={pollError} busy={busy} onRetry={refresh} />
        )}
        {status && !connected && (
          <CloudDisconnectedRow
            waiting={waiting}
            busy={busy}
            waitingReports={status.waitingReports}
            onConnect={connect}
          />
        )}
        {connected && (
          <CloudConnectedRows
            status={status}
            host={host}
            busy={busy}
            running={running}
            finishing={finishing}
            onDisconnect={() => act(() => cloudApi('disconnect', {}))}
            onToggleNightly={(nightly) => act(() => cloudApi('settings', { nightly }))}
            onBackUpNow={backUpNow}
          />
        )}
        {status && pollError && (
          <CloudPollErrorRow error={pollError} busy={busy} onRetry={refresh} />
        )}
      </SettingsSection>
      <ErrorLine>{error}</ErrorLine>
      <SettingsNote>
        Nothing in Beta is deleted. If you changed a board in Beta, it keeps that version, and this Mac’s copy goes beside it as “(from Mac)”.
      </SettingsNote>
    </div>
  )
}
