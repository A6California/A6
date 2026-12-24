/**
 * Horizontal A6 welcome & version-update card state, gating, and copy.
 *
 * Persists only a single version string in localStorage (`a6:last-seen-version`),
 * never in the vault so the user's vault stays pure content.
 */
import pkg from '../../package.json'

export const APP_VERSION = pkg.version
export const LAST_SEEN_VERSION_KEY = 'a6:last-seen-version'
export const OPEN_WELCOME_CARD_EVENT = 'a6:open-welcome-card'

export const WELCOME_ITEMS = [
  {
    id: 'vault',
    icon: 'vault',
    lead: 'Your vault, on this Mac',
    text: 'Boards and notes live as plain files in your local folder.',
  },
  {
    id: 'canvas',
    icon: 'canvas',
    lead: 'Canvas and Notes together',
    text: 'Sketch on a board, or press ⌘J to write at length.',
  },
  {
    id: 'em',
    icon: 'em',
    lead: 'Em, when you’re ready',
    text: 'Sign in with ChatGPT or add a key in Settings; the canvas works without one.',
  },
]

export const RELEASE_HIGHLIGHTS = {
  '0.1.0': [
    {
      id: 'chatgpt-signin',
      lead: 'Sign in with ChatGPT',
      text: 'Use your ChatGPT plan, or OpenAI, OpenRouter, or a local model.',
    },
    {
      id: 'local-dictation',
      lead: 'Private on-device dictation',
      text: 'Hold Right ⌥ in any note to speak; speech stays on your Mac.',
    },
    {
      id: 'canvas-craft',
      lead: 'Canvas, Notes, and MCP',
      text: 'Plain-file boards, live Notes (⌘J), and agents over local MCP.',
    },
  ],
}

const FALLBACK_HIGHLIGHTS = Object.values(RELEASE_HIGHLIGHTS).at(-1)

export function highlightsForVersion(version = APP_VERSION) {
  return RELEASE_HIGHLIGHTS[version] || FALLBACK_HIGHLIGHTS
}

export function isBenchPath(pathname = '') {
  return pathname === '/canvas-bench' || pathname.startsWith('/canvas-bench/')
}

export function readLastSeenVersion(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    const raw = storage?.getItem(LAST_SEEN_VERSION_KEY)
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    return trimmed || null
  } catch {
    return null
  }
}

export function writeLastSeenVersion(version, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!version) return false
  try {
    storage?.setItem(LAST_SEEN_VERSION_KEY, String(version))
    return true
  } catch {
    return false
  }
}

/**
 * Decide whether to auto-open the A6 card on launch.
 *
 * Returns null on /canvas-bench, in automated browser runs unless explicitly
 * opted in, or when the current version has already been seen.
 */
export function resolveWelcomeCardMode({
  currentVersion = APP_VERSION,
  lastSeenVersion = null,
  pathname = '',
  automated = false,
  allowAutomated = false,
} = {}) {
  const version = String(currentVersion || '').trim()
  if (!version) return null
  if (isBenchPath(pathname)) return null
  if (automated && !allowAutomated) return null
  const seen = typeof lastSeenVersion === 'string' ? lastSeenVersion.trim() : ''
  if (!seen) return { mode: 'welcome', version, previousVersion: null }
  if (seen !== version) return { mode: 'update', version, previousVersion: seen }
  return null
}

/** Copy and labels for either the first-run welcome or version-update card. */
export function welcomeCardContent({ mode = 'welcome', version = APP_VERSION, previousVersion = null } = {}) {
  if (mode === 'update') {
    const prev = previousVersion && previousVersion !== version ? previousVersion : null
    return {
      mode: 'update',
      eyebrow: 'Release notes',
      title: `What’s new in A6 ${version}`,
      items: highlightsForVersion(version),
      footerMeta: prev ? `Updated from ${prev}` : `A6 ${version}`,
      ctaLabel: 'Continue',
    }
  }
  return {
    mode: 'welcome',
    eyebrow: 'Local-first canvas',
    title: 'Welcome to A6',
    items: WELCOME_ITEMS,
    footerMeta: `A6 ${version}`,
    ctaLabel: 'Get started',
  }
}
