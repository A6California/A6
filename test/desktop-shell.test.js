import { describe, expect, it } from 'vitest'
import { isA6DesktopApp, isDesktopShell } from '../src/lib/desktop-shell.js'

describe('desktop shell detect', () => {
  it('recognizes Electron', () => {
    expect(isDesktopShell('Mozilla/5.0 Electron/36.9.5 Safari/537.36')).toBe(true)
  })

  it('is false in a normal browser', () => {
    expect(isDesktopShell('Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36')).toBe(false)
  })

  it('reserves traffic-light space only for the packaged A6 app', () => {
    expect(isA6DesktopApp('Mozilla/5.0 Electron/36.9.5 Safari/537.36')).toBe(false)
    expect(isA6DesktopApp('Mozilla/5.0 Electron/36.9.5 Safari/537.36 A6Desktop/1')).toBe(true)
  })
})
