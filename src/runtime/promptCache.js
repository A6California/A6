import { createHash } from 'node:crypto'

/**
 * Prompt caching for Em's main model call on OpenRouter.
 *
 * Gemini's implicit cache on OpenRouter is best effort: identical requests
 * often report `cached_tokens: 0`. An explicit `cache_control` breakpoint
 * makes the provider store the tool schemas and the system instruction and
 * read them back on later turns, at about a tenth of the input price.
 *
 * Provider rules this follows (measured on google/gemini-3.8-flash):
 * - Gemini uses only the last breakpoint, so there is exactly one: on the
 *   first system message, which `buildSystemPromptParts` keeps stable.
 * - OpenRouter folds every system message into Gemini's one system
 *   instruction, and the cache stores that instruction whole. A later system
 *   message that changes (live scene, memory, the loop's intent note) forces a
 *   fresh write. For Gemini, later system messages go out as user-role notes in
 *   the same place, the way the loop already sends its mid-turn notes.
 * - A write delays the first token by about 1.5 s, and the cache lives about
 *   5 minutes from the write; reads do not extend it and `ttl` is ignored. So
 *   the breakpoint is sent only while a write is known to be alive. Otherwise
 *   the turn goes out without it (no slower than no caching) and a 1-token
 *   warm-up writes the cache in the background for the next turns.
 *
 * Anthropic caches tools, system and messages as one prefix, so the breakpoint
 * alone is enough there. Other providers cache on their own and some reject
 * list-shaped system content, so they are left alone.
 */
const EXPLICIT_CACHE_MODEL = /^(google|anthropic)\//i
const WHOLE_SYSTEM_CACHE_MODEL = /^google\//i

/** Trust a write for this long; the provider drops it at about 5 minutes. */
export const PROMPT_CACHE_USABLE_MS = 4 * 60_000
/** Re-warm in the background once a write is this old, so busy turns keep hitting. */
export const PROMPT_CACHE_REFRESH_MS = 3 * 60_000

export const APP_CONTEXT_PREFIX = '[A6 context for this turn — from the app, not typed by the user]'

export function supportsExplicitPromptCache(model) {
  return EXPLICIT_CACHE_MODEL.test(String(model || ''))
}

function firstSystemIndex(messages) {
  const index = messages.findIndex((message) => message?.role === 'system')
  if (index === -1) return -1
  const content = messages[index].content
  return typeof content === 'string' && content ? index : -1
}

/** For Gemini: every system message after the first becomes a user-role note in place. */
export function foldLaterSystemMessages(messages, model) {
  if (!Array.isArray(messages) || !WHOLE_SYSTEM_CACHE_MODEL.test(String(model || ''))) return messages
  const index = firstSystemIndex(messages)
  if (index === -1) return messages
  return messages.map((message, i) => (
    i > index && message?.role === 'system' && typeof message.content === 'string'
      ? { role: 'user', content: `${APP_CONTEXT_PREFIX}\n${message.content}` }
      : message
  ))
}

/**
 * Returns a copy of `messages` with a breakpoint on the first system message.
 * Uses the OpenRouter SDK's camelCase `cacheControl`; the SDK writes it as
 * `cache_control` on the wire and drops unknown snake_case keys.
 */
export function withPromptCacheBreakpoint(messages, model) {
  if (!Array.isArray(messages) || !supportsExplicitPromptCache(model)) return messages
  const index = firstSystemIndex(messages)
  if (index === -1) return messages
  return messages.map((message, i) => (
    i === index
      ? { ...message, content: [{ type: 'text', text: message.content, cacheControl: { type: 'ephemeral' } }] }
      : message
  ))
}

/** What the provider caches: model, tool schemas (in order) and the first system message. */
export function promptCacheKey({ model, tools, messages }) {
  const index = Array.isArray(messages) ? firstSystemIndex(messages) : -1
  if (index === -1) return null
  return createHash('sha256')
    .update(String(model))
    .update('\0')
    .update(JSON.stringify(tools || []))
    .update('\0')
    .update(messages[index].content)
    .digest('hex')
}

/**
 * Tracks which cached prefixes are alive in this process. `prepare` returns
 * the messages to send and, when the prefix is cold or ageing, starts one
 * background `warmUp({ model, tools, messages })` call for it.
 */
export function createPromptCache({ now = () => Date.now(), usableMs = PROMPT_CACHE_USABLE_MS, refreshMs = PROMPT_CACHE_REFRESH_MS } = {}) {
  const writes = new Map()
  const pending = new Set()

  function startWarmUp(key, { model, tools, messages }, warmUp) {
    if (pending.has(key) || typeof warmUp !== 'function') return
    pending.add(key)
    const index = firstSystemIndex(messages)
    const startedAt = now()
    const warmMessages = withPromptCacheBreakpoint([messages[index], { role: 'user', content: '.' }], model)
    Promise.resolve()
      .then(() => warmUp({ model, tools, messages: warmMessages }))
      .then(() => { writes.set(key, startedAt) })
      .catch(() => {})
      .finally(() => { pending.delete(key) })
  }

  return {
    prepare({ model, tools, messages, warmUp }) {
      const folded = foldLaterSystemMessages(messages, model)
      // Em's turns always send tools; a tool-less call is a one-off (meet-greet) that a warm-up would not repay.
      if (!supportsExplicitPromptCache(model) || !tools?.length) return folded
      const key = promptCacheKey({ model, tools, messages: folded })
      if (!key) return folded
      const writtenAt = writes.get(key)
      const age = writtenAt == null ? Infinity : now() - writtenAt
      if (age >= refreshMs) startWarmUp(key, { model, tools, messages: folded }, warmUp)
      return age < usableMs ? withPromptCacheBreakpoint(folded, model) : folded
    },
    /** How many cached prefixes this process believes are alive (tests, diagnostics). */
    warmCount() {
      let count = 0
      for (const writtenAt of writes.values()) if (now() - writtenAt < usableMs) count += 1
      return count
    },
  }
}
