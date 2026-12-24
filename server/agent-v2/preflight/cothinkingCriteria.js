/**
 * Co-thinking labels shared by the private pilot (cothinkingExperiment.js)
 * and the live Jev preflight, so both read the same words.
 * Wording from the September 23 pilot. Changing it breaks comparison with
 * that run, so change it on purpose.
 */

export const COTHINKING_POSTURE = Object.freeze({
  orienting: 'Re-establishing context, purpose, or where the work stands; not yet opening many options.',
  exploring: 'Opening possibilities, uncertainty, connections, or inspiration without needing closure.',
  shaping: 'Organizing, drafting, refining, or testing a promising direction while keeping it revisable.',
  committing: 'Making or executing a decision, concrete edit, or agreed next action.',
  unclear: 'Insufficient or genuinely mixed evidence; do not force a stage.',
})

export const COTHINKING_MOVEMENT = Object.freeze({
  none: 'Acknowledgment, closure, or sharing without an invitation to move the work forward.',
  light: 'A brief reflection, check-in, single question, or gentle continuation is invited.',
  active: 'Substantive help is requested now, including exploration or discussion even when canvas edits are forbidden.',
})
