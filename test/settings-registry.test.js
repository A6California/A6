import { describe, expect, it } from 'vitest'
import {
  SETTINGS,
  SETTINGS_PAGES,
  resolveSettingsTarget,
  searchSettings,
  visiblePages,
} from '../src/settings/registry.js'

const pageIds = (pages) => pages.map((page) => page.id)

describe('settings registry', () => {
  it('gives every page and setting a unique id, and every setting a real page', () => {
    const ids = [...SETTINGS_PAGES.map((p) => p.id), ...SETTINGS.map((s) => s.id)]
    expect(new Set(ids).size).toBe(ids.length)
    for (const setting of SETTINGS) {
      expect(SETTINGS_PAGES.some((page) => page.id === setting.page), setting.id).toBe(true)
      expect(setting.id.startsWith(`${setting.page}.`), setting.id).toBe(true)
      expect(setting.label, setting.id).toBeTruthy()
    }
  })

  it('shows desktop-only and Editions pages only when enabled and has no Builds, Backup, or Privacy pages', () => {
    expect(pageIds(visiblePages({}))).toEqual(['general', 'canvas', 'em', 'skills', 'shortcuts', 'experimental'])
    expect(pageIds(visiblePages({ desktopApp: true }))).toEqual(['general', 'canvas', 'em', 'skills', 'shortcuts', 'dictation', 'experimental'])
    expect(pageIds(visiblePages({ editionsEnabled: true }))).toEqual(['general', 'canvas', 'em', 'skills', 'shortcuts', 'editions', 'experimental'])
    expect(pageIds(visiblePages({ desktopApp: true, editionsEnabled: true }))).toEqual(['general', 'canvas', 'em', 'skills', 'shortcuts', 'editions', 'dictation', 'experimental'])
    expect(pageIds(SETTINGS_PAGES)).not.toContain('builds')
    expect(pageIds(SETTINGS_PAGES)).not.toContain('backup')
    expect(pageIds(SETTINGS_PAGES)).not.toContain('privacy')
  })

  it('finds settings by label, keyword and page name', () => {
    expect(searchSettings('key').map((r) => r.id)).toContain('em.openrouterKey')
    expect(searchSettings('model').map((r) => r.id)).toEqual(expect.arrayContaining(['em.conversationModel', 'em.visionModel']))
    expect(searchSettings('ollama').map((r) => r.id)).toEqual(['em.baseUrl'])
    expect(searchSettings('telemetry')).toEqual([])
    expect(searchSettings('privacy feedback')).toEqual([])
    expect(searchSettings('backup')).toEqual([])
    expect(searchSettings('  ')).toEqual([])
    expect(searchSettings('zzzz')).toEqual([])
  })

  it('keeps Dictation to the Mac app, where the mic works', () => {
    expect(searchSettings('microphone').map((r) => r.id)).toEqual([])
    expect(searchSettings('microphone', { desktopApp: true }).map((r) => r.id)).toContain('dictation.model')
    expect(searchSettings('filler', { desktopApp: true }).map((r) => r.id)).toEqual(['dictation.cleanup'])
    expect(resolveSettingsTarget('dictation.cleanup')).toEqual({ page: null, setting: null })
    expect(resolveSettingsTarget('dictation.cleanup', { desktopApp: true })).toEqual({ page: 'dictation', setting: 'dictation.cleanup' })
  })

  it('ranks a label that starts with the query first', () => {
    expect(searchSettings('name')[0].id).toBe('general.name')
  })

  it('has no admin or Builds settings in search', () => {
    for (const query of ['admin', 'builds', 'github']) {
      expect(searchSettings(query).map((r) => r.page)).not.toContain('builds')
      expect(searchSettings(query, { desktopApp: true }).map((r) => r.page)).not.toContain('builds')
      expect(searchSettings(query, { desktopApp: true }).map((r) => r.id)).not.toContain('builds.githubKey')
    }
  })

  it('resolves deep links to a page and an optional setting', () => {
    expect(resolveSettingsTarget('em')).toEqual({ page: 'em', setting: null })
    expect(resolveSettingsTarget('em.openrouterKey')).toEqual({ page: 'em', setting: 'em.openrouterKey' })
    expect(resolveSettingsTarget('experimental')).toEqual({ page: 'experimental', setting: null })
    expect(resolveSettingsTarget('beta')).toEqual({ page: 'experimental', setting: null })
    expect(resolveSettingsTarget('experimental.capturePages')).toEqual({ page: 'experimental', setting: 'experimental.capturePages' })
    expect(resolveSettingsTarget('experimental.voiceMode')).toEqual({ page: 'experimental', setting: 'experimental.voiceMode' })
    expect(resolveSettingsTarget('em.voiceSummary')).toEqual({ page: 'em', setting: 'em.voiceSummary' })
    expect(resolveSettingsTarget('editions')).toEqual({ page: null, setting: null })
    expect(resolveSettingsTarget('editions', { editionsEnabled: true })).toEqual({ page: 'editions', setting: null })
    expect(searchSettings('capture').map((r) => r.id)).toContain('experimental.capturePages')
    expect(searchSettings('dreaming').map((r) => r.id)).toContain('experimental.dreaming')
    expect(searchSettings('editions').map((r) => r.id)).toContain('experimental.editions')
    expect(searchSettings('voice mode').map((r) => r.id)).toContain('experimental.voiceMode')
    expect(searchSettings('beta').map((r) => r.id)).toContain('experimental.voiceMode')
    expect(searchSettings('quiet')[0].id).toBe('shortcuts.quietMode')
    expect(searchSettings('quiet').map((r) => r.id)).toContain('shortcuts.quietMode')
    expect(searchSettings('canvas only').map((r) => r.id)).toContain('shortcuts.quietMode')
    expect(resolveSettingsTarget('shortcuts')).toEqual({ page: 'shortcuts', setting: null })
    expect(resolveSettingsTarget('shortcuts.quietMode')).toEqual({ page: 'shortcuts', setting: 'shortcuts.quietMode' })
    expect(resolveSettingsTarget('shortcuts.app')).toEqual({ page: 'shortcuts', setting: 'shortcuts.app' })
    expect(resolveSettingsTarget('shortcuts.tools')).toEqual({ page: 'shortcuts', setting: 'shortcuts.tools' })
    expect(resolveSettingsTarget('shortcuts.view')).toEqual({ page: 'shortcuts', setting: 'shortcuts.view' })
    expect(resolveSettingsTarget('backup')).toEqual({ page: null, setting: null })
    expect(resolveSettingsTarget('privacy')).toEqual({ page: null, setting: null })
    expect(resolveSettingsTarget('nope')).toEqual({ page: null, setting: null })
    expect(resolveSettingsTarget(null)).toEqual({ page: null, setting: null })
    expect(resolveSettingsTarget('builds')).toEqual({ page: null, setting: null })
    expect(resolveSettingsTarget('builds', { desktopApp: true })).toEqual({ page: null, setting: null })
    expect(resolveSettingsTarget('builds.githubKey', { desktopApp: true })).toEqual({ page: null, setting: null })
  })

  it('keeps Admin Dev hidden until ctx.adminDevEnabled is true', () => {
    expect(pageIds(visiblePages({}))).not.toContain('adminDev')
    expect(pageIds(visiblePages({ desktopApp: true }))).not.toContain('adminDev')
    expect(pageIds(visiblePages({ adminDevEnabled: true }))).toContain('adminDev')
    expect(searchSettings('admin')).toEqual([])
    expect(searchSettings('admin', { desktopApp: true })).toEqual([])
    expect(searchSettings('admin', { adminDevEnabled: true }).map((r) => r.page)).toContain('adminDev')
    expect(resolveSettingsTarget('adminDev')).toEqual({ page: null, setting: null })
    expect(resolveSettingsTarget('adminDev.flags')).toEqual({ page: null, setting: null })
    expect(resolveSettingsTarget('adminDev', { adminDevEnabled: true })).toEqual({ page: 'adminDev', setting: null })
    expect(resolveSettingsTarget('adminDev.flags', { adminDevEnabled: true })).toEqual({ page: 'adminDev', setting: 'adminDev.flags' })
  })
})
