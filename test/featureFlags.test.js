import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { FLAGS, isEnabled, shouldShowProjectPageTabs } from '../src/config/featureFlags.js'

function installMockLocalStorage() {
  const store = new Map()
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  }
}

beforeEach(() => {
  installMockLocalStorage()
})

afterEach(() => {
  delete globalThis.localStorage
})

describe('featureFlags isEnabled', () => {
  it('returns the registry default when no override is present', () => {
    expect(isEnabled('projectPageTabs')).toBe(false)
  })

  it('returns false for an unknown flag with no override', () => {
    expect(isEnabled('totallyUnknownFlag')).toBe(false)
  })

  it('accepts true/false strings as well as 1/0', () => {
    localStorage.setItem('a6:ff:projectPageTabs', 'true')
    expect(isEnabled('projectPageTabs')).toBe(true)
    localStorage.setItem('a6:ff:projectPageTabs', 'false')
    expect(isEnabled('projectPageTabs')).toBe(false)
  })

  it('falls back to default on an invalid override value', () => {
    localStorage.setItem('a6:ff:projectPageTabs', 'banana')
    expect(isEnabled('projectPageTabs')).toBe(false)
  })

  it('does not throw when localStorage access fails', () => {
    globalThis.localStorage = {
      getItem() {
        throw new Error('SecurityError: storage disabled')
      },
    }
    expect(() => isEnabled('projectPageTabs')).not.toThrow()
    expect(isEnabled('projectPageTabs')).toBe(false)
  })
})

describe('shouldShowProjectPageTabs', () => {
  it('hides tabs for single-page boards when the flag is off (default)', () => {
    expect(FLAGS.projectPageTabs.default).toBe(false)
    expect(isEnabled('projectPageTabs')).toBe(false)
    expect(shouldShowProjectPageTabs(1)).toBe(false)
    expect(shouldShowProjectPageTabs(0)).toBe(false)
  })

  it('keeps tabs for legacy multi-page boards when the flag is off', () => {
    expect(shouldShowProjectPageTabs(2)).toBe(true)
    expect(shouldShowProjectPageTabs(5)).toBe(true)
  })

  it('always shows tabs when the flag is on', () => {
    localStorage.setItem('a6:ff:projectPageTabs', '1')
    expect(shouldShowProjectPageTabs(1)).toBe(true)
    expect(shouldShowProjectPageTabs(2)).toBe(true)
  })
})
