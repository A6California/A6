import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUp, AudioLines, Square, X } from 'lucide-react'
import { useCanvasStore } from '../canvas-engine/core/store.js'
import { pinDisplayLabel } from '../canvas-engine/comments/commentPinsStore.js'
import { useTextDictationTarget } from '../dictation/targets.js'
import { readComposerDraft, writeComposerDraft } from '../services/emComposerDraft.js'
import { isBlankMessage } from '../../shared/museMessage.js'
import { EmSelectionHint } from './EmSelectionHint.jsx'
import { quoteMessage } from '../services/emQuote.js'

export const DRAFT_DEBOUNCE_MS = 250

/**
 * Coalesces per-keystroke draft writes to localStorage while flushing
 * synchronously on submit, thread switch, unmount, and pagehide.
 */
export function createDebouncedDraftWriter(options = {}) {
  const write = options.write || writeComposerDraft
  const delayMs = options.delayMs ?? DRAFT_DEBOUNCE_MS
  let timer = null
  let pending = null

  function clearTimer() {
    if (timer == null) return
    clearTimeout(timer)
    timer = null
  }

  function flush() {
    clearTimer()
    if (!pending) return false
    const { thread, text } = pending
    pending = null
    write(thread, text)
    return true
  }

  function schedule(thread, text) {
    if (pending && pending.thread !== thread) flush()
    pending = { thread, text }
    clearTimer()
    timer = setTimeout(flush, delayMs)
  }

  function writeNow(thread, text) {
    if (pending && pending.thread !== thread) flush()
    clearTimer()
    pending = null
    write(thread, text)
  }

  return { schedule, writeNow, flush }
}

export function emComposerPlaceholder({ needsKey, threadPin, shapes, messageCount } = {}) {
  if (needsKey) return 'Connect Em to start'
  if (threadPin) {
    const label = pinDisplayLabel(threadPin, shapes)
    return label && label !== 'this spot' ? `Reply to comment on “${label}”…` : 'Reply to comment…'
  }
  return messageCount > 1 ? 'Talk with Em…' : 'Ask Em about the board…'
}

function resetTextareaHeight(textarea) {
  textarea.style.height = ''
  textarea.style.overflowY = 'hidden'
  textarea.scrollLeft = 0
}

function fitTextareaHeight(textarea, baseHeight, maxHeight) {
  if (textarea.clientWidth < 80) return
  textarea.style.height = 'auto'
  const scrollHeight = textarea.scrollHeight
  if (scrollHeight < baseHeight) {
    textarea.style.height = `${baseHeight}px`
    textarea.style.overflowY = 'hidden'
  } else if (scrollHeight > maxHeight) {
    textarea.style.height = `${maxHeight}px`
    textarea.style.overflowY = 'auto'
  } else {
    textarea.style.height = `${scrollHeight}px`
    textarea.style.overflowY = 'hidden'
  }
  textarea.style.overflowX = 'hidden'
  textarea.scrollLeft = 0
}

function handleComposerKeyDown(event, onSubmit) {
  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
    event.preventDefault()
    onSubmit()
  }
}

/** The passage picked with Reply: a quiet line above the text box, until sent or cleared. */
function EmComposerQuote({ quote, onClear }) {
  if (!quote) return null
  return (
    <div className="em-composer-quote" data-testid="em-composer-quote">
      <span className="em-composer-quote__text">{quote}</span>
      <button type="button" className="em-composer-quote__clear" data-testid="em-composer-quote-clear" aria-label="Remove quote" title="Remove quote" onClick={onClear}>
        <X size={12} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  )
}

function DockedComposerBody({
  inputRef,
  draft,
  onDraftChange,
  onSubmit,
  placeholder,
  needsKey,
  showStop,
  chatBusy,
  onStop,
  voiceActive,
  onToggleVoice,
  quote,
  onClearQuote,
}) {
  return (
    <div className="agent-input-card__body">
      <div className="agent-input-card__textarea">
        <EmComposerQuote quote={quote} onClear={onClearQuote} />
        <textarea
          ref={inputRef}
          data-testid="em-input"
          aria-label="Message Em"
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onKeyDown={(e) => handleComposerKeyDown(e, onSubmit)}
          placeholder={placeholder}
          rows={1}
          disabled={needsKey}
        />
      </div>
      <EmSelectionHint />
      <div className="agent-input-card__footer">
        {onToggleVoice && (
          <button
            type="button"
            className={`agent-input-card__voice${voiceActive ? ' agent-input-card__voice--live' : ''}`}
            data-testid="em-voice-composer-button"
            aria-pressed={Boolean(voiceActive)}
            aria-label={voiceActive ? 'End voice conversation' : 'Talk with Em'}
            title={voiceActive ? 'End voice conversation (⇧⌘E)' : 'Talk with Em (⇧⌘E)'}
            onClick={onToggleVoice}
          >
            <AudioLines size={15} strokeWidth={1.75} />
          </button>
        )}
        {showStop ? (
          <button
            key="stop"
            type="button"
            className="agent-input-card__send agent-input-card__send--stop"
            data-testid="em-stop-button"
            onClick={onStop}
            aria-label="Stop Em"
          >
            <Square size={11} strokeWidth={2.5} fill="currentColor" />
          </button>
        ) : (
          // Separate keys: Stop and Send swap instantly instead of blending ink into yellow.
          <button
            key="send"
            type="submit"
            className="agent-input-card__send"
            data-testid="em-send-button"
            disabled={needsKey || isBlankMessage(draft)}
            aria-label={chatBusy ? 'Queue message' : 'Send'}
          >
            <ArrowUp size={14} strokeWidth={2} />
          </button>
        )}
      </div>
    </div>
  )
}

function OverlayComposerBody({ inputRef, draft, onDraftChange, onSubmit, placeholder, needsKey, showStop, chatBusy, onStop, quote, onClearQuote }) {
  return (
    <>
      <EmComposerQuote quote={quote} onClear={onClearQuote} />
      <textarea
        ref={inputRef}
        data-testid="em-input"
        aria-label="Message Em"
        value={draft}
        onChange={(e) => onDraftChange(e.target.value)}
        onKeyDown={(e) => handleComposerKeyDown(e, onSubmit)}
        placeholder={placeholder}
        rows={1}
        disabled={needsKey}
      />
      {showStop
        ? <button type="button" className="em-panel__send em-panel__send--stop" data-testid="em-stop-button" onClick={onStop}>Stop</button>
        : <button type="submit" className="em-panel__send" disabled={needsKey || isBlankMessage(draft)}>{chatBusy ? 'Queue' : 'Think'}</button>}
    </>
  )
}

export const EmComposer = memo(function EmComposer({
  inputRef,
  thread,
  docked,
  needsKey,
  anyBusy,
  chatBusy,
  threadPin,
  messageCount,
  panelWidth,
  open,
  onSend,
  onStop,
  voiceActive,
  onToggleVoice,
  quote = '',
  onClearQuote,
}) {
  const draftWriterRef = useRef(null)
  if (!draftWriterRef.current) draftWriterRef.current = createDebouncedDraftWriter()

  // Unsent text belongs to this conversation: it waits here while you visit
  // another board and comes back when you return (src/services/emComposerDraft.js).
  const [draft, setDraftState] = useState(() => readComposerDraft(thread))
  const [draftThread, setDraftThread] = useState(thread)
  if (draftThread !== thread) {
    draftWriterRef.current.flush()
    setDraftThread(thread)
    setDraftState(readComposerDraft(thread))
  }

  const setDraft = useCallback((text) => {
    setDraftState(text)
    draftWriterRef.current.schedule(thread, text)
  }, [thread])

  useEffect(() => {
    const flushDraft = () => draftWriterRef.current?.flush()
    window.addEventListener('pagehide', flushDraft)
    return () => {
      window.removeEventListener('pagehide', flushDraft)
      flushDraft()
    }
  }, [])

  // Dictated words land in this conversation's draft, never in another thread's, and never send themselves.
  useTextDictationTarget(inputRef, setDraft, { id: `em:${thread}`, label: 'Em' })

  useEffect(() => {
    const textarea = inputRef.current
    if (!textarea) return undefined
    if (!open) {
      resetTextareaHeight(textarea)
      return undefined
    }
    const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 22
    const adjustHeight = () => fitTextareaHeight(textarea, Math.round(lineHeight * 1.5), lineHeight * 8)
    adjustHeight()
    textarea.addEventListener('input', adjustHeight)
    return () => textarea.removeEventListener('input', adjustHeight)
  }, [open, draft, panelWidth, inputRef])

  function submitDraft() {
    const text = draft.trim()
    if (isBlankMessage(text)) return
    if (onSend(quote ? quoteMessage(quote, text) : text) === false) return
    if (quote) onClearQuote?.()
    setDraftState('')
    draftWriterRef.current.writeNow(thread, '')
  }

  const placeholder = quote && !needsKey ? 'Ask about this…' : emComposerPlaceholder({
    needsKey,
    threadPin,
    shapes: threadPin ? useCanvasStore.getState().shapes : undefined,
    messageCount,
  })
  const showStop = anyBusy && isBlankMessage(draft)
  const Body = docked ? DockedComposerBody : OverlayComposerBody

  return (
    <form
      className={[
        docked ? 'agent-input-card' : 'em-panel__composer',
        threadPin && 'is-comment-thread',
      ].filter(Boolean).join(' ')}
      onSubmit={(e) => { e.preventDefault(); submitDraft() }}
    >
      <Body
        inputRef={inputRef}
        draft={draft}
        onDraftChange={setDraft}
        onSubmit={submitDraft}
        placeholder={placeholder}
        needsKey={needsKey}
        showStop={showStop}
        chatBusy={chatBusy}
        onStop={onStop}
        voiceActive={voiceActive}
        onToggleVoice={onToggleVoice}
        quote={quote}
        onClearQuote={onClearQuote}
      />
    </form>
  )
})
