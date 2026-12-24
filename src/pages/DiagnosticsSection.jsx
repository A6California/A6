import { useCallback, useEffect, useState } from 'react'
import { ThumbsDown, ThumbsUp } from 'lucide-react'
import { describeDiagnosticsRun } from './diagnosticsText.js'
import { SettingsPageHeader, SettingsRow, SettingsSection } from '../components/settings/SettingsRow.jsx'
import { Disclosure, ErrorLine, Switch } from '../components/settings/controls.jsx'
import { fetchEmStatus, saveEmKeys } from '../services/museLocalClient.js'

function ThumbUpGlyph() {
  return (
    <>
      <ThumbsUp size={13} strokeWidth={1.7} className="settings-inline-icon" aria-hidden="true" />
      <span className="settings-sr-only">👍</span>
    </>
  )
}

function ThumbDownGlyph() {
  return (
    <>
      <ThumbsDown size={13} strokeWidth={1.7} className="settings-inline-icon" aria-hidden="true" />
      <span className="settings-sr-only">👎</span>
    </>
  )
}

async function diagnosticsApi(path, body) {
  const res = await fetch(`/api/diagnostics/${path}`, body === undefined
    ? undefined
    : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
  return data
}

/** How the last full turn went, in words. */
function describeLastTrace(last) {
  if (!last) return 'No turn sent yet.'
  if (last.sent) return `Last turn sent, ${last.steps} steps.`
  return `Last turn not sent: ${last.reason}.`
}

/**
 * Settings → Privacy and Feedback → Feedback & trace sharing: one switch to take part.
 * While on, every Em turn is sent in full to A6 so the team can diagnose issues.
 */
function BetaTesterUnavailable({ error, busy, onRetry }) {
  return (
    <SettingsSection title="Feedback & trace sharing">
      <SettingsRow
        id="privacy.betaTester"
        description="Could not load feedback & trace sharing settings."
        below={<ErrorLine testId="beta-tester-error">{error}</ErrorLine>}
      >
        <button
          className="settings-btn"
          type="button"
          disabled={busy}
          onClick={onRetry}
          data-testid="beta-tester-retry"
        >
          {busy ? 'Retrying…' : 'Retry'}
        </button>
      </SettingsRow>
    </SettingsSection>
  )
}

function BetaTesterDetails({ on, lastTrace, connected, error }) {
  return (
    <>
      <Disclosure
        testId="beta-tester-what"
        items={[
          {
            title: 'Sent',
            body: <>What you typed, the board Em saw, each step, and Em’s reply. A <ThumbDownGlyph /> also goes to the A6 team as a bug report when this Mac is connected: your note and the turn’s details (profile, model, tools, outcome), never Em’s reply.</>,
          },
          { title: 'Never sent', body: 'Pictures, your saved keys, other boards, or turns from before you turned this on.' },
        ]}
      />
      {on && <p className="settings-note" data-testid="beta-tester-last" role="status">{describeLastTrace(lastTrace)}</p>}
      {on && connected === false && (
        <p className="settings-note" data-testid="beta-tester-connect">
          This Mac is not connected, so a <ThumbDownGlyph /> waits here. Connect in Settings → Backup and A6 sends it.
        </p>
      )}
      {error && <ErrorLine testId="beta-tester-error">{error}</ErrorLine>}
    </>
  )
}

function BetaTesterSection() {
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // A 👎 reaches the A6 team only once this Mac is connected (Settings → Backup).
  const [connected, setConnected] = useState(null)

  const loadStatus = useCallback(async () => {
    setBusy(true)
    try {
      const res = await fetchEmStatus()
      if (!res || res.error) {
        setError(res?.error || 'Could not load feedback & trace sharing status.')
        return
      }
      setStatus(res)
      setError('')
    } catch (err) {
      setError(err?.message || 'Could not load feedback & trace sharing status.')
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => { loadStatus() }, [loadStatus])
  useEffect(() => {
    fetch('/api/cloud/status')
      .then((res) => {
        if (!res.ok) throw new Error('status failed')
        return res.json()
      })
      .then((s) => setConnected(Boolean(s?.connected)))
      .catch(() => setConnected(null))
  }, [])

  const save = async (patch) => {
    setBusy(true)
    setError('')
    try {
      const res = await saveEmKeys(patch)
      if (!res || res.error) {
        setError(res?.error || 'Could not save feedback & trace sharing setting.')
        return
      }
      setStatus(res)
    } catch (err) {
      setError(err?.message || 'Could not save feedback & trace sharing setting.')
    } finally {
      setBusy(false)
    }
  }

  if (!status) {
    return error ? <BetaTesterUnavailable error={error} busy={busy} onRetry={loadStatus} /> : null
  }
  const on = status.betaTester === true
  return (
    <SettingsSection title="Feedback & trace sharing">
      <SettingsRow
        id="privacy.betaTester"
        description={<>Sends each Em turn in full to A6, and each <ThumbDownGlyph /> as a bug report, so the team can see exactly what happened and fix it. The last 200 turns are also kept on this Mac.</>}
        below={<BetaTesterDetails on={on} lastTrace={status.lastTrace} connected={connected} error={error} />}
      >
        <Switch
          label="Share full Em turns"
          checked={on}
          disabled={busy}
          testId="beta-tester-enabled"
          onChange={(betaTester) => save({ betaTester })}
        />
      </SettingsRow>
    </SettingsSection>
  )
}

function DiagnosticsOfflineSection({ error, retrying, onRetry }) {
  return (
    <SettingsSection title="Help improve A6">
      <SettingsRow
        id="privacy.diagnostics"
        description="Could not load diagnostics status. Try again in a moment."
        testId="diagnostics-offline"
        below={<ErrorLine testId="diagnostics-load-error">{error || 'The local runtime did not answer.'}</ErrorLine>}
      >
        <button
          className="settings-btn"
          type="button"
          onClick={onRetry}
          disabled={retrying}
          data-testid="diagnostics-retry"
        >
          {retrying ? 'Retrying…' : 'Retry'}
        </button>
      </SettingsRow>
    </SettingsSection>
  )
}

function DiagnosticsSendNowRow({ status, host, pending, sending, onSendNow }) {
  return (
    <SettingsRow
      id="privacy.sendNow"
      description={(
        <>
          <span data-testid="diagnostics-last-run" role="status">{describeDiagnosticsRun(status.lastRun)}</span>
          {` Only what happens after you turn this on is sent, about every 15 minutes while A6 is open, to ${host}.`}
        </>
      )}
    >
      <button
        className="settings-btn"
        type="button"
        onClick={onSendNow}
        disabled={pending}
        data-testid="diagnostics-send-now"
      >
        {sending ? 'Sending…' : 'Send now'}
      </button>
    </SettingsRow>
  )
}

/** Settings → Privacy and Feedback: opt in to sending diagnostics and feedback to A6. Off by default. */
export function DiagnosticsSection() {
  const [status, setStatus] = useState(null)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [sending, setSending] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')

  const refresh = useCallback(async () => {
    setRetrying(true)
    try {
      const next = await diagnosticsApi('status')
      setStatus(next)
      setLoadError('')
    } catch (err) {
      setLoadError(err?.message || 'Could not load diagnostics status.')
    } finally {
      setLoaded(true)
      setRetrying(false)
    }
  }, [])

  useEffect(() => { refresh() }, [refresh])

  async function runAction(setPending, fn) {
    setPending(true)
    setError('')
    try {
      await fn()
    } catch (err) {
      setError(err.message)
    } finally {
      setPending(false)
      refresh()
    }
  }

  const pending = saving || sending
  const enabled = Boolean(status?.enabled)
  const host = status?.origin ? status.origin.replace(/^https?:\/\//, '') : 'A6'

  return (
    <div data-testid="settings-diagnostics">
      <SettingsPageHeader title="Privacy and Feedback">
        What leaves this Mac. Everything here is off until you turn it on.
      </SettingsPageHeader>
      {!status && loaded && (
        <DiagnosticsOfflineSection error={loadError} retrying={retrying} onRetry={refresh} />
      )}
      {status && (
        <SettingsSection title="Help improve A6">
          <SettingsRow
            id="privacy.diagnostics"
            description={<>Sends timings, errors and your <ThumbUpGlyph /> / <ThumbDownGlyph /> so the team can fix what breaks and make Em better.</>}
            below={(
              <Disclosure
                testId="diagnostics-what"
                items={[
                  {
                    title: 'Sent',
                    body: <>How long Em took, which tools ran, counts, error reports with the code location and the steps just before, your <ThumbUpGlyph /> / <ThumbDownGlyph /> and any note, the A6 version and your OS.</>,
                  },
                  { title: 'Never sent', body: 'Your boards, chat text, Em’s replies, file names or paths, or your keys.' },
                ]}
              />
            )}
          >
            <Switch
              label="Share diagnostics and feedback with A6"
              checked={enabled}
              disabled={pending}
              testId="diagnostics-enabled"
              onChange={(next) => runAction(setSaving, () => diagnosticsApi('settings', { enabled: next }))}
            />
          </SettingsRow>
          {enabled && (
            <DiagnosticsSendNowRow
              status={status}
              host={host}
              pending={pending}
              sending={sending}
              onSendNow={() => runAction(setSending, () => diagnosticsApi('send-now', {}))}
            />
          )}
          {loadError && (
            <SettingsRow description={<ErrorLine testId="diagnostics-load-error">{loadError}</ErrorLine>}>
              <button
                className="settings-btn"
                type="button"
                onClick={refresh}
                disabled={retrying}
                data-testid="diagnostics-retry"
              >
                {retrying ? 'Retrying…' : 'Retry'}
              </button>
            </SettingsRow>
          )}
        </SettingsSection>
      )}
      <BetaTesterSection />
      <ErrorLine>{error}</ErrorLine>
    </div>
  )
}
