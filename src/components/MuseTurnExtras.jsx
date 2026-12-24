import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BookOpen, Check, CircleCheck, Copy, HandHeart, Heart, Lightbulb, PartyPopper, SmilePlus, StickyNote, ThumbsDown, ThumbsUp } from 'lucide-react'
import { formatTurnDuration } from '../services/museTraceSteps.js'
import { formatMessageMoment, formatMessageTime } from '../services/museMessageTime.js'
import { TRAY_REACTIONS, reactionLabel } from '../../shared/museReactions.js'
import { markdownToRichHtml } from '../canvas-engine/utils/realLists.js'

const REACTION_TRAY_CLEARANCE_PX = 48

/** One ink glyph per reaction, in the same line style as Copy. */
const GLYPHS = {
  up: ThumbsUp,
  down: ThumbsDown,
  heart: Heart,
  idea: Lightbulb,
  check: CircleCheck,
  celebrate: PartyPopper,
  thanks: HandHeart,
  done: CircleCheck,
}

export function ReactionGlyph({ id, size = 14, strokeWidth = 2.1 }) {
  const Icon = GLYPHS[id]
  if (!Icon) return null
  const circle = id === 'check' || id === 'done'
  return (
    <Icon
      size={size}
      strokeWidth={strokeWidth}
      className={`em-reaction-glyph${circle ? ' em-reaction-glyph--circle' : ''}`}
      aria-hidden="true"
    />
  )
}

/**
 * Live "· 42s" after the current trace line, as in hosted beta. Ticks on its
 * own so the rest of the panel does not re-render every second.
 */
export function EmElapsed({ startedAt }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!startedAt) return undefined
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [startedAt])
  const text = startedAt ? formatTurnDuration(now - startedAt) : ''
  if (!text) return null
  return <span className="em-traces__elapsed" data-testid="em-trace-elapsed">{`· ${text}`}</span>
}

export function buildReplyClipboardHtml(text, container = null) {
  const rendered = container?.querySelector?.('.chat-markdown')?.innerHTML?.trim()
  if (rendered) return rendered
  const plain = String(text || '').trim()
  return plain ? markdownToRichHtml(plain) : ''
}

async function writeRichClipboard(plain, html) {
  if (!html || typeof navigator === 'undefined') return false
  if (!navigator.clipboard?.write || typeof ClipboardItem !== 'function') return false
  try {
    const item = new ClipboardItem({
      'text/plain': new Blob([plain], { type: 'text/plain' }),
      'text/html': new Blob([html], { type: 'text/html' }),
    })
    await navigator.clipboard.write([item])
    return true
  } catch {
    return false
  }
}

export async function writeClipboardText(text, { html = '' } = {}) {
  if (await writeRichClipboard(text, html)) return true
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch { /* fall through */ }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  } catch {
    return false
  }
}

export function shouldFlipReactionTrayBelow(rowEl, threshold = REACTION_TRAY_CLEARANCE_PX) {
  if (!rowEl?.getBoundingClientRect) return false
  const scroller = rowEl.closest?.('.chat-messages, .em-panel__messages')
  if (!scroller?.getBoundingClientRect) return false
  return rowEl.getBoundingClientRect().top - scroller.getBoundingClientRect().top < threshold
}

/**
 * Copy for one message: copies Em replies as HTML + plain text and user
 * messages as plain text, then says "Copied" for a moment.
 */
function CopyButton({ text, label, rich = false }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef(null)
  const buttonRef = useRef(null)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const plain = String(text || '').trim()
  if (!plain) return null

  async function copy() {
    const messageEl = buttonRef.current?.closest?.('[data-testid="em-message-assistant"]') || null
    const html = rich ? buildReplyClipboardHtml(plain, messageEl) : ''
    const ok = await writeClipboardText(plain, { html })
    if (!ok) return
    setCopied(true)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(false), 1600)
  }

  return (
    <button
      ref={buttonRef}
      type="button"
      className={`em-reply-actions__button em-reply-actions__copy${copied ? ' is-copied' : ''}`}
      data-testid="em-copy-reply"
      onClick={copy}
      aria-label={copied ? 'Copied' : label}
      title={copied ? 'Copied' : label}
    >
      {copied ? <Check size={13} strokeWidth={1.75} aria-hidden="true" /> : <Copy size={13} strokeWidth={1.65} aria-hidden="true" />}
      {copied && <span className="em-reply-actions__label">Copied</span>}
    </button>
  )
}

/**
 * The reaction glyphs, floating above the row (or below when near the top edge
 * of the scroll area). Escape or a click outside the row closes it.
 */
function ReactionTray({ chosen, onPick, onClose, rowRef }) {
  const ref = useRef(null)
  const [below, setBelow] = useState(() => shouldFlipReactionTrayBelow(rowRef.current))
  useLayoutEffect(() => {
    setBelow(shouldFlipReactionTrayBelow(rowRef.current))
  }, [rowRef])
  useEffect(() => {
    ref.current?.querySelector('button')?.focus({ preventScroll: true })
    // Outside the whole row, so a click on React toggles instead of reopening.
    const onDown = (event) => { if (!rowRef.current?.contains(event.target)) onClose() }
    const onKey = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
      rowRef.current?.querySelector('[data-testid="em-react-open"]')?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [onClose, rowRef])
  return (
    <div
      className={below ? 'em-reaction-tray em-reaction-tray--below' : 'em-reaction-tray'}
      role="group"
      aria-label="React"
      data-testid="em-reaction-tray"
      ref={ref}
    >
      {TRAY_REACTIONS.map((r) => (
        <button
          key={r.id}
          type="button"
          className={`em-reaction-tray__glyph em-reaction-tray__glyph--${r.id}${chosen.has(r.id) ? ' is-on' : ''}`}
          data-testid={`em-react-${r.id}`}
          aria-pressed={chosen.has(r.id)}
          aria-label={r.label}
          title={r.label}
          onClick={() => onPick(r.id)}
        >
          <ReactionGlyph id={r.id} size={15} strokeWidth={2.1} />
        </button>
      ))}
    </div>
  )
}

/**
 * The quiet row under a message: React and Put on board (Em's replies only), Copy, and the
 * time. Hidden until the message is hovered or focused; always shown on touch.
 */
/** Put Em's reply on the board as a card at the middle of the view. */
function PutOnBoardButton({ text, onPut }) {
  const [placed, setPlaced] = useState(false)
  const timer = useRef(null)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return (
    <button
      type="button"
      className={`em-reply-actions__button em-reply-actions__button--board${placed ? ' is-copied' : ''}`}
      data-testid="em-put-on-board"
      aria-label={placed ? 'On the board' : 'Put on board'}
      title={placed ? 'On the board' : 'Put on board'}
      onClick={async () => {
        const ok = await onPut(text)
        if (!ok) return
        setPlaced(true)
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => setPlaced(false), 1600)
      }}
    >
      {placed ? <Check size={13} strokeWidth={1.75} aria-hidden="true" /> : <StickyNote size={13} strokeWidth={1.65} aria-hidden="true" />}
      {placed && <span className="em-reply-actions__label">On the board</span>}
    </button>
  )
}

function AddToNotesButton({ text, onAdd }) {
  const [added, setAdded] = useState(false)
  const timer = useRef(null)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return (
    <button
      type="button"
      className={`em-reply-actions__button em-reply-actions__button--notes${added ? ' is-copied' : ''}`}
      data-testid="em-add-to-notes"
      aria-label={added ? 'In the notes' : 'Add to notes'}
      title={added ? 'In the notes' : 'Add to notes'}
      onClick={async () => {
        const ok = await onAdd(text)
        if (!ok) return
        setAdded(true)
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => setAdded(false), 1600)
      }}
    >
      {added ? <Check size={13} strokeWidth={1.75} aria-hidden="true" /> : <BookOpen size={13} strokeWidth={1.65} aria-hidden="true" />}
      {added && <span className="em-reply-actions__label">In the notes</span>}
    </button>
  )
}

export function EmMessageActions({ message, onReact, onPutOnBoard, onAddToNotes }) {
  const [trayOpen, setTrayOpen] = useState(false)
  const rowRef = useRef(null)
  const em = message?.role === 'assistant'
  const at = Number(message?.at) || 0
  const chosen = new Set((message?.reactions || []).filter((r) => r.by === 'user').map((r) => r.id))
  if (!String(message?.content || '').trim()) return null
  return (
    <div className={`em-reply-actions${trayOpen ? ' is-open' : ''}`} data-testid="em-message-actions" ref={rowRef}>
      {em && onReact && (
        <button
          type="button"
          className="em-reply-actions__button"
          data-testid="em-react-open"
          aria-label="React"
          title="React"
          aria-expanded={trayOpen}
          onClick={() => setTrayOpen((v) => !v)}
        >
          <SmilePlus size={13} strokeWidth={1.65} aria-hidden="true" />
        </button>
      )}
      {em && onPutOnBoard && <PutOnBoardButton text={message.content} onPut={onPutOnBoard} />}
      {em && onAddToNotes && <AddToNotesButton text={message.content} onAdd={onAddToNotes} />}
      <CopyButton text={message.content} label={em ? 'Copy reply' : 'Copy message'} rich={em} />
      {at > 0 && (
        <time className="em-reply-actions__time" dateTime={new Date(at).toISOString()} title={formatMessageMoment(at)} data-testid="em-message-time">
          {formatMessageTime(at)}
        </time>
      )}
      {trayOpen && (
        <ReactionTray
          chosen={chosen}
          rowRef={rowRef}
          onClose={() => setTrayOpen(false)}
          onPick={(id) => {
            setTrayOpen(false)
            onReact(id, !chosen.has(id))
          }}
        />
      )}
    </div>
  )
}

/** Reactions already on a message, each in its own color, always visible. Yours toggle off on click. */
export function EmReactionPills({ reactions, onToggle }) {
  const list = Array.isArray(reactions) ? reactions : []
  if (!list.length) return null
  return (
    <div className="em-reactions" data-testid="em-reactions">
      {list.map((r) => {
        const mine = r.by === 'user'
        const label = mine ? `${reactionLabel(r.id)} (you). Click to remove` : `${reactionLabel(r.id)} (Em)`
        return (
          <button
            key={`${r.by}-${r.id}`}
            type="button"
            className={`em-reactions__pill em-reactions__pill--${r.id}${mine ? ' is-mine' : ''}`}
            data-testid={`em-reaction-${r.id}`}
            aria-label={label}
            title={label}
            disabled={!mine || !onToggle}
            onClick={() => onToggle?.(r.id, false)}
          >
            <ReactionGlyph id={r.id} size={13} strokeWidth={2.15} />
          </button>
        )
      })}
    </div>
  )
}

/** After 👎: one optional line on what missed. Send logs it; Skip closes. */
export function EmDownNote({ onSend, onSkip }) {
  const [text, setText] = useState('')
  const inputRef = useRef(null)
  useEffect(() => { inputRef.current?.focus({ preventScroll: true }) }, [])
  return (
    <form
      className="em-down-note"
      data-testid="em-down-note"
      onSubmit={(event) => {
        event.preventDefault()
        const note = text.trim()
        if (note) onSend(note)
        else onSkip()
      }}
    >
      <input
        ref={inputRef}
        className="em-down-note__input"
        data-testid="em-down-note-input"
        aria-label="What missed? (optional)"
        placeholder="What missed? (optional)"
        maxLength={500}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onSkip() } }}
      />
      <button type="submit" className="em-down-note__send" data-testid="em-down-note-send">{text.trim() ? 'Send' : 'Skip'}</button>
    </form>
  )
}
