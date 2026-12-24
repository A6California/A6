import { useEffect, useMemo, useState } from 'react'
import { SettingsShell } from '../components/settings/SettingsShell.jsx'
import { GeneralSettings } from './GeneralSettings.jsx'
import { EmSettings } from './EmSettings.jsx'
import { SkillsSettings } from './SkillsSettings.jsx'
import { EditionsSettings } from './EditionsSettings.jsx'
import { CanvasSettings } from './CanvasSettings.jsx'
import { DictationSettings } from './DictationSettings.jsx'
import { ExperimentalSettings } from './ExperimentalSettings.jsx'
import { isA6DesktopApp } from '../lib/desktop-shell.js'
import { fetchEmStatus } from '../services/museLocalClient.js'

const PAGES = {
  general: GeneralSettings,
  canvas: CanvasSettings,
  em: EmSettings,
  skills: SkillsSettings,
  editions: EditionsSettings,
  dictation: DictationSettings,
  experimental: ExperimentalSettings,
}

/** Settings, inside the modal. `target` is a page id or a setting id from src/settings/registry.js. */
export function SettingsPage({ target }) {
  const [editionsEnabled, setEditionsEnabled] = useState(false)
  const [version, setVersion] = useState('')

  useEffect(() => {
    fetchEmStatus().then((status) => setEditionsEnabled(status?.editions === true)).catch(() => {})
  }, [])

  useEffect(() => {
    fetch('/health').then((res) => res.json()).then((health) => setVersion(health.version || '')).catch(() => {})
  }, [])

  const desktopApp = isA6DesktopApp()
  const ctx = useMemo(() => ({
    desktopApp,
    editionsEnabled,
    onEditionsChange: setEditionsEnabled,
  }), [desktopApp, editionsEnabled])

  const where = desktopApp ? 'Mac app' : 'Browser'
  return (
    <SettingsShell
      pages={PAGES}
      ctx={ctx}
      target={target}
      footer={<span data-testid="settings-version">{version ? `A6 ${version} · ${where}` : where}</span>}
    />
  )
}
