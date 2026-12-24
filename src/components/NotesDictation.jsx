import { Mic } from 'lucide-react'
import { dictationAvailable, toggle, useDictation } from '../dictation/controller.js'
import { targetById } from '../dictation/targets.js'

const MIC_LABEL = {
  idle: 'Dictate (click, or hold Right ⌥)',
  listening: 'Stop dictating',
  starting: 'Stop dictating',
  finishing: 'Finishing…',
  downloading: 'Downloading the speech model…',
}

/** The mic at the end of the notes toolbar. It dictates into this note; its status shows in the pill in the top bar. */
export function DictationMicButton({ targetId }) {
  const available = useDictation(dictationAvailable)
  const phase = useDictation((s) => s.phase)
  const mine = useDictation((s) => !s.target || s.target.id === targetId)
  if (!available || !targetId) return null
  const live = mine && (phase === 'listening' || phase === 'starting')
  const label = MIC_LABEL[phase] || MIC_LABEL.idle
  return (
    <div className="notes-pane__toolbar-group notes-pane__toolbar-group--end">
      <button type="button" className={`notes-pane__tool notes-pane__mic${live ? ' is-live' : ''}`}
        aria-label={label} title={label} aria-pressed={live} data-testid="notes-tool-mic" data-phase={phase}
        disabled={phase === 'finishing'}
        onMouseDown={(event) => event.preventDefault()} onClick={() => toggle(targetById(targetId))}>
        <Mic size={16} strokeWidth={1.8} aria-hidden="true" />
      </button>
    </div>
  )
}
