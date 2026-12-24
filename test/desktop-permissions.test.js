import { describe, expect, it } from 'vitest'
import { allowPermissionCheck, allowPermissionRequest, installPermissionHandlers, isRuntimePage } from '../src/desktop/permissions.js'

const runtimeUrl = 'http://127.0.0.1:7340/'

describe('desktop permissions', () => {
  it('treats only the runtime’s own loopback origin as A6', () => {
    expect(isRuntimePage('http://127.0.0.1:7340/canvas/home', runtimeUrl)).toBe(true)
    expect(isRuntimePage('http://127.0.0.1:7341/', runtimeUrl)).toBe(false)
    expect(isRuntimePage('https://example.com/', runtimeUrl)).toBe(false)
    expect(isRuntimePage('http://192.168.1.4:7340/', 'http://192.168.1.4:7340/')).toBe(false)
    expect(isRuntimePage('file:///etc/passwd', runtimeUrl)).toBe(false)
  })

  it('grants the mic, never the camera, and only to A6’s page', () => {
    const ask = (url, mediaTypes) => allowPermissionRequest({ permission: 'media', url, runtimeUrl, mediaTypes })
    expect(ask('http://127.0.0.1:7340/', ['audio'])).toBe(true)
    expect(ask('http://127.0.0.1:7340/', ['audio', 'video'])).toBe(false)
    expect(ask('http://127.0.0.1:7340/', ['video'])).toBe(false)
    expect(ask('http://127.0.0.1:7340/', [])).toBe(false)
    expect(ask('https://youtube.com/', ['audio'])).toBe(false)
    expect(allowPermissionRequest({ permission: 'clipboard-read', url: 'http://127.0.0.1:7340/', runtimeUrl })).toBe(true)
    expect(allowPermissionRequest({ permission: 'clipboard-read', url: 'https://example.com/', runtimeUrl })).toBe(false)
    expect(allowPermissionCheck({ permission: 'media', origin: 'http://127.0.0.1:7340', runtimeUrl, mediaType: 'audio' })).toBe(true)
    expect(allowPermissionCheck({ permission: 'media', origin: 'http://127.0.0.1:7340', runtimeUrl, mediaType: 'video' })).toBe(false)
    expect(allowPermissionCheck({ permission: 'media', origin: 'https://example.com', runtimeUrl, mediaType: 'audio' })).toBe(false)
  })

  it('asks macOS for the mic once, and respects a no', async () => {
    const handlers = {}
    const session = {
      setPermissionRequestHandler: (fn) => { handlers.request = fn },
      setPermissionCheckHandler: (fn) => { handlers.check = fn },
    }
    let status = 'not-determined'
    const asked = []
    const systemPreferences = {
      getMediaAccessStatus: () => status,
      askForMediaAccess: async (type) => { asked.push(type); return true },
    }
    installPermissionHandlers(session, { runtimeUrl, systemPreferences, platform: 'darwin' })
    const request = (details) => new Promise((resolve) => handlers.request(null, 'media', resolve, details))
    const mic = { securityOrigin: 'http://127.0.0.1:7340/', mediaTypes: ['audio'] }
    expect(await request(mic)).toBe(true)
    expect(asked).toEqual(['microphone'])
    status = 'denied'
    expect(await request(mic)).toBe(false)
    expect(await request({ ...mic, mediaTypes: ['video'] })).toBe(false)
    expect(handlers.check(null, 'media', 'http://127.0.0.1:7340', { mediaType: 'audio' })).toBe(true)
  })
})
