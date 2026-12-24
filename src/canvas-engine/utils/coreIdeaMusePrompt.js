/**
 * Builds the first user message after importing a "core idea" onto the canvas.
 * The full seed text lives in the Core idea document on the board (and in canvas
 * context for Em) — do not duplicate it in the chat bubble.
 */
export function buildCoreIdeaEmPrompt() {
  return `I imported a **core idea** for this canvas — see the **Core idea** document on the board.

Please save the essence as canvas-linked memory, acknowledge briefly what you understood, suggest a few concrete directions I might take next, and end with one focused question about how I want to proceed.`
}

/** Hidden invoke — toolbar no longer shows Core idea. Em / tests dispatch this. */
export const IMPORT_CORE_IDEA_EVENT = 'a6:import-core-idea'

export const CORE_IDEA_STORAGE_PREFIX = 'a6:core-idea:'

export function coreIdeaStorageKey(persistenceKey) {
  return `${CORE_IDEA_STORAGE_PREFIX}${persistenceKey || 'unknown'}`
}

/** @param {string} persistenceKey */
export function readStoredCoreIdea(persistenceKey) {
  try {
    const raw = localStorage.getItem(coreIdeaStorageKey(persistenceKey))
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed.text === 'string') return parsed
  } catch {
    /* ignore */
  }
  return null
}

/**
 * @param {string} persistenceKey
 * @param {string} text
 */
export function writeStoredCoreIdea(persistenceKey, text) {
  const payload = JSON.stringify({
    text: String(text).slice(0, 120_000),
    updatedAt: Date.now(),
  })
  try {
    localStorage.setItem(coreIdeaStorageKey(persistenceKey), payload)
  } catch {
    /* quota or private mode */
  }
}
