import { describe, expect, it } from 'vitest'
import { externalUrl, guardWindowNavigation, isAppUrl } from '../src/desktop/navigation.js'
import { allowPermissionCheck, allowPermissionRequest } from '../src/desktop/permissions.js'

const origin = 'http://127.0.0.1:7340'

describe('desktop navigation guard', () => {
  it('knows A6’s own pages by parsed origin, not by how the address starts', () => {
    expect(isAppUrl('http://127.0.0.1:7340/home', origin)).toBe(true)
    expect(isAppUrl('http://127.0.0.1:7340', origin)).toBe(true)
    expect(isAppUrl('http://127.0.0.1:7340@evil.example/', origin)).toBe(false)
    expect(isAppUrl('http://127.0.0.1:7340.evil.example/', origin)).toBe(false)
    expect(isAppUrl('http://127.0.0.1:73401/', origin)).toBe(false)
    expect(isAppUrl('http://user:pw@127.0.0.1:7340/', origin)).toBe(false)
    expect(isAppUrl('https://127.0.0.1:7340/', origin)).toBe(false)
    expect(isAppUrl('javascript:alert(1)', origin)).toBe(false)
    expect(isAppUrl('not a url', origin)).toBe(false)
  })

  it('sends only web and mail links to the system', () => {
    expect(externalUrl('https://a6.inc/x')).toBe('https://a6.inc/x')
    expect(externalUrl('http://example.com')).toBe('http://example.com/')
    expect(externalUrl('mailto:hi@a6.inc')).toBe('mailto:hi@a6.inc')
    for (const no of ['file:///etc/passwd', 'smb://host/share', 'vnc://host', 'javascript:alert(1)', 'http://user:pw@host/', 'x-apple-reminder://', '']) {
      expect(externalUrl(no)).toBe('')
    }
  })

  function fakeContents() {
    const handlers = {}
    return {
      handlers,
      on: (name, fn) => { handlers[name] = fn },
      setWindowOpenHandler: (fn) => { handlers.open = fn },
    }
  }
  const event = () => ({ prevented: false, preventDefault() { this.prevented = true } })

  it('keeps the window on A6 and opens other sites in the browser', () => {
    const opened = []
    const contents = fakeContents()
    guardWindowNavigation(contents, origin, (url) => opened.push(url))

    const stay = event()
    contents.handlers['will-navigate'](stay, 'http://127.0.0.1:7340/project/x')
    expect(stay.prevented).toBe(false)

    const lookalike = event()
    contents.handlers['will-navigate'](lookalike, 'http://127.0.0.1:7340@evil.example/')
    expect(lookalike.prevented).toBe(true)
    const away = event()
    contents.handlers['will-navigate'](away, 'https://example.com/a')
    expect(away.prevented).toBe(true)
    const file = event()
    contents.handlers['will-navigate'](file, 'file:///etc/passwd')
    expect(file.prevented).toBe(true)
    // The look-alike carries a sign-in, so it is not opened anywhere; the plain link is.
    expect(opened).toEqual(['https://example.com/a'])

    expect(contents.handlers.open({ url: 'http://127.0.0.1:7340/home' })).toEqual({ action: 'allow' })
    // Not an address at all (the port is not a number): denied and opened nowhere.
    expect(contents.handlers.open({ url: 'http://127.0.0.1:7340.evil.example/' })).toEqual({ action: 'deny' })
    expect(contents.handlers.open({ url: 'smb://host/share' })).toEqual({ action: 'deny' })
    // Another site that starts like A6's address: denied in the app, opened in the browser as any link is.
    expect(contents.handlers.open({ url: 'http://127.0.0.1.evil.example:7340/' })).toEqual({ action: 'deny' })
    expect(opened).toEqual(['https://example.com/a', 'http://127.0.0.1.evil.example:7340/'])

    const redirect = event()
    contents.handlers['will-redirect'](redirect, 'https://evil.example/')
    expect(redirect.prevented).toBe(true)
    const webview = event()
    contents.handlers['will-attach-webview'](webview)
    expect(webview.prevented).toBe(true)

    // A window opened from this one follows the same rules.
    const child = fakeContents()
    contents.handlers['did-create-window']({ webContents: child })
    const childAway = event()
    child.handlers['will-navigate'](childAway, 'https://evil.example/')
    expect(childAway.prevented).toBe(true)
  })
})

describe('desktop permissions allowlist', () => {
  const runtimeUrl = 'http://127.0.0.1:7340/'
  const url = 'http://127.0.0.1:7340/'

  it('grants A6’s page only what it uses', () => {
    for (const permission of ['clipboard-read', 'clipboard-sanitized-write', 'notifications', 'fullscreen']) {
      expect(allowPermissionRequest({ permission, url, runtimeUrl })).toBe(true)
      expect(allowPermissionCheck({ permission, origin: url, runtimeUrl })).toBe(true)
    }
    for (const permission of ['openExternal', 'geolocation', 'midi', 'midiSysex', 'hid', 'serial', 'usb', 'display-capture', 'fileSystem', 'pointerLock', 'keyboardLock', 'idle-detection', 'something-new']) {
      expect(allowPermissionRequest({ permission, url, runtimeUrl })).toBe(false)
      expect(allowPermissionCheck({ permission, origin: url, runtimeUrl })).toBe(false)
    }
  })
})

describe('update version', () => {
  it('reads a release tag as a plain name or as nothing', async () => {
    const { releaseVersion } = await import('../src/desktop/updates.js')
    expect(releaseVersion('v0.1.213')).toBe('0.1.213')
    expect(releaseVersion('0.1.213-signed')).toBe('0.1.213-signed')
    for (const bad of ['v../../x', 'a/b', 'a b', '', null, 'x'.repeat(41)]) expect(releaseVersion(bad)).toBe('')
  })
})
