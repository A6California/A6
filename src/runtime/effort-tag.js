/**
 * One-turn effort tags in a message to Em (`#high`, `#deep`, `#fast`).
 *
 * The person can drop `#high` (or `#deep`) anywhere in a message to run that
 * single turn on their Deep / high-effort model at high reasoning effort, or
 * `#fast` to keep a turn at low effort. The next turn returns to Auto.
 *
 * Tags inside fenced code blocks, inline code, URLs or words (`foo#high`,
 * `https://x.com#high`, `#high2`) are left alone.
 */

const CODE_SEGMENT = /```[\s\S]*?```|`[^`\n]*`/g
const TAG_RE = /(^|\s)#(high|deep|fast)(?=$|[\s.,!?;:)\]}"'”’])/gi

function tagFromPlainChunk(chunk) {
  let matched = null
  const cleaned = chunk.replace(TAG_RE, (whole, lead, word) => {
    const lower = word.toLowerCase()
    matched = {
      tag: `#${lower}`,
      override: lower === 'fast' ? 'low' : 'high',
      reasoningMode: lower === 'fast' ? 'fast' : 'deep_research',
    }
    return lead
  })
  return { matched, cleaned }
}

function tidyCleanedText(raw, cleaned) {
  const collapsed = cleaned
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .trim()
  // Never turn a tag-only message into an empty prompt.
  return collapsed || raw
}

/**
 * Extract a one-turn effort tag from `text` and return the cleaned prompt.
 * Returns `{ override: 'high' | 'low' | null, reasoningMode: 'deep_research' | 'fast' | null, tag: string | null, cleanedText: string }`.
 */
export function parseEffortTag(text) {
  if (typeof text !== 'string' || !text.includes('#')) {
    return { override: null, reasoningMode: null, tag: null, cleanedText: text }
  }
  let lastIndex = 0
  let out = ''
  let found = null
  for (const match of text.matchAll(CODE_SEGMENT)) {
    const plain = text.slice(lastIndex, match.index)
    const { matched, cleaned } = tagFromPlainChunk(plain)
    if (matched) found = matched
    out += cleaned + match[0]
    lastIndex = match.index + match[0].length
  }
  const tail = tagFromPlainChunk(text.slice(lastIndex))
  if (tail.matched) found = tail.matched
  out += tail.cleaned

  if (!found) return { override: null, reasoningMode: null, tag: null, cleanedText: text }
  return { ...found, cleanedText: tidyCleanedText(text, out) }
}

/** Apply a one-turn `#high` / `#fast` override on top of the loop's automatic reasoning mode. */
export function applyEffortOverride(loopReasoningMode, override) {
  if (override === 'high') return 'deep_research'
  if (override === 'low') return 'fast'
  return loopReasoningMode || 'fast'
}
