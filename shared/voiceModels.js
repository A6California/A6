/**
 * Pure OpenAI Realtime model and voice catalog constants (kernel layer).
 * Shared across settings UI, client session state, and the server runtime.
 */

export const DEFAULT_REALTIME_MODEL = 'gpt-realtime-2.1-mini'
export const REALTIME_MODEL_PREFERENCE = Object.freeze([
  'gpt-realtime-2.1-mini',
  'gpt-realtime-2.1',
  'gpt-realtime-1.5',
  'gpt-realtime',
])

export const REALTIME_MODEL_CHOICES = Object.freeze([
  { value: '', label: 'Automatic (Mini · ~$0.02–0.03/min)' },
  { value: 'gpt-realtime-2.1-mini', label: 'GPT-Realtime 2.1 Mini · Recommended' },
  { value: 'gpt-realtime-2.1', label: 'GPT-Realtime 2.1 · Flagship (~$0.06–0.08/min)' },
  { value: 'gpt-realtime-1.5', label: 'GPT-Realtime 1.5' },
  { value: 'gpt-realtime', label: 'GPT-Realtime (GA)' },
])

export const REALTIME_VOICES = Object.freeze([
  'marin',
  'cedar',
  'sage',
  'coral',
  'ballad',
  'verse',
  'ash',
  'alloy',
  'echo',
  'shimmer',
])

export const DEFAULT_REALTIME_VOICE = 'marin'
export const DEFAULT_TRANSCRIPTION_MODEL = 'gpt-4o-mini-transcribe'
export const DEFAULT_RETENTION_RATIO = 0.8

export const QUIET_VIEW_VOICE_TOOLS = Object.freeze([
  'focus_on_items',
  'adjust_view',
  'highlight_items',
  'tour_items',
  'set_canvas_layout',
  'go_to',
])
const QUIET_VIEW_VOICE_TOOL_SET = new Set(QUIET_VIEW_VOICE_TOOLS)

/** Shared follow-up speech policy used by both live voice sessions and offline/live evals. */
export function shouldRequestVoiceToolFollowUp(name, result, turnHadSpeech = false) {
  if (!result || result.ok === false || result.ambiguous) return true
  if (name === 'work_on_board') {
    if (/\blocked\b/i.test(String(result.summary || ''))) return true
    if (result.runningInBackground) {
      return !turnHadSpeech
    }
    return !(result.kind === 'quick_edit' && turnHadSpeech)
  }
  return !(QUIET_VIEW_VOICE_TOOL_SET.has(name) && turnHadSpeech)
}

/** Quiet sidebar eyebrow for a voice-delegated task persisted to the board thread. */
export function voiceWorkRecordLabel(kind = '') {
  if (kind === 'research') return 'From voice · Research'
  if (kind === 'build' || kind === 'quick_edit') return 'From voice · Board edit'
  return 'From voice'
}
