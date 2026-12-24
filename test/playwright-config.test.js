import { describe, expect, it } from 'vitest'
import config from '../playwright.config.js'

describe('Playwright vault isolation', () => {
  it('never attaches the suite to an existing A6 server', () => {
    expect(config.webServer.reuseExistingServer).toBe(false)
  })

  it('does not use the desktop app port by default', () => {
    if (!process.env.A6_PORT) {
      expect(new URL(config.use.baseURL).port).not.toBe('7340')
    }
  })

  it('starts its own throwaway vault instead of using the user vault', () => {
    expect(config.webServer.command).toContain('A6_VAULT=./tmp-vault')
    expect(config.webServer.command).toContain('A6_APPDATA=./tmp-appdata')
    expect(config.webServer.command).not.toContain('~/Documents/A6')
  })
})
