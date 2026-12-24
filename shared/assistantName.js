/**
 * Product name of the thinking partner.
 *
 * Default user-facing name is Em. Hosted A6 lets users rename it in Settings;
 * the local runtime uses the default until it has that setting.
 * "Muse" is a legacy identifier (APIs, file names, storage keys) — do not use
 * it in new user-facing copy. "Waffle" was a brief default and is treated as
 * a retired greeting name only.
 */

export const DEFAULT_ASSISTANT_NAME = 'Em'

/** Retired product / default names — still recognized in stored greetings. */
export const LEGACY_ASSISTANT_NAMES = ['Muse', 'Waffle']

/** @deprecated Use LEGACY_ASSISTANT_NAMES */
export const LEGACY_ASSISTANT_NAME = 'Muse'

export const MAX_ASSISTANT_NAME_LENGTH = 32

/**
 * @param {unknown} input
 * @returns {string}
 */
export function normalizeAssistantName(input) {
  if (typeof input !== 'string') return DEFAULT_ASSISTANT_NAME
  const trimmed = input.replace(/\s+/g, ' ').trim()
  if (!trimmed) return DEFAULT_ASSISTANT_NAME
  return trimmed.slice(0, MAX_ASSISTANT_NAME_LENGTH)
}

/**
 * Names the UI should treat as "the assistant introducing itself"
 * (current name + default + retired Muse/Waffle greetings).
 *
 * @param {unknown} [assistantName]
 * @returns {string[]}
 */
export function knownAssistantNames(assistantName) {
  const current = normalizeAssistantName(assistantName)
  return [...new Set([current, DEFAULT_ASSISTANT_NAME, ...LEGACY_ASSISTANT_NAMES])]
}
