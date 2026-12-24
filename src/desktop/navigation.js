/**
 * Where an A6 window may go, and which links leave for the system browser.
 *
 * The check used to be `next.startsWith(origin)`, which
 * `http://127.0.0.1:7340@evil.example/` and `http://127.0.0.1:73401/` both
 * pass. A link like that on a board opened another site inside an A6 window,
 * with no address bar. Addresses are compared as parsed origins here.
 */

/** True when `next` is a page of the runtime at `origin` (scheme, host and port all equal). */
export function isAppUrl(next, origin) {
  try {
    const url = new URL(next)
    return url.origin === origin && !url.username && !url.password
  } catch {
    return false
  }
}

/** The address to hand to the system browser or mail app, or '' when `next` is not a web or mail link. */
export function externalUrl(next) {
  try {
    const url = new URL(next)
    if (url.protocol === 'mailto:') return url.href
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    return url.username || url.password ? '' : url.href
  } catch {
    return ''
  }
}

/**
 * Keep one window's page on A6. Links to other sites open in the system
 * browser, embedded web views are refused, and a window this one opens gets
 * the same rules.
 *
 * @param {import('electron').WebContents} contents
 * @param {string} origin the runtime's origin, e.g. `http://127.0.0.1:7340`
 * @param {(url: string) => unknown} openExternal
 */
export function guardWindowNavigation(contents, origin, openExternal) {
  const leave = (next) => {
    const url = externalUrl(next)
    if (url) openExternal(url)
  }
  contents.on('will-navigate', (event, next) => {
    if (isAppUrl(next, origin)) return
    event.preventDefault()
    leave(next)
  })
  // A server redirect must not carry the window to another site either.
  contents.on('will-redirect', (event, next) => {
    if (!isAppUrl(next, origin)) event.preventDefault()
  })
  contents.on('will-attach-webview', (event) => event.preventDefault())
  contents.on('did-create-window', (child) => guardWindowNavigation(child.webContents, origin, openExternal))
  contents.setWindowOpenHandler(({ url: next }) => {
    if (isAppUrl(next, origin)) return { action: 'allow' }
    leave(next)
    return { action: 'deny' }
  })
}
