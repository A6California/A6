import { useCallback, useEffect, useRef, useState } from 'react'
import { SettingsPageHeader, SettingsRow, SettingsSection } from '../components/settings/SettingsRow.jsx'
import { ErrorLine, StatusLine, Switch } from '../components/settings/controls.jsx'
import { dictationApi, formatMegabytes } from '../dictation/api.js'

function describeModel(model) {
  if (!model) return ''
  if (model.state === 'ready') return `Downloaded · ${formatMegabytes(model.totalBytes)} in this Mac’s app data.`
  if (model.state === 'downloading') return `Downloading · ${formatMegabytes(model.receivedBytes)} of ${formatMegabytes(model.totalBytes)}`
  if (model.state === 'error') return model.error || 'The download stopped.'
  return `Not downloaded · ${formatMegabytes(model.totalBytes)} from ${model.source}, once.`
}

function clampProgressPct(model) {
  if (!model?.totalBytes || model.totalBytes <= 0) return 0
  const raw = ((model.receivedBytes || 0) / model.totalBytes) * 100
  if (!Number.isFinite(raw)) return 0
  return Math.max(0, Math.min(100, raw))
}

function DictationProgress({ model }) {
  const pct = clampProgressPct(model)
  return (
    <div className="settings-progress">
      <div className="settings-progress__track" role="progressbar" aria-label="Speech model download"
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(pct)}>
        <div className="settings-progress__fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

function DictationModelAction({ model, enabled, busy, onAction }) {
  if (model?.state === 'ready') {
    return (
      <button className="settings-btn" type="button" disabled={busy} data-testid="dictation-remove"
        onClick={() => onAction(dictationApi.removeModel)}>
        Remove
      </button>
    )
  }
  if (model?.state === 'downloading') {
    return (
      <button className="settings-btn" type="button" disabled={busy} data-testid="dictation-cancel"
        onClick={() => onAction(dictationApi.cancelDownload)}>
        Cancel
      </button>
    )
  }
  if (model?.state === 'missing' || model?.state === 'error') {
    return (
      <button className="settings-btn settings-btn--primary" type="button" disabled={busy || !enabled}
        data-testid="dictation-download" onClick={() => onAction(dictationApi.download)}>
        Download {formatMegabytes(model.totalBytes)}
      </button>
    )
  }
  return null
}

/** Settings → Dictation: the on-device speech model, cleanup, and the shortcut. Mac app only. */
export function DictationSettings() {
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ticketRef = useRef(0)

  const refresh = useCallback(async ({ clearError = true } = {}) => {
    const ticket = ++ticketRef.current
    try {
      const next = await dictationApi.status()
      if (ticket !== ticketRef.current) return
      setStatus(next)
      if (clearError) setError('')
    } catch (err) {
      if (ticket !== ticketRef.current) return
      setError(err.message)
    }
  }, [])

  useEffect(() => { refresh() }, [refresh])

  const downloading = status?.model?.state === 'downloading'
  useEffect(() => {
    if (!downloading || busy) return undefined
    const timer = setInterval(() => refresh(), 500)
    return () => clearInterval(timer)
  }, [downloading, busy, refresh])

  async function act(fn) {
    const ticket = ++ticketRef.current
    setBusy(true)
    setError('')
    let failed = false
    try {
      const next = await fn()
      if (ticket !== ticketRef.current) return
      if (next?.model) setStatus((current) => ({ ...current, ...next }))
    } catch (err) {
      failed = true
      if (ticket === ticketRef.current) setError(err.message)
    } finally {
      setBusy(false)
      if (ticket === ticketRef.current) refresh({ clearError: !failed })
    }
  }

  const model = status?.model
  return (
    <div data-testid="settings-dictation">
      <SettingsPageHeader title="Dictation">
        Speak into a note. Speech becomes text on this Mac, in English.
      </SettingsPageHeader>
      {status && !status.enabled && <StatusLine tone="warn">Dictation is turned off for this A6 (A6_DICTATION=0).</StatusLine>}
      {status && (
        <>
          <SettingsSection title="Speech model">
            <SettingsRow
              id="dictation.model"
              description={<span role="status" data-testid="dictation-model-status">{describeModel(model)}</span>}
              below={downloading && <DictationProgress model={model} />}
            >
              <DictationModelAction model={model} enabled={status.enabled} busy={busy} onAction={act} />
            </SettingsRow>
          </SettingsSection>
          <SettingsSection title="Cleanup">
            <SettingsRow
              id="dictation.cleanup"
              description="With a model key, Em shapes spoken thoughts into clear sentences and paragraphs, fixing grammar and removing fillers and repeats. Keeps your meaning, details, hedges and tone. Without a key, simple rules tidy fillers and punctuation on this Mac. After each dictation, Show original brings back exactly what you said."
            >
              <Switch
                label="Tidy what I say"
                checked={status.settings?.cleanup !== false}
                disabled={busy}
                testId="dictation-cleanup"
                onChange={(next) => act(() => dictationApi.saveSettings({ cleanup: next }))}
              />
            </SettingsRow>
          </SettingsSection>
          <SettingsSection title="Shortcut">
            <SettingsRow id="dictation.shortcut" />
          </SettingsSection>
        </>
      )}
      <ErrorLine testId="dictation-error">{error}</ErrorLine>
    </div>
  )
}
