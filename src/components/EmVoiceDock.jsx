import { useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  AudioLines,
  Captions,
  ChevronDown,
  ChevronUp,
  Copy,
  Check,
  Eye,
  EyeOff,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  NotebookPen,
  PhoneOff,
  X,
} from 'lucide-react'
import { formatApproxUsd, formatCallDuration } from '../../shared/voiceCost.js'
import { useAdminDev } from '../services/adminDev.js'
import { Tooltip } from './ui/Tooltip.jsx'
import {
  answerPendingVoiceApproval,
  dismissEchoWarning,
  dismissVoiceError,
  dismissVoiceSummary,
  markVoiceSummarySaved,
  openVoiceSettings,
  stopEmVoice,
  stopVoiceBoardWork,
  toggleEmVoice,
  toggleVoiceCameraFollow,
  toggleVoiceCaptions,
  toggleVoiceMute,
  useEmVoice,
} from '../services/emVoiceSession.js'
import { addToNotes } from '../services/notesPane.js'
import './em-voice.css'

const WAVE_WEIGHTS = [0.4, 0.72, 1, 0.72, 0.4]

function isVoiceLivePhase(phase) {
  return phase !== 'idle' && phase !== 'error'
}

function voiceStatusLabel({ phase, muted, idlePaused }) {
  if (phase === 'connecting') return 'Connecting…'
  if (idlePaused) return 'Paused (idle)'
  if (muted) return 'Muted'
  if (phase === 'speaking') return 'Em speaking'
  if (phase === 'thinking') return 'Thinking…'
  return 'Listening'
}

function VoiceWave({ level }) {
  const scaled = Math.min(1, Math.sqrt(Math.max(0, level || 0)) * 1.45)
  return (
    <span className="em-voice-wave" aria-hidden="true">
      {WAVE_WEIGHTS.map((weight, idx) => (
        <span key={idx} style={{ transform: `scaleY(${Math.max(0.24, scaled * weight)})` }} />
      ))}
    </span>
  )
}

function VoiceWaveLive() {
  const level = useEmVoice((s) => (s.phase === 'speaking' ? s.emLevel : (s.muted ? 0 : s.userLevel)))
  return <VoiceWave level={level} />
}

function copyText(text, onDone) {
  if (!text) return
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(() => onDone?.()).catch(() => {})
  }
}

function VoiceErrorView({ error, errorCode, onOpenSettings }) {
  const needsKey = errorCode === 'voice_needs_openai_key' || errorCode === 'voice_unauthorized'
  const needsBeta = errorCode === 'voice_disabled'
  return (
    <>
      <div className="em-voice-card" role="alert" data-testid="em-voice-error-card">
        <p className="em-voice-card__text">{error}</p>
        <div className="em-voice-card__actions">
          {needsKey && (
            <button
              type="button"
              className="em-voice-btn em-voice-btn--inverse"
              onClick={() => {
                dismissVoiceError()
                ;(onOpenSettings || openVoiceSettings)('em.openaiKey')
              }}
            >
              Open Em Settings
            </button>
          )}
          {needsBeta && (
            <button
              type="button"
              className="em-voice-btn em-voice-btn--inverse"
              onClick={() => {
                dismissVoiceError()
                ;(onOpenSettings || openVoiceSettings)('experimental.voiceMode')
              }}
            >
              Open Beta features
            </button>
          )}
          <button type="button" className="em-voice-btn" onClick={dismissVoiceError}>Dismiss</button>
        </div>
      </div>
      <div className="em-voice-pill em-voice-pill--error" data-testid="em-voice-error-pill">
        <span className="em-voice-pill__label">Voice unavailable</span>
        <button type="button" className="em-voice-icon-btn" aria-label="Dismiss voice error" onClick={dismissVoiceError}>
          <X size={14} strokeWidth={1.8} />
        </button>
      </div>
    </>
  )
}

function VoiceApprovalCard({ approval }) {
  if (!approval) return null
  const boardName = approval.board?.title || approval.board?.id || ''
  return (
    <div className="em-voice-card" role="region" aria-label="Confirm board change" data-testid="em-voice-approval">
      {boardName && <span className="em-voice-card__eyebrow">{boardName}</span>}
      <p className="em-voice-card__text">{approval.description || 'Apply this change to the board?'}</p>
      <div className="em-voice-card__actions">
        <button
          type="button"
          className="em-voice-btn em-voice-btn--action"
          data-testid="em-voice-approve"
          onClick={() => answerPendingVoiceApproval(true)}
        >
          Apply
        </button>
        <button
          type="button"
          className="em-voice-btn"
          data-testid="em-voice-cancel-approval"
          onClick={() => answerPendingVoiceApproval(false)}
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

function VoiceHintCard({ echoWarning, sessionLimitWarning }) {
  if (!echoWarning && !sessionLimitWarning) return null
  return (
    <div className="em-voice-card em-voice-card--quiet" role="status" data-testid="em-voice-hint">
      {sessionLimitWarning && (
        <p className="em-voice-card__text">This call is nearing the 60-minute limit. End and restart whenever you’re ready.</p>
      )}
      {echoWarning && (
        <>
          <p className="em-voice-card__text">Hearing speaker echo — headphones or muting between thoughts can help.</p>
          <div className="em-voice-card__actions">
            <button type="button" className="em-voice-btn" onClick={dismissEchoWarning}>Got it</button>
          </div>
        </>
      )}
    </div>
  )
}

function VoiceSessionPeek({ turns, onCollapse }) {
  const scrollRef = useRef(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [turns.length])

  const formatted = turns.map((t) => `${t.role === 'user' ? 'You' : 'Em'}: ${t.text}`).join('\n')

  return (
    <div className="em-voice-peek" role="region" aria-label="This voice session" data-testid="em-voice-peek">
      <div className="em-voice-peek__head">
        <span className="em-voice-peek__title">This session</span>
        <div className="em-voice-peek__actions">
          <button
            type="button"
            className="em-voice-icon-btn"
            aria-label="Copy session transcript"
            onClick={() => copyText(formatted, () => {
              setCopied(true)
              setTimeout(() => setCopied(false), 1500)
            })}
          >
            {copied ? <Check size={13} strokeWidth={1.9} /> : <Copy size={13} strokeWidth={1.75} />}
          </button>
          <button
            type="button"
            className="em-voice-icon-btn"
            aria-label="Collapse transcript"
            data-testid="em-voice-peek-close"
            onClick={onCollapse}
          >
            <ChevronDown size={14} strokeWidth={1.8} />
          </button>
        </div>
      </div>
      <div ref={scrollRef} className="em-voice-peek__body">
        {turns.map((turn) => (
          <div key={turn.id} className="em-voice-peek__row">
            <span className="em-voice-caption__speaker">{turn.role === 'user' ? 'You' : 'Em'}</span>
            <span>{turn.text}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function VoiceCaptionCard({ caption, canExpand, onExpand }) {
  const ref = useRef(null)
  useEffect(() => {
    const el = ref.current
    if (el) el.scrollTop = el.scrollHeight
  }, [caption?.text])

  if (!caption?.text) return null
  return (
    <button
      ref={ref}
      type="button"
      className={`em-voice-caption${canExpand ? ' em-voice-caption--expandable' : ''}`}
      data-testid="em-voice-caption"
      title={canExpand ? 'Expand this session transcript' : undefined}
      onClick={canExpand ? onExpand : undefined}
    >
      <span className="em-voice-caption__speaker">{caption.role === 'user' ? 'You' : 'Em'}</span>
      <span className="em-voice-caption__text">{caption.text}</span>
      {canExpand && <ChevronUp size={12} strokeWidth={1.9} className="em-voice-caption__caret" aria-hidden="true" />}
    </button>
  )
}

function activeCaptionFor(voice) {
  if (voice.liveEmText) return { role: 'assistant', text: voice.liveEmText }
  if (voice.liveUserText) return { role: 'user', text: voice.liveUserText }
  return voice.lastCaption
}

function SummaryActions({ summary, canSaveHere, saving, copied, onSave, onCopy }) {
  return (
    <div className="em-voice-card__actions">
      {summary.surfaceId && (
        <button
          type="button"
          className={`em-voice-btn${summary.savedToNotes || !canSaveHere ? '' : ' em-voice-btn--action'}`}
          data-testid="em-voice-summary-save-notes"
          title={!canSaveHere ? 'Return to that board to save to Notes, or Copy' : undefined}
          disabled={saving || summary.savedToNotes || !canSaveHere}
          onClick={onSave}
        >
          <NotebookPen size={12} strokeWidth={1.8} aria-hidden="true" />
          <span>{summary.savedToNotes ? 'Saved to Notes' : (saving ? 'Saving…' : 'Save to Notes')}</span>
        </button>
      )}
      <button type="button" className="em-voice-btn" data-testid="em-voice-summary-copy" onClick={onCopy}>
        {copied ? 'Copied' : 'Copy'}
      </button>
      <button type="button" className="em-voice-btn" onClick={dismissVoiceSummary}>Dismiss</button>
    </div>
  )
}

function summaryHeaderLabel(summary) {
  const parts = [formatCallDuration(summary.durationSec), formatApproxUsd(summary.estimatedCostUsd)].filter(Boolean)
  return parts.length ? `Call summary · ${parts.join(' · ')}` : 'Call summary'
}

function VoiceSummaryCard({ summary, currentSurfaceId = '' }) {
  const [copied, setCopied] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  if (!summary) return null
  const canSaveHere = Boolean(summary.surfaceId && summary.surfaceId === currentSurfaceId)

  async function handleSaveToNotes() {
    if (!canSaveHere || !summary.markdown || saving || summary.savedToNotes) return
    setSaving(true)
    setSaveError('')
    try {
      const ok = await addToNotes(summary.surfaceId, summary.markdown)
      if (ok === true) markVoiceSummarySaved()
      else setSaveError('Could not save to Notes — use Copy instead.')
    } catch {
      setSaveError('Could not save to Notes — use Copy instead.')
    } finally {
      setSaving(false)
    }
  }

  const handleCopy = () => copyText(summary.markdown || summary.gist, () => {
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  })

  return (
    <div className="em-voice-card em-voice-summary" role="region" aria-label="Voice call summary" data-testid="em-voice-summary">
      <div className="em-voice-summary__head">
        <div className="em-voice-summary__title-group">
          <span className="em-voice-card__eyebrow">{summaryHeaderLabel(summary)}</span>
          {summary.status === 'ready' && <strong className="em-voice-summary__title">{summary.title}</strong>}
        </div>
        <button type="button" className="em-voice-icon-btn" aria-label="Dismiss call summary" data-testid="em-voice-summary-dismiss" onClick={dismissVoiceSummary}>
          <X size={14} strokeWidth={1.8} />
        </button>
      </div>
      {summary.disconnectError && (
        <p className="em-voice-card__text" role="alert" data-testid="em-voice-summary-error">
          Call ended unexpectedly: {summary.disconnectError}
        </p>
      )}
      {summary.status === 'loading' ? (
        <p className="em-voice-summary__loading">Wrapping up a short summary…</p>
      ) : (
        <>
          <ul className="em-voice-summary__list">
            {(summary.bullets || []).map((bullet, idx) => <li key={idx}>{bullet}</li>)}
          </ul>
          {saveError && <p className="em-voice-card__text" role="alert">{saveError}</p>}
          <SummaryActions summary={summary} canSaveHere={canSaveHere} saving={saving} copied={copied} onSave={handleSaveToNotes} onCopy={handleCopy} />
        </>
      )}
    </div>
  )
}

function VoiceIdleBoardWork({ boardWork }) {
  const activity = boardWork.activity || 'Working on the board…'
  return (
    <>
      <VoiceApprovalCard approval={boardWork.approval} />
      <div className="em-voice-pill em-voice-pill--thinking" data-testid="em-voice-background-work">
        <span className="em-voice-pill__status" role="status">
          <span className="em-voice-pill__dot" aria-hidden="true" />
          <span className="em-voice-pill__label">Working</span>
          <span className="em-voice-pill__activity" title={activity}>{activity}</span>
        </span>
        <span className="em-voice-pill__sep" aria-hidden="true" />
        <button
          type="button"
          className="em-voice-btn"
          data-testid="em-voice-background-stop"
          onClick={() => stopVoiceBoardWork()}
        >
          Stop
        </button>
      </div>
    </>
  )
}

function VoiceBoardControls({ cameraFollow, emOpen, setEmOpen }) {
  return (
    <>
      <Tooltip content={cameraFollow ? 'Em can zoom & focus with you' : 'Camera locked (click to let Em follow)'} side="top">
        <button
          type="button"
          className="em-voice-icon-btn"
          data-testid="em-voice-camera-follow"
          aria-pressed={cameraFollow}
          aria-label={cameraFollow ? 'Pause camera follow' : 'Allow camera follow'}
          onClick={toggleVoiceCameraFollow}
        >
          {cameraFollow ? <Eye size={15} strokeWidth={1.75} /> : <EyeOff size={15} strokeWidth={1.75} />}
        </button>
      </Tooltip>
      {setEmOpen && (
        <Tooltip content={emOpen ? 'Full canvas view' : 'Show Em chat'} shortcut="⌘/" side="top">
          <button
            type="button"
            className="em-voice-icon-btn"
            data-testid="em-voice-layout-toggle"
            aria-pressed={!emOpen}
            aria-label={emOpen ? 'Switch to full canvas view' : 'Show Em chat'}
            onClick={() => setEmOpen((open) => !open)}
          >
            {emOpen ? <Maximize2 size={14} strokeWidth={1.75} /> : <MessageSquare size={14} strokeWidth={1.75} />}
          </button>
        </Tooltip>
      )}
    </>
  )
}

function VoicePillControls({ onBoard, muted, cameraFollow, captionsOpen, emOpen, setEmOpen }) {
  return (
    <div className="em-voice-pill__controls">
      <Tooltip content={muted ? 'Unmute mic' : 'Mute mic'} shortcut="⇧⌘M" side="top">
        <button
          type="button"
          className="em-voice-icon-btn em-voice-icon-btn--warn"
          data-testid="em-voice-mute"
          aria-pressed={muted}
          aria-label={muted ? 'Unmute mic' : 'Mute mic'}
          onClick={toggleVoiceMute}
        >
          {muted ? <MicOff size={15} strokeWidth={1.75} /> : <Mic size={15} strokeWidth={1.75} />}
        </button>
      </Tooltip>
      {onBoard && <VoiceBoardControls cameraFollow={cameraFollow} emOpen={emOpen} setEmOpen={setEmOpen} />}
      <Tooltip content={captionsOpen ? 'Hide captions' : 'Show captions'} side="top">
        <button
          type="button"
          className="em-voice-icon-btn"
          data-testid="em-voice-captions-toggle"
          aria-pressed={captionsOpen}
          aria-label={captionsOpen ? 'Hide captions' : 'Show captions'}
          onClick={toggleVoiceCaptions}
        >
          <Captions size={15} strokeWidth={1.75} />
        </button>
      </Tooltip>
      <Tooltip content="End voice conversation" shortcut="⇧⌘E" side="top">
        <button
          type="button"
          className="em-voice-icon-btn em-voice-icon-btn--end"
          data-testid="em-voice-stop"
          aria-label="End voice conversation"
          onClick={() => stopEmVoice()}
        >
          <PhoneOff size={14} strokeWidth={1.75} />
        </button>
      </Tooltip>
    </div>
  )
}

/** Top-bar Talk button: starts Voice Em anywhere in A6 (Home Desk or any board). */
export function EmVoiceChromeButton({ surfaceId = '', canvasId = '', pathname = '/' }) {
  const phase = useEmVoice((s) => s.phase)
  const live = isVoiceLivePhase(phase)
  const label = live ? 'Live' : 'Talk'
  const tip = live ? 'End voice conversation' : 'Talk with Em'

  return (
    <Tooltip content={tip} shortcut="⇧⌘E" side="bottom">
      <button
        type="button"
        className={`app-chrome__pill${live ? ' app-chrome__pill--voice-live' : ''}`}
        data-testid="em-voice-toggle"
        aria-pressed={live}
        aria-label={tip}
        onClick={() => toggleEmVoice({ surfaceId: surfaceId || '', canvasId: canvasId || '', pathname })}
      >
        {live
          ? <span className="app-chrome__pill-dot" aria-hidden="true" />
          : <AudioLines size={14} strokeWidth={1.75} aria-hidden="true" />}
        <span>{label}</span>
      </button>
    </Tooltip>
  )
}

function VoiceAdminDebugBar({ voice }) {
  const shortModel = String(voice.model || 'voice').replace(/^gpt-realtime-?/, 'rt-')
  const turns = voice.sessionTurns?.length || 0
  const cost = Number.isFinite(voice.sessionCostUsd) ? voice.sessionCostUsd.toFixed(2) : '0.00'
  const work = voice.boardWork ? ` · work:${voice.boardWork.status || 'active'}` : ''
  return (
    <div className="em-voice-debug-bar" data-testid="em-voice-debug-bar">
      {`DEV · ${shortModel} · ${voice.phase} · ${turns}t · ~$${cost}${work}`}
    </div>
  )
}

function VoiceLiveDockView({ voice, dockClass, onBoard, emOpen, setEmOpen }) {
  const [peekOpen, setPeekOpen] = useState(false)
  const adminDev = useAdminDev(true)
  const activity = voice.toolActivity || voice.boardWork?.activity || ''
  const showCaptions = voice.captionsOpen && !voice.boardWork?.approval
  const hasHistory = voice.sessionTurns.length > 0

  useEffect(() => {
    if (!peekOpen) return undefined
    const onKey = (event) => {
      if (event.key === 'Escape') setPeekOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [peekOpen])

  return (
    <div className={dockClass} data-testid="em-voice-dock" data-drag-hole="em-voice">
      <VoiceHintCard echoWarning={voice.echoWarning} sessionLimitWarning={voice.sessionLimitWarning} />
      <VoiceApprovalCard approval={voice.boardWork?.approval} />
      {showCaptions && (
        peekOpen && hasHistory
          ? <VoiceSessionPeek turns={voice.sessionTurns} onCollapse={() => setPeekOpen(false)} />
          : <VoiceCaptionCard caption={activeCaptionFor(voice)} canExpand={hasHistory} onExpand={() => setPeekOpen(true)} />
      )}
      {adminDev.enabled && adminDev.flags?.voiceDebugBar && <VoiceAdminDebugBar voice={voice} />}
      <div className={`em-voice-pill em-voice-pill--${voice.phase}`} data-testid="em-voice-pill">
        <span className="em-voice-pill__status" role="status">
          <span className="em-voice-pill__dot" aria-hidden="true" />
          <span className="em-voice-pill__label">{voiceStatusLabel(voice)}</span>
          {activity && <span className="em-voice-pill__activity" title={activity}>{activity}</span>}
        </span>
        <VoiceWaveLive />
        <span className="em-voice-pill__sep" aria-hidden="true" />
        <VoicePillControls
          onBoard={onBoard}
          muted={voice.muted}
          cameraFollow={voice.cameraFollow}
          captionsOpen={voice.captionsOpen}
          emOpen={emOpen}
          setEmOpen={setEmOpen}
        />
      </div>
    </div>
  )
}

function selectDockVoice(s) {
  return {
    phase: s.phase,
    model: s.model,
    sessionCostUsd: s.sessionCostUsd,
    muted: s.muted,
    idlePaused: s.idlePaused,
    cameraFollow: s.cameraFollow,
    captionsOpen: s.captionsOpen,
    liveUserText: s.liveUserText,
    liveEmText: s.liveEmText,
    lastCaption: s.lastCaption,
    sessionTurns: s.sessionTurns,
    sessionLimitWarning: s.sessionLimitWarning,
    echoWarning: s.echoWarning,
    toolActivity: s.toolActivity,
    boardWork: s.boardWork,
    summary: s.summary,
    error: s.error,
    errorCode: s.errorCode,
  }
}

/** Floating Voice Em pill, live waveform, session peek, approvals, and call-end summary across A6. */
export function EmVoiceDock({ surfaceId = '', emOpen, setEmOpen, openSettings }) {
  const voice = useEmVoice(useShallow(selectDockVoice))
  const onBoard = Boolean(surfaceId)
  const dockClass = `em-voice-dock${onBoard && emOpen ? ' em-voice-dock--em-open' : ''}`

  if (voice.phase === 'idle') {
    if (!voice.summary && !voice.boardWork) return null
    return (
      <div className={dockClass} data-testid="em-voice-dock" data-drag-hole="em-voice">
        {voice.boardWork && <VoiceIdleBoardWork boardWork={voice.boardWork} />}
        {voice.summary && <VoiceSummaryCard summary={voice.summary} currentSurfaceId={surfaceId} />}
      </div>
    )
  }
  if (voice.phase === 'error') {
    return (
      <div className={dockClass} data-testid="em-voice-dock" data-drag-hole="em-voice">
        <VoiceErrorView error={voice.error} errorCode={voice.errorCode} onOpenSettings={openSettings} />
      </div>
    )
  }

  return <VoiceLiveDockView voice={voice} dockClass={dockClass} onBoard={onBoard} emOpen={emOpen} setEmOpen={setEmOpen} />
}
