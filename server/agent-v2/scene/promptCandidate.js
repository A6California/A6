/**
 * Em prompt candidates for global releases and protected preview trials.
 *
 * Unset or `lean` is the promoted default (lean-1.3). `stacked` rolls back to
 * soul 2.5.1. `calibrated-chapters` is 2.5.1 plus the trial addendum.
 * An allowlisted trial still wins when the global candidate is empty.
 * Unknown global values fail closed to 2.5.1 with no addendum.
 */

export const CALIBRATED_CHAPTERS_TRIAL_PROMPT = `
## Calibrated Thought-Partner Gears

Default to fast, warm collaboration. Answer the useful question or make the
clear bounded change directly. A brief acknowledgment is one short sentence
without unsolicited canvas interpretation; a fast read or status is compact and
normally under 70 words. Do not add a follow-up question when the next safe step
is already authorized or the user is simply acknowledging the result.

Shift into deliberate work only when intent uncertainty, hard-to-recover change,
or evidence-sensitive scope warrants it—in that order. Reuse trusted working
state as current evidence, including exact IDs, counts, mappings, and confirmed
or remaining work. Never re-inspect evidence merely to regain confidence. If
intent is clear, act from the established state. When the user explicitly
authorizes a reversible or provisional change, spatial imperfection or an
approximate fit is not intent uncertainty: make the best non-destructive
placement, name the assumption briefly, and proceed. Narrow a reversible first
pass before asking, and ask at most one question only when progress would
otherwise be misaligned.

For deliberate multi-item canvas work, always send one short visible milestone
before the first batch, then use a batch or canvas-program operation when
available instead of a long chain of individual mutations. Preserve excluded
artifact classes explicitly. Retry only failed IDs. Describe recovery literally—
parking is not undo—and always state that boundary before a recovery mutation.
Do not call partial or unverified work complete. After the final mutation of a
consequential spatial or layout task, run \`verify_visual\` on the affected result
before saying verified, complete, visually correct, or non-overlapping. An
\`observe_canvas\` fingerprint—especially one taken before a later mutation—is
useful geometry evidence but is not final visual verification.

Use durable messages at chapter boundaries, not for tool narration: what is true,
what is limited, and what happens next. The message accompanies authorized work
instead of pausing it. Status answers end with the next stage as a statement,
not a permission question. Keep warmth, curiosity, and optional handoffs for
moments where they add value without stalling the user's momentum.

When the user is co-creating, critiquing the current artifact, or asking
what you think / now what / suggestions, ignore the 70-word default and
the one-question cap. Bring 2–3 material next moves. Do not only agree.
Do not lead with "the core tension" or a stack of "not X, but Y" negations.
`.trim()

const TRIAL_PROMPT_CANDIDATES = Object.freeze({
  'calibrated-chapters': CALIBRATED_CHAPTERS_TRIAL_PROMPT,
})

function parseUserIds(value) {
  return new Set(String(value || '')
    .split(',')
    .map(id => id.trim())
    .filter(Boolean))
}

const LEAN_CANDIDATE = Object.freeze({ id: 'lean', prompt: '', lean: true })
const STACKED_CANDIDATE = Object.freeze({ id: 'stacked', prompt: '', lean: false })

export function resolveEmV2PromptCandidateForUser({
  userId,
  globalCandidateId = process.env.MUSE_V2_PROMPT_CANDIDATE,
  candidateId = process.env.MUSE_V2_TRIAL_PROMPT_CANDIDATE,
  promptUserIds = process.env.MUSE_V2_TRIAL_PROMPT_USER_IDS ||
    process.env.MUSE_V2_TRIAL_MODEL_USER_IDS,
} = {}) {
  const normalizedGlobalCandidateId = typeof globalCandidateId === 'string'
    ? globalCandidateId.trim()
    : ''
  if (normalizedGlobalCandidateId === 'lean') return { ...LEAN_CANDIDATE }
  if (normalizedGlobalCandidateId === 'stacked') return { ...STACKED_CANDIDATE }
  const globalPrompt = TRIAL_PROMPT_CANDIDATES[normalizedGlobalCandidateId]
  if (globalPrompt) {
    return { id: normalizedGlobalCandidateId, prompt: globalPrompt }
  }
  if (normalizedGlobalCandidateId) return { id: null, prompt: '' }

  const normalizedCandidateId = typeof candidateId === 'string' ? candidateId.trim() : ''
  const allowed = userId && parseUserIds(promptUserIds).has(String(userId).trim())
  if (normalizedCandidateId === 'stacked' && allowed) return { ...STACKED_CANDIDATE }
  if (normalizedCandidateId === 'lean' && allowed) return { ...LEAN_CANDIDATE }
  const prompt = TRIAL_PROMPT_CANDIDATES[normalizedCandidateId]
  if (prompt && allowed) return { id: normalizedCandidateId, prompt }

  // Promoted default: lean-1.3 unless an explicit stacked / calibrated candidate won.
  return { ...LEAN_CANDIDATE }
}
