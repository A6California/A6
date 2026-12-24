/**
 * First-run Welcome board NUX tour state, gating, and step copy.
 *
 * Persists only a single flag in localStorage (`a6:nux-tour-seen`),
 * never in the vault so the user's vault stays pure content.
 */
import { isBenchPath } from './welcome-card.js'

export const NUX_TOUR_SEEN_KEY = 'a6:nux-tour-seen'
export const OPEN_NUX_TOUR_EVENT = 'a6:open-nux-tour'
export const WELCOME_BOARD_PATH = '/project/welcome-to-a6'
export const WELCOME_NOTES_SHAPE_ID = 'welcome-notes'

export const NUX_STEPS = [
  {
    id: 'sidebar',
    placement: 'beside-sidebar',
    eyebrow: 'Step 1 of 6',
    title: 'Your sidebar & local vault',
    body: 'Switch between Home Desk, Today’s board, Inbox, and your boards here. Everything saves as plain files in ~/Documents/A6 — no account needed.',
    nextLabel: 'Next',
  },
  {
    id: 'canvas',
    placement: 'center-left',
    eyebrow: 'Step 2 of 6',
    title: 'Think spatially on the canvas',
    body: 'Double-click anywhere to drop a note, drag to group ideas, and connect thoughts with arrows. This board is yours—edit or delete anything.',
    nextLabel: 'Next',
  },
  {
    id: 'toolbar',
    placement: 'above-toolbar',
    eyebrow: 'Step 3 of 6',
    title: 'Your canvas toolbar',
    body: 'Pick tools from the bar below: Pointer & Hand, Pen, Stickies / Cards / Docs (S, N, W), Images, Text (T), Mind maps (M), plus shapes, styles, and zoom. Click a chevron to switch tools inside a group.',
    nextLabel: 'Next',
  },
  {
    id: 'notes',
    placement: 'bottom-left',
    eyebrow: 'Step 4 of 6',
    title: 'Write at length in Notes',
    body: 'Select any shape and press ⌘J — or click Notes in the top right — to write long-form beside your board. What you type updates the board live.',
    nextLabel: 'Next',
  },
  {
    id: 'em-intro',
    placement: 'center-right',
    eyebrow: 'Step 5 of 6',
    title: 'Meet Em, your thinking partner',
    body: 'Press ⌘/ or click Em in the top right. Ask Em to research a topic, sort a messy cluster, or draft a plan right on the canvas.',
    nextLabel: 'Connect Em',
  },
  {
    id: 'em-connect',
    placement: 'bottom-left',
    eyebrow: 'Step 6 of 6',
    title: 'Connect Em when you’re ready',
    body: 'Sign in with your ChatGPT plan (no key needed) or paste an OpenAI or OpenRouter key in the panel on the right. Skip anytime—the canvas works without one.',
    nextLabel: 'Done',
  },
]

export function readNuxSeen(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    return storage?.getItem(NUX_TOUR_SEEN_KEY) === '1'
  } catch {
    return false
  }
}

export function writeNuxSeen(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    storage?.setItem(NUX_TOUR_SEEN_KEY, '1')
    return true
  } catch {
    return false
  }
}

const isNuxEntryPath = (pathname) => pathname === '/' || pathname === WELCOME_BOARD_PATH

/**
 * Decide whether a fresh launch should automatically land on the Welcome board
 * and start the guided NUX tour.
 *
 * Returns false on /canvas-bench, in automated browser runs unless explicitly
 * opted in, when overlays are already open, or once the tour has been seen.
 */
export function shouldAutoStartNux(options = {}) {
  const { seen, lastSeenVersion, pathname = '', settingsOpen, switcherOpen, automated, allowAutomated } = options
  if (seen || lastSeenVersion || settingsOpen || switcherOpen) return false
  if (isBenchPath(pathname) || !isNuxEntryPath(pathname)) return false
  return !automated || Boolean(allowAutomated)
}

/** Clamp a step index into the valid range of NUX_STEPS. */
export function clampNuxStep(index) {
  const n = Number(index)
  if (!Number.isFinite(n) || n <= 0) return 0
  if (n >= NUX_STEPS.length) return NUX_STEPS.length - 1
  return Math.floor(n)
}
