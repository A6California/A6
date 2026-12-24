import { describe, expect, it } from 'vitest'
import { openBrowser, shouldOpenBrowser } from '../src/lib/open-browser.js'

describe('openBrowser', () => {
  it('stays closed in CI and when the user opts out', () => {
    expect(shouldOpenBrowser({ CI: 'true' })).toBe(false)
    expect(shouldOpenBrowser({ A6_NO_BROWSER: '1' })).toBe(false)
    expect(shouldOpenBrowser({ A6_SERVE_EXIT: '1' })).toBe(false)
    expect(shouldOpenBrowser({})).toBe(true)
  })

  it('spawns the platform opener and never throws', () => {
    const calls = []
    const spawnFn = (cmd, args) => {
      calls.push({ cmd, args })
      return { on() {}, unref() {} }
    }
    expect(openBrowser('http://127.0.0.1:7340/home', { A6_PLATFORM: 'linux' }, spawnFn)).toBe(true)
    expect(calls[0]).toEqual({ cmd: 'xdg-open', args: ['http://127.0.0.1:7340/home'] })
    expect(openBrowser('http://127.0.0.1:7340/home', { CI: 'true' }, spawnFn)).toBe(false)
    expect(calls).toHaveLength(1)
  })
})
