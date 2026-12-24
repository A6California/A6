import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchEmStatus, saveEmKeys } from '../services/museLocalClient.js'
import { announceEmSettingsChanged } from '../components/EmConnect.jsx'
import { formatSettingsError } from './settingsKeys.js'
import { SettingsNote, SettingsPageHeader, SettingsRow, SettingsSection } from '../components/settings/SettingsRow.jsx'
import { ErrorLine, Switch } from '../components/settings/controls.jsx'

function BetaFeaturesSection({ status, busy, toggle }) {
  const needsKeyNote = status?.voiceMode === true && !status?.hasOpenAi
  return (
    <SettingsSection title="Beta features">
      <SettingsRow id="experimental.dreaming">
        <Switch label="Background dreaming" checked={status?.dreaming === true} disabled={busy || !status} testId="experimental-dreaming" onChange={(dreaming) => toggle({ dreaming })} />
      </SettingsRow>
      <SettingsRow id="experimental.editions">
        <Switch label="Editions" checked={status?.editions === true} disabled={busy || !status} testId="experimental-editions" onChange={(editions) => toggle({ editions })} />
      </SettingsRow>
      <SettingsRow id="experimental.capturePages">
        <Switch label="Capture pages" checked={status?.capturePages === true} disabled={busy || !status} testId="experimental-capture-pages" onChange={(capturePages) => toggle({ capturePages })} />
      </SettingsRow>
      <SettingsRow
        id="experimental.voiceMode"
        below={needsKeyNote && <SettingsNote>Add an OpenAI API key in Settings → Em before starting a live call.</SettingsNote>}
      >
        <Switch label="Voice mode" checked={status?.voiceMode === true} disabled={busy || !status} testId="experimental-voice-mode" onChange={(voiceMode) => toggle({ voiceMode })} />
      </SettingsRow>
    </SettingsSection>
  )
}

/** Settings → Beta features: off-by-default toggles stored in OS app-data. */
export function ExperimentalSettings({ ctx }) {
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [error, setError] = useState('')
  const mountedRef = useRef(true)
  const onEditionsChange = ctx?.onEditionsChange

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const load = useCallback(async () => {
    setRetrying(true)
    try {
      const next = await fetchEmStatus()
      if (!mountedRef.current) return
      if (next?.error) {
        setError(formatSettingsError(next.error))
        return
      }
      setStatus(next)
      setError('')
      onEditionsChange?.(next?.editions === true)
    } catch (failure) {
      if (!mountedRef.current) return
      setError(formatSettingsError(failure?.message || failure))
    } finally {
      if (mountedRef.current) setRetrying(false)
    }
  }, [onEditionsChange])

  useEffect(() => { load() }, [load])

  async function toggle(patch) {
    setBusy(true)
    setError('')
    try {
      const next = await saveEmKeys(patch)
      if (!mountedRef.current) return
      if (next?.error) {
        setError(formatSettingsError(next.error))
        return
      }
      setStatus(next)
      onEditionsChange?.(next?.editions === true)
      announceEmSettingsChanged()
    } catch (failure) {
      if (!mountedRef.current) return
      setError(formatSettingsError(failure?.message || failure))
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  return (
    <div data-testid="settings-experimental">
      <SettingsPageHeader title="Beta features">
        Features still in beta that stay off until you turn them on. Kept on this Mac, never in your vault.
      </SettingsPageHeader>
      {error && (
        <div className="settings-row__main" style={{ marginTop: 'var(--space-4)' }}>
          <ErrorLine testId="settings-experimental-error">{error}</ErrorLine>
          {!status && (
            <button
              type="button"
              className="settings-btn"
              data-testid="settings-experimental-retry"
              disabled={retrying}
              onClick={load}
            >
              {retrying ? 'Retrying…' : 'Retry'}
            </button>
          )}
        </div>
      )}
      <BetaFeaturesSection status={status} busy={busy} toggle={toggle} />
      <SettingsNote>Changes save as you make them.</SettingsNote>
    </div>
  )
}
