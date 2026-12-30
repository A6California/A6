import { useEffect, useMemo, useState } from 'react'
import { SettingsShell } from '../components/settings/SettingsShell.jsx'
import { GeneralSettings } from './GeneralSettings.jsx'
import { EmSettings } from './EmSettings.jsx'
import { SkillsSettings } from './SkillsSettings.jsx'
import { ShortcutsSettings } from './ShortcutsSettings.jsx'
import { EditionsSettings } from './EditionsSettings.jsx'
import { CanvasSettings } from './CanvasSettings.jsx'
import { DictationSettings } from './DictationSettings.jsx'
import { ExperimentalSettings } from './ExperimentalSettings.jsx'
import { AdminDevSettings } from './AdminDevSettings.jsx'
import { isA6DesktopApp } from '../lib/desktop-shell.js'
import { fetchEmStatus } from '../services/museLocalClient.js'
import { fetchAdminDevStatus } from '../services/adminDev.js'

const PAGES = {
  general: GeneralSettings,
  canvas: CanvasSettings,
  em: EmSettings,
  skills: SkillsSettings,
  shortcuts: ShortcutsSettings,
  editions: EditionsSettings,
  dictation: DictationSettings,
  experimental: ExperimentalSettings,
  adminDev: AdminDevSettings,
}

/** Settings, inside the modal. `target` is a page id or a setting id from src/settings/registry.js. */
export function SettingsPage({ target }) {
  const [editionsEnabled, setEditionsEnabled] = useState(false)
  const [adminDevEnabled, setAdminDevEnabled] = useState(false)
  const [{ version, syncFolderWarning }, setHealth] = useState({})

  useEffect(() => {
    fetchEmStatus().then((status) => setEditionsEnabled(status?.editions === true)).catch(() => {})
  }, [])

  useEffect(() => {
    fetchAdminDevStatus().then((status) => setAdminDevEnabled(status?.enabled === true)).catch(() => {})
  }, [])

  useEffect(() => {
    fetch('/health')
      .then((res) => res.json())
      .then(({ version, syncFolderWarning }) => setHealth({ version, syncFolderWarning }))
      .catch(() => {})
  }, [])

  const desktopApp = isA6DesktopApp()
  const ctx = useMemo(() => ({
    desktopApp,
    syncFolderWarning,
    editionsEnabled,
    adminDevEnabled,
    onEditionsChange: setEditionsEnabled,
  }), [desktopApp, syncFolderWarning, editionsEnabled, adminDevEnabled])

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
