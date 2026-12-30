import { useCallback, useEffect, useState } from 'react'
import { SettingsPageHeader, SettingsRow, SettingsSection } from '../components/settings/SettingsRow.jsx'
import { ErrorLine, TextField } from '../components/settings/controls.jsx'
import { useShell } from '../components/ShellContext.js'

async function fetchProfile() {
  const res = await fetch('/api/profile')
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `Could not load profile (${res.status})`)
  return data
}

async function saveProfile(body) {
  const res = await fetch('/api/profile', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `Save failed (${res.status})`)
  window.dispatchEvent(new CustomEvent('a6:profile-changed'))
  return data
}

function initials(name) {
  const letters = String(name || '').trim().split(/\s+/).map((part) => part[0]).join('').slice(0, 2)
  return letters.toUpperCase() || 'You'
}

/** Settings → General: your name and face, stored in this vault. */
export function GeneralSettings({ ctx }) {
  const shell = useShell()
  const [name, setName] = useState('')
  const [avatarUrl, setAvatarUrl] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    fetchProfile()
      .then((data) => {
        if (!active) return
        setName(data.customName ? data.name : '')
        setAvatarUrl(data.avatarUrl || null)
      })
      .catch((err) => {
        if (active) setError(err?.message || 'Could not load profile.')
      })
    return () => { active = false }
  }, [])

  const save = useCallback(async (patch) => {
    setError('')
    try {
      const next = await saveProfile(patch)
      if (patch.avatarDataUrl !== undefined || patch.clearAvatar) setAvatarUrl(next.avatarUrl || null)
      if (patch.name !== undefined) setName(patch.name)
      return true
    } catch (err) {
      setError(err.message)
      return false
    }
  }, [])

  const handlePhotoChange = (event) => {
    const file = event.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => save({ avatarDataUrl: String(reader.result || '') })
    reader.onerror = () => setError('Could not read the selected image file.')
    reader.readAsDataURL(file)
    event.target.value = ''
  }

  return (
    <>
      <SettingsPageHeader title="General">
        How you appear on your boards and to Em. Stored in this vault.
      </SettingsPageHeader>
      {ctx?.syncFolderWarning && (
        <SettingsSection testId="settings-sync-warning">
          <SettingsRow label="Cloud sync" description={ctx.syncFolderWarning} />
        </SettingsSection>
      )}
      <SettingsSection title="You" testId="settings-you">
        <SettingsRow id="general.photo">
          {avatarUrl
            ? <img src={avatarUrl} alt="" className="settings-avatar" data-testid="settings-avatar-preview" />
            : <span className="settings-avatar" aria-hidden>{initials(name)}</span>}
          <label className="settings-btn settings-file">
            Choose photo
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              data-testid="settings-avatar-input"
              onChange={handlePhotoChange}
            />
          </label>
        </SettingsRow>
        <SettingsRow id="general.name" below={error && <ErrorLine testId="settings-profile-error">{error}</ErrorLine>}>
          <TextField
            label="Name"
            value={name}
            placeholder="Your name"
            testId="settings-display-name"
            onSave={(next) => save({ name: next })}
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title="About A6" testId="settings-about">
        <SettingsRow id="general.nuxTour">
          <button
            type="button"
            className="settings-btn"
            data-testid="settings-start-nux-tour"
            onClick={() => shell?.startNuxTour?.(0)}
          >
            Start tour
          </button>
        </SettingsRow>
        <SettingsRow id="general.welcomeCard">
          <button
            type="button"
            className="settings-btn"
            data-testid="settings-show-welcome"
            onClick={() => shell?.openWelcomeCard?.('welcome')}
          >
            Show welcome
          </button>
        </SettingsRow>
        <SettingsRow id="general.whatsNew">
          <button
            type="button"
            className="settings-btn"
            data-testid="settings-show-whats-new"
            onClick={() => shell?.openWelcomeCard?.('update')}
          >
            View highlights
          </button>
        </SettingsRow>
      </SettingsSection>
    </>
  )
}
