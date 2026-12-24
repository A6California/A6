import { describe, expect, it } from 'vitest'
import pkg from '../package.json'
import {
  APP_VERSION,
  LAST_SEEN_VERSION_KEY,
  RELEASE_HIGHLIGHTS,
  WELCOME_ITEMS,
  highlightsForVersion,
  isBenchPath,
  readLastSeenVersion,
  resolveWelcomeCardMode,
  welcomeCardContent,
  writeLastSeenVersion,
} from '../src/lib/welcome-card.js'

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
  }
}

describe('welcome card gating', () => {
  it('reads the current app version from package.json', () => {
    expect(APP_VERSION).toBe(pkg.version)
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+/)
  })

  it('opens in welcome mode when no version has been seen yet', () => {
    expect(resolveWelcomeCardMode({ currentVersion: '0.1.0', lastSeenVersion: null, pathname: '/' })).toEqual({
      mode: 'welcome',
      version: '0.1.0',
      previousVersion: null,
    })
    expect(resolveWelcomeCardMode({ currentVersion: '0.1.0', lastSeenVersion: '   ', pathname: '/home' })).toEqual({
      mode: 'welcome',
      version: '0.1.0',
      previousVersion: null,
    })
  })

  it('opens in update mode when lastSeenVersion differs from currentVersion', () => {
    expect(resolveWelcomeCardMode({ currentVersion: '0.2.0', lastSeenVersion: '0.1.0', pathname: '/' })).toEqual({
      mode: 'update',
      version: '0.2.0',
      previousVersion: '0.1.0',
    })
  })

  it('returns null when the current version has already been seen', () => {
    expect(resolveWelcomeCardMode({ currentVersion: '0.1.0', lastSeenVersion: '0.1.0', pathname: '/' })).toBeNull()
  })

  it('never opens on /canvas-bench', () => {
    expect(isBenchPath('/canvas-bench')).toBe(true)
    expect(isBenchPath('/canvas-bench/stress')).toBe(true)
    expect(isBenchPath('/home')).toBe(false)
    expect(resolveWelcomeCardMode({ currentVersion: '0.1.0', lastSeenVersion: null, pathname: '/canvas-bench' })).toBeNull()
    expect(resolveWelcomeCardMode({ currentVersion: '0.2.0', lastSeenVersion: '0.1.0', pathname: '/canvas-bench' })).toBeNull()
  })

  it('stays quiet in automated browser runs unless explicitly opted in', () => {
    expect(resolveWelcomeCardMode({
      currentVersion: '0.1.0',
      lastSeenVersion: null,
      pathname: '/',
      automated: true,
    })).toBeNull()

    expect(resolveWelcomeCardMode({
      currentVersion: '0.1.0',
      lastSeenVersion: null,
      pathname: '/',
      automated: true,
      allowAutomated: true,
    })).toEqual({ mode: 'welcome', version: '0.1.0', previousVersion: null })
  })

  it('returns null when currentVersion is missing', () => {
    expect(resolveWelcomeCardMode({ currentVersion: '', lastSeenVersion: null, pathname: '/' })).toBeNull()
  })
})

describe('welcome card storage', () => {
  it('reads and writes lastSeenVersion cleanly in localStorage', () => {
    const store = memoryStorage()
    expect(readLastSeenVersion(store)).toBeNull()
    expect(writeLastSeenVersion('0.1.0', store)).toBe(true)
    expect(store.getItem(LAST_SEEN_VERSION_KEY)).toBe('0.1.0')
    expect(readLastSeenVersion(store)).toBe('0.1.0')
  })

  it('handles throwing storage gracefully', () => {
    const broken = {
      getItem() { throw new Error('blocked') },
      setItem() { throw new Error('blocked') },
    }
    expect(readLastSeenVersion(broken)).toBeNull()
    expect(writeLastSeenVersion('0.1.0', broken)).toBe(false)
    expect(writeLastSeenVersion('', memoryStorage())).toBe(false)
  })
})

describe('welcome card content', () => {
  it('provides three scannable lines for first-run welcome', () => {
    const content = welcomeCardContent({ mode: 'welcome', version: '0.1.0' })
    expect(content.title).toBe('Welcome to A6')
    expect(content.items).toEqual(WELCOME_ITEMS)
    expect(content.items).toHaveLength(3)
    expect(content.footerMeta).toBe('A6 0.1.0')
    expect(content.ctaLabel).toBe('Get started')
  })

  it('provides version-specific highlights and falls back for unlisted versions', () => {
    expect(RELEASE_HIGHLIGHTS[APP_VERSION]).toHaveLength(3)
    expect(highlightsForVersion(APP_VERSION)).toHaveLength(3)
    expect(highlightsForVersion('9.9.9')).toHaveLength(3)

    const update = welcomeCardContent({ mode: 'update', version: APP_VERSION, previousVersion: '0.0.9' })
    expect(update.title).toBe(`What’s new in A6 ${APP_VERSION}`)
    expect(update.items).toHaveLength(3)
    expect(update.footerMeta).toBe('Updated from 0.0.9')
    expect(update.ctaLabel).toBe('Continue')

    const preview = welcomeCardContent({ mode: 'update', version: APP_VERSION, previousVersion: null })
    expect(preview.footerMeta).toBe(`A6 ${APP_VERSION}`)
  })
})
