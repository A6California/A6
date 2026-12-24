const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

function originOf(url) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null
  } catch {
    return null
  }
}

/** The page is A6's own runtime page, and that page is on this Mac. */
export function isRuntimePage(url, runtimeUrl) {
  const page = originOf(url)
  const runtime = originOf(runtimeUrl)
  return Boolean(page && runtime && page.origin === runtime.origin && LOOPBACK.has(page.hostname))
}

/**
 * What A6's page uses: the mic (dictation), the clipboard (copy, paste),
 * notifications (a job is ready) and full screen. Everything else is refused,
 * the page's own included: opening other apps by link (`openExternal`), USB,
 * serial, HID, MIDI, location, screen capture, and whatever a newer Chromium adds.
 */
const USED_PERMISSIONS = new Set(['media', 'clipboard-read', 'clipboard-sanitized-write', 'notifications', 'fullscreen'])

/**
 * Electron grants every permission when no handler is set. A6's window only
 * loads its own loopback page, so permissions stay with that page, and the
 * camera is never granted: the mic is for notes dictation only.
 */
export function allowPermissionRequest({ permission, url, runtimeUrl, mediaTypes = [] }) {
  if (!isRuntimePage(url, runtimeUrl) || !USED_PERMISSIONS.has(permission)) return false
  if (permission !== 'media') return true
  return mediaTypes.length > 0 && mediaTypes.every((type) => type === 'audio')
}

export function allowPermissionCheck({ permission, origin, runtimeUrl, mediaType }) {
  if (!isRuntimePage(origin, runtimeUrl) || !USED_PERMISSIONS.has(permission)) return false
  if (permission !== 'media') return true
  return mediaType !== 'video'
}

/**
 * macOS asks once per app (System Settings → Privacy & Security →
 * Microphone). Ask before Chromium opens the mic, so the answer is known.
 */
export async function macMicAccess(systemPreferences) {
  const status = systemPreferences.getMediaAccessStatus('microphone')
  if (status === 'granted') return true
  if (status === 'not-determined') return systemPreferences.askForMediaAccess('microphone')
  return false
}

export function installPermissionHandlers(session, { runtimeUrl, systemPreferences, platform = process.platform }) {
  session.setPermissionRequestHandler((webContents, permission, callback, details = {}) => {
    const url = details.securityOrigin || details.requestingUrl || webContents?.getURL?.() || ''
    if (!allowPermissionRequest({ permission, url, runtimeUrl, mediaTypes: details.mediaTypes })) {
      callback(false)
      return
    }
    if (permission !== 'media' || platform !== 'darwin' || !systemPreferences) {
      callback(true)
      return
    }
    macMicAccess(systemPreferences).then(callback, () => callback(false))
  })
  session.setPermissionCheckHandler((_webContents, permission, origin, details = {}) => (
    allowPermissionCheck({ permission, origin: origin || details.requestingUrl || '', runtimeUrl, mediaType: details.mediaType })
  ))
}
