export const DEFAULT_HOME_TITLE = 'Home'
const LEGACY_HOME_TITLES = ['home', 'a6 thinking partner']

export function needsDefaultHomeTitle(title) {
  const value = String(title || '').trim().toLowerCase()
  return !value || LEGACY_HOME_TITLES.includes(value)
}

export function displayHomeTitle(title) {
  return needsDefaultHomeTitle(title) ? DEFAULT_HOME_TITLE : String(title).trim()
}

/**
 * Home (`/`) is the Desk, the landing page. The board stored as "Home"
 * (`canvases/home.json`, route `/home`) is the old Home board, so the window
 * names it Inbox while it still has its default title. New vaults have none:
 * it is listed only once something is on it, and it archives like any board.
 */
export const INBOX_TITLE = 'Inbox'

export function displayInboxTitle(title) {
  return needsDefaultHomeTitle(title) ? INBOX_TITLE : String(title).trim()
}
