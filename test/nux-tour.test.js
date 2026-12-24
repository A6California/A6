import { describe, expect, it } from 'vitest'
import {
  NUX_STEPS,
  NUX_TOUR_SEEN_KEY,
  WELCOME_BOARD_PATH,
  clampNuxStep,
  readNuxSeen,
  shouldAutoStartNux,
  writeNuxSeen,
} from '../src/lib/nux-tour.js'

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
  }
}

describe('nux tour gating', () => {
  it('auto-starts on first launch at / or the Welcome board', () => {
    expect(shouldAutoStartNux({ seen: false, lastSeenVersion: null, pathname: '/' })).toBe(true)
    expect(shouldAutoStartNux({ seen: false, lastSeenVersion: null, pathname: WELCOME_BOARD_PATH })).toBe(true)
  })

  it('does not auto-start once seen or for returning users with a lastSeenVersion', () => {
    expect(shouldAutoStartNux({ seen: true, lastSeenVersion: null, pathname: '/' })).toBe(false)
    expect(shouldAutoStartNux({ seen: false, lastSeenVersion: '0.1.0', pathname: '/' })).toBe(false)
  })

  it('does not auto-start on /canvas-bench or other board routes', () => {
    expect(shouldAutoStartNux({ seen: false, pathname: '/canvas-bench' })).toBe(false)
    expect(shouldAutoStartNux({ seen: false, pathname: '/project/other-board' })).toBe(false)
  })

  it('does not auto-start when Settings or BoardSwitcher is already open', () => {
    expect(shouldAutoStartNux({ seen: false, pathname: '/', settingsOpen: true })).toBe(false)
    expect(shouldAutoStartNux({ seen: false, pathname: '/', switcherOpen: true })).toBe(false)
  })

  it('stays quiet in automated browser runs unless explicitly opted in', () => {
    expect(shouldAutoStartNux({ seen: false, pathname: '/', automated: true })).toBe(false)
    expect(shouldAutoStartNux({ seen: false, pathname: '/', automated: true, allowAutomated: true })).toBe(true)
  })
})

describe('nux tour storage & steps', () => {
  it('reads and writes the seen flag in localStorage', () => {
    const store = memoryStorage()
    expect(readNuxSeen(store)).toBe(false)
    expect(writeNuxSeen(store)).toBe(true)
    expect(store.getItem(NUX_TOUR_SEEN_KEY)).toBe('1')
    expect(readNuxSeen(store)).toBe(true)
  })

  it('handles throwing storage gracefully', () => {
    const broken = {
      getItem() { throw new Error('blocked') },
      setItem() { throw new Error('blocked') },
    }
    expect(readNuxSeen(broken)).toBe(false)
    expect(writeNuxSeen(broken)).toBe(false)
  })

  it('defines six ordered steps and clamps step indices safely', () => {
    expect(NUX_STEPS.map((s) => s.id)).toEqual(['sidebar', 'canvas', 'toolbar', 'notes', 'em-intro', 'em-connect'])
    expect(clampNuxStep(-2)).toBe(0)
    expect(clampNuxStep(2.9)).toBe(2)
    expect(clampNuxStep(99)).toBe(NUX_STEPS.length - 1)
    expect(clampNuxStep('bad')).toBe(0)
  })
})
