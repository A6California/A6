import { useContext, useEffect, useRef } from 'react'
import { modifierLabel, shortcutGroups } from '../canvas-engine/shortcuts.js'
import { useShell } from '../components/ShellContext.js'
import { SettingsPageHeader, SettingsRow, SettingsSection, SettingsTargetContext } from '../components/settings/SettingsRow.jsx'
import { Switch } from '../components/settings/controls.jsx'

const GROUP_SETTING_IDS = Object.freeze({
  App: 'shortcuts.app',
  Tools: 'shortcuts.tools',
  View: 'shortcuts.view',
})

function ShortcutGroupSection({ group, settingId }) {
  const target = useContext(SettingsTargetContext)
  const ref = useRef(null)
  const targeted = Boolean(settingId) && target?.id === settingId

  useEffect(() => {
    if (!targeted || !ref.current) return undefined
    const section = ref.current
    const frame = requestAnimationFrame(() => {
      section.scrollIntoView({ block: 'center' })
      section.classList.add('settings-section--flash')
    })
    const timer = setTimeout(() => section.classList.remove('settings-section--flash'), 1600)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  }, [targeted, target])

  const slug = group.title.toLowerCase().replace(/\s+/g, '-')
  return (
    <section ref={ref} className="settings-section" data-setting-id={settingId} data-testid={`settings-shortcuts-${slug}`}>
      <h3 className="settings-section__title">{group.title}</h3>
      <div className="settings-section__rows">
        <dl className="settings-shortcuts__list">
          {group.rows.map((row) => (
            <div key={`${row.keys}-${row.label}`} className="settings-shortcuts__row">
              <dt className="settings-shortcuts__label">{row.label}</dt>
              <dd className="settings-shortcuts__keys"><kbd className="settings-kbd">{row.keys}</kbd></dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  )
}

/** Settings → Shortcuts: Quiet mode toggle and the full keyboard shortcut list. */
export function ShortcutsSettings() {
  const shell = useShell()
  const quietMode = Boolean(shell?.quietMode)
  const canToggleQuiet = Boolean(shell?.toggleQuietMode)
  const mod = modifierLabel()
  const groups = shortcutGroups(mod)

  return (
    <div data-testid="settings-shortcuts">
      <SettingsPageHeader title="Shortcuts">
        <p>Keyboard shortcuts across A6. Press <kbd className="settings-kbd">?</kbd> on any board for the quick list.</p>
      </SettingsPageHeader>
      <SettingsSection title="Focus" testId="settings-shortcuts-focus">
        <SettingsRow id="shortcuts.quietMode">
          <kbd className="settings-kbd">{`${mod}\\`}</kbd>
          <Switch
            label="Quiet mode"
            checked={quietMode}
            disabled={!canToggleQuiet}
            testId="shortcuts-quiet-mode"
            onChange={() => shell?.toggleQuietMode?.()}
          />
        </SettingsRow>
      </SettingsSection>
      {groups.map((group) => (
        <ShortcutGroupSection key={group.title} group={group} settingId={GROUP_SETTING_IDS[group.title]} />
      ))}
    </div>
  )
}
