/**
 * Merge KV-backed conversation with the client-supplied window for persistence.
 *
 * The Em client intentionally sends only a recent slice of messages (token cap).
 * If we wrote that slice directly to KV, we would silently truncate longer history
 * already stored server-side. Prefer the longer branch when one history is a prefix
 * of the other; when histories diverge mid-stream (stale tab), prefer KV.
 *
 * @param {Array<{role: string, content?: string}>} [kvMessages]
 * @param {Array<{role: string, content?: string}>} [clientWindow]
 * @returns {Array<{role: string, content?: string}>}
 */
/**
 * Reconcile client-supplied chat history with KV surface conversation for agent
 * context and persistence. When the client window is empty, prefer KV recovery.
 */
export function reconcileClientChatHistory(clientWindow = [], kvMessages = []) {
  const c = Array.isArray(clientWindow) ? clientWindow : []
  const k = Array.isArray(kvMessages) ? kvMessages : []
  if (!c.length) return k.length ? k : c
  return mergeConversationForPersist(k, c)
}

/**
 * True when KV holds turns the client has not sent (stale tab / refresh before
 * local save). Used to emit conversation_sync over SSE.
 */
export function shouldEmitConversationSync(clientWindow = [], reconciled = []) {
  const c = Array.isArray(clientWindow) ? clientWindow : []
  const r = Array.isArray(reconciled) ? reconciled : []
  if (!r.length) return false
  if (!c.length) return true
  // The client sends a token-capped window (first message + recent tail), so
  // head/middle gaps vs KV are normal and mean nothing. The client is stale
  // only when it doesn't know the latest turn: its most recent message is not
  // the reconciled history's most recent message.
  return !messagesEqual(c[c.length - 1], r[r.length - 1])
}

export function mergeConversationForPersist(kvMessages = [], clientWindow = []) {
  const k = Array.isArray(kvMessages) ? kvMessages : []
  const c = Array.isArray(clientWindow) ? clientWindow : []
  if (!c.length) return k
  if (!k.length) return c

  const lcp = longestCommonPrefixLength(k, c)
  if (lcp === k.length && lcp === c.length) return k
  if (lcp === k.length) return c
  if (lcp === c.length) return k
  return k
}

/** The runtime's trailing stop marker saved in threads/*.jsonl (src/runtime/muse.js). */
const STOPPED_TAIL_RE = /\s*\(Stopped\.\)\s*$/

/**
 * Merge an existing KV conversation with an incoming save payload.
 * Concatenates divergent suffixes so concurrent tab saves do not drop turns,
 * without re-appending turns already saved after an older assistant mismatch.
 *
 * @param {Array<{role: string, content?: string}>} [existing]
 * @param {Array<{role: string, content?: string}>} [incoming]
 * @returns {Array<{role: string, content?: string}>}
 */
export function mergeConversationOnSave(existing = [], incoming = []) {
  const e = Array.isArray(existing) ? existing : []
  const i = Array.isArray(incoming) ? incoming : []
  if (!i.length) return e
  if (!e.length) return i

  const lcp = longestCommonPrefixLength(e, i)
  if (lcp === e.length && lcp === i.length) return e
  if (lcp === e.length) return [...e, ...i.slice(e.length)]
  if (lcp === i.length) return e

  const suffix = unseenIncomingSuffix(e, lcp, i)
  return suffix.length ? [...e, ...suffix] : e
}

function nextUserIndex(messages, from) {
  return messages.findIndex((msg, idx) => idx >= from && msg?.role === 'user')
}

function findMatchingMessage(messages, from, target) {
  return messages.findIndex((msg, idx) => idx >= from && messagesEqual(msg, target))
}

function unseenLeadingReply(existing, lcp, incoming) {
  const row = incoming[lcp]
  if (row?.role !== 'assistant' || existing[lcp]?.role !== 'user') return []
  return findMatchingMessage(existing, lcp, row) === -1 ? [row] : []
}

/**
 * Skip user turns in `incoming` (from `lcp` onward) that are already present in
 * `existing` after `lcp`, so an older assistant-row mismatch cannot cause later
 * turns to be re-appended on every subsequent save. When an interleaved user turn
 * saved before an earlier turn's reply arrived (`existing[lcp]` is `'user'` while
 * `incoming[lcp]` is `'assistant'`), keep that unseen reply at the end.
 */
function unseenIncomingSuffix(existing, lcp, incoming) {
  const leading = unseenLeadingReply(existing, lcp, incoming)
  let eIdx = lcp
  let iIdx = nextUserIndex(incoming, lcp)
  while (iIdx !== -1 && iIdx < incoming.length) {
    const matchAt = findMatchingMessage(existing, eIdx, incoming[iIdx])
    if (matchAt === -1) return [...leading, ...incoming.slice(iIdx)]
    const run = longestCommonPrefixLength(existing.slice(matchAt), incoming.slice(iIdx))
    eIdx = matchAt + run
    iIdx += run
    if (iIdx < incoming.length && incoming[iIdx]?.role !== 'user') {
      iIdx = nextUserIndex(incoming, iIdx)
    }
  }
  return leading
}

/**
 * @param {Array<{role: string, content?: string}>} a
 * @param {Array<{role: string, content?: string}>} b
 */
function longestCommonPrefixLength(a, b) {
  const n = Math.min(a.length, b.length)
  let i = 0
  while (i < n && messagesEqual(a[i], b[i])) i++
  return i
}

function normalizedContent(msg) {
  const text = msg?.content || ''
  return msg?.role === 'assistant' ? text.replace(STOPPED_TAIL_RE, '') : text
}

/**
 * @param {{role?: string, content?: string}} a
 * @param {{role?: string, content?: string}} b
 */
function messagesEqual(a, b) {
  return (
    a?.role === b?.role &&
    normalizedContent(a) === normalizedContent(b) &&
    (a?.kind || '') === (b?.kind || '') &&
    (a?.milestoneId || '') === (b?.milestoneId || '')
  )
}

/** Fields a saved row keeps when a client window (role + content only) rewrites it. */
// turnId: the turn that wrote Em's reply, so a 👎 on it finds its journal row and trace.
const ROW_EXTRAS = ['at', 'reactions', 'turnId']

/**
 * The client sends history as role + content. When a save rewrites rows the
 * store already holds, keep each row's time and reactions instead of
 * dropping them. Only rows that still match at the same index carry over.
 *
 * @param {Array<object>} [existing]
 * @param {Array<object>} [merged]
 * @returns {Array<object>}
 */
export function carryRowExtras(existing = [], merged = []) {
  const e = Array.isArray(existing) ? existing : []
  const m = Array.isArray(merged) ? merged : []
  if (!e.length) return m
  return m.map((row, index) => {
    const old = e[index]
    if (!old || row === old || !messagesEqual(old, row)) return row
    let out = row
    for (const key of ROW_EXTRAS) {
      if (old[key] != null && out[key] == null) out = { ...out, [key]: old[key] }
    }
    return out
  })
}

/**
 * Build the KV conversation array for one Em surface turn (user + assistant).
 * Shared by em-v2 success path and error-path persistence so the shape stays identical.
 *
 * When `milestones` is provided (A6-304 compound turns), persists ordered
 * durable chapter messages before the closing assistant reply so refresh
 * preserves milestone order. Fast conversational turns omit milestones and
 * keep the prior user + single-assistant shape.
 *
 * @param {Array<{role: string, content?: string, kind?: string}>} effectiveChatHistory
 * @param {string} userMessage
 * @param {string} [assistantContent]
 * @param {{ milestones?: Array<{id?: string, sequence?: number, text?: string, toolName?: string}> }} [options]
 * @returns {Array<{role: string, content: string, kind?: string, milestoneId?: string, sequence?: number}>}
 */
export function appendSurfaceTurn(effectiveChatHistory, userMessage, assistantContent = '', options = {}) {
  const milestones = Array.isArray(options?.milestones) ? options.milestones : []
  const chapterMessages = milestones
    .filter((m) => m && typeof m.text === 'string' && m.text.trim())
    .map((m, index) => ({
      role: 'assistant',
      content: m.text.trim(),
      kind: 'milestone',
      milestoneId: m.id || `ms-${index + 1}`,
      sequence: typeof m.sequence === 'number' ? m.sequence : index + 1,
      ...(m.toolName ? { toolName: m.toolName } : {}),
    }))

  return [
    ...(effectiveChatHistory || []),
    { role: 'user', content: userMessage },
    ...chapterMessages,
    { role: 'assistant', content: assistantContent || '' },
  ]
}

/**
 * Persist an automatic dependency-resume result without inventing a visible
 * human message. The resume instruction is runtime control state; the durable
 * active-task record remains the authority on later turns.
 */
export function appendAutomaticTaskResume(effectiveChatHistory, assistantContent = '', options = {}) {
  const milestones = Array.isArray(options?.milestones) ? options.milestones : []
  const chapterMessages = milestones
    .filter((m) => m && typeof m.text === 'string' && m.text.trim())
    .map((m, index) => ({
      role: 'assistant',
      content: m.text.trim(),
      kind: 'milestone',
      milestoneId: m.id || `ms-${index + 1}`,
      sequence: typeof m.sequence === 'number' ? m.sequence : index + 1,
      ...(m.toolName ? { toolName: m.toolName } : {}),
    }))
  return [
    ...(effectiveChatHistory || []),
    ...chapterMessages,
    { role: 'assistant', content: assistantContent || '', kind: 'task_resume' },
  ]
}

/**
 * Persist a request turn without ever treating automatic resume control text
 * as a human-authored message, including when resume validation was rejected.
 */
export function appendEmRequestTurn(effectiveChatHistory, userMessage, assistantContent = '', options = {}) {
  if (options?.taskResume === true) {
    return appendAutomaticTaskResume(effectiveChatHistory, assistantContent, options)
  }
  return appendSurfaceTurn(effectiveChatHistory, userMessage, assistantContent, options)
}

/**
 * Drop milestone/status chapter metadata before feeding history to the agent.
 * Keeps the fast conversational path free of mid-turn ping noise.
 *
 * @param {Array<{role?: string, kind?: string, content?: string}>} messages
 * @returns {Array<{role: string, content: string}>}
 */
export function filterMilestonesFromAgentHistory(messages = []) {
  return (Array.isArray(messages) ? messages : [])
    .filter((m) => m?.kind !== 'milestone' && m?.kind !== 'status')
    .map((m) => ({
      role: m.role,
      content: m.content || '',
    }))
}
