/**
 * Single outbound egress boundary for A6's optional network channels.
 *
 * Nothing leaves this Mac unless the person switched that channel on in Settings:
 *   - 'diagnostics'  : Settings → Privacy and Feedback → Help improve A6
 *   - 'beta-trace'   : Settings → Privacy and Feedback → Beta tester mode
 *   - 'cloud-backup' : Settings → Backup → Connect
 *
 * Every optional sender passes through `egressFetch`, which enforces the
 * channel gate before any bytes are sent and notifies any optional `onEgress`
 * audit hook.
 */

export const EGRESS_KINDS = Object.freeze(['diagnostics', 'beta-trace', 'cloud-backup'])

export class EgressBlockedError extends Error {
  constructor(kind, reason) {
    super(`Outbound egress blocked (${kind}): ${reason}`)
    this.name = 'EgressBlockedError'
    this.code = 'EGRESS_BLOCKED'
    this.kind = kind
    this.reason = reason
  }
}

const GATE_REASON = Object.freeze({
  diagnostics: 'diagnostics sharing is off',
  'beta-trace': 'beta tester mode is off',
  'cloud-backup': 'cloud backup is not connected',
})

const KEY_LEAK_RE = /\b(?:sk|pk|rk|phc|phx|ghp|gho|ghs|ghu|github_pat|xox[abprs])[-_][A-Za-z0-9_-]{8,}/
const EMAIL_LEAK_RE = /[^\s@<>"'()]+@[^\s@<>"'()]+\.[a-z]{2,}/i

/**
 * Assert that an optional outbound channel is explicitly open before any
 * network request runs. Throws `EgressBlockedError` when closed.
 */
export function assertEgressAllowed(kind, { enabled = false, connected = false } = {}) {
  if (!EGRESS_KINDS.includes(kind)) {
    throw new EgressBlockedError(String(kind), 'unknown egress channel')
  }
  const open = kind === 'cloud-backup' ? connected === true : enabled === true
  if (!open) throw new EgressBlockedError(kind, GATE_REASON[kind])
  return true
}

function collectNeedleLeaks(text, label, needles, leaks) {
  for (const needle of needles) {
    if (needle && text.includes(needle)) leaks.push(label)
  }
}

/**
 * Check a serialized error report for private markers (vault path, home path,
 * API keys, emails, or board text). Returns `{ ok, leaks }`.
 */
export function checkRedactedErrorReport(report, { vaultRoot = '', home = '', secrets = [], emails = [], boardTexts = [] } = {}) {
  const text = typeof report === 'string' ? report : JSON.stringify(report ?? '')
  const leaks = []
  collectNeedleLeaks(text, 'vaultRoot', [vaultRoot], leaks)
  collectNeedleLeaks(text, 'home', [home], leaks)
  collectNeedleLeaks(text, 'secret', secrets, leaks)
  collectNeedleLeaks(text, 'email', emails, leaks)
  collectNeedleLeaks(text, 'boardText', boardTexts, leaks)
  if (KEY_LEAK_RE.test(text)) leaks.push('key-pattern')
  if (EMAIL_LEAK_RE.test(text)) leaks.push('email-pattern')
  return { ok: leaks.length === 0, leaks: [...new Set(leaks)] }
}

/**
 * Guarded fetch for A6's optional outbound senders.
 * Enforces the channel gate before calling `fetchImpl` and reports each allowed
 * outbound call to `opts.onEgress` when supplied.
 */
export async function egressFetch(kind, url, init = {}, opts = {}) {
  assertEgressAllowed(kind, opts)
  const fetchImpl = opts.fetchImpl || globalThis.fetch
  opts.onEgress?.({ kind, url: String(url), method: init?.method || 'GET', at: Date.now() })
  return fetchImpl(url, init)
}
