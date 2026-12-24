import { useEffect, useState } from 'react'
import { useEditorState } from '@tiptap/react'
import { formatMegabytes } from '../dictation/api.js'
import { cancelDownload, dictationAvailable, dismiss, download, useDictation, useDictationStatus } from '../dictation/controller.js'
import { onTargetChange, ops } from '../dictation/targets.js'
import './dictation-pill.css'

const keepFocus = (event) => event.preventDefault()

function Level({ level }) {
  const bars = [0.35, 0.7, 1, 0.7, 0.35]
  const loud = Math.min(1, Math.sqrt(level) * 3)
  return (
    <span className="dictation-pill__level" aria-hidden="true">
      {bars.map((weight, i) => (
        <span key={i} style={{ transform: `scaleY(${Math.max(0.3, loud * weight)})` }} />
      ))}
    </span>
  )
}

function Pill({ testid, tone, role = 'status', children }) {
  return (
    <div className={`dictation-pill${tone ? ` dictation-pill--${tone}` : ''}`} role={role} data-testid={testid}>
      {children}
    </div>
  )
}

function Link({ testid, onClick, children }) {
  return (
    <button type="button" className="dictation-pill__link" data-testid={testid} onMouseDown={keepFocus} onClick={onClick}>
      {children}
    </button>
  )
}

function Consent({ status }) {
  const total = status?.model?.totalBytes
  return (
    <>
      <Pill testid="dictation-pill-consent"><span className="dictation-pill__label">Dictation</span></Pill>
      <div className="dictation-pill__card" role="dialog" aria-label="Turn on dictation" data-testid="dictation-consent">
        <div className="dictation-pill__title">Dictate into A6</div>
        <p className="dictation-pill__text">
          A6 turns speech into text on this Mac. It needs a one-time {formatMegabytes(total)} speech
          model from {status?.model?.source || 'Hugging Face'}. Your voice never leaves this Mac.
        </p>
        <div className="dictation-pill__actions">
          <button type="button" className="dictation-pill__btn dictation-pill__btn--primary" data-testid="dictation-download"
            onMouseDown={keepFocus} onClick={download}>
            Download {formatMegabytes(total)}
          </button>
          <button type="button" className="dictation-pill__btn" onMouseDown={keepFocus} onClick={dismiss}>Not now</button>
        </div>
      </div>
    </>
  )
}

function Downloading({ status }) {
  const model = status?.model || {}
  const pct = model.totalBytes ? Math.floor((model.receivedBytes / model.totalBytes) * 100) : 0
  return (
    <Pill testid="dictation-downloading">
      <span className="dictation-pill__label">Downloading speech model · {pct}%</span>
      <span className="dictation-pill__track"><span style={{ width: `${pct}%` }} /></span>
      <span className="dictation-pill__meta">{formatMegabytes(model.receivedBytes)} of {formatMegabytes(model.totalBytes)}</span>
      <Link onClick={cancelDownload}>Cancel</Link>
    </Pill>
  )
}

function DonePill({ last, onToggle }) {
  if (!last) return null
  const cleaned = last.showing === 'cleaned'
  return (
    <Pill testid="dictation-done">
      <span className="dictation-pill__label">{cleaned ? (last.via === 'em' ? 'Tidied by Em' : 'Tidied') : 'Showing what you said'}</span>
      <span className="dictation-pill__sep" aria-hidden="true" />
      <Link testid="dictation-original" onClick={onToggle}>{cleaned ? 'Show original' : 'Use tidied'}</Link>
      {cleaned && <kbd className="dictation-pill__kbd">⌘Z</kbd>}
    </Pill>
  )
}

function DoneEditor({ target }) {
  const last = useEditorState({ editor: target.editor, selector: () => ops(target).last(target) })
  return <DonePill last={last} onToggle={() => ops(target).toggle(target)} />
}

function DoneText({ target }) {
  const [, setRev] = useState(0)
  useEffect(() => {
    const bump = () => setRev((n) => n + 1)
    const offTarget = onTargetChange(target, bump)
    const el = target.getElement()
    const form = el?.form
    el?.addEventListener('input', bump)
    form?.addEventListener('reset', bump)
    return () => {
      offTarget()
      el?.removeEventListener('input', bump)
      form?.removeEventListener('reset', bump)
    }
  }, [target])
  return <DonePill last={ops(target).last(target)} onToggle={() => { ops(target).toggle(target); setRev((n) => n + 1) }} />
}

function Stream({ live }) {
  if (!live?.text && !live?.partial) return null
  return (
    <span className="dictation-pill__stream" data-testid="dictation-stream">
      <span>
        {live.text}
        {live.partial && <span className="dictation-pill__partial">{live.text ? ` ${live.partial}` : live.partial}</span>}
      </span>
    </span>
  )
}

function ListeningPill({ state }) {
  const { phase, target, level, live, hold } = state
  const showStream = target?.kind === 'text' && (live?.text || live?.partial)
  return (
    <Pill testid="dictation-listening">
      <span className="dictation-pill__dot" aria-hidden="true" />
      <span className="dictation-pill__label">{phase === 'starting' ? 'Starting the mic…' : 'Listening'}</span>
      {phase === 'listening' && <Level level={level} />}
      {target && <><span className="dictation-pill__sep" aria-hidden="true" /><span className="dictation-pill__meta" data-testid="dictation-target">into {target.label}</span></>}
      {showStream && <><span className="dictation-pill__sep" aria-hidden="true" /><Stream live={live} /></>}
      {hold
        ? <span className="dictation-pill__meta">· let go of Right ⌥</span>
        : <kbd className="dictation-pill__kbd" title="Press Esc to stop">esc</kbd>}
    </Pill>
  )
}

function PillFor({ state }) {
  const { phase } = state
  if (phase === 'consent') return <Consent status={state.status} />
  if (phase === 'downloading') return <Downloading status={state.status} />
  if (phase === 'starting' || phase === 'listening') return <ListeningPill state={state} />
  if (phase === 'finishing') {
    return (
      <Pill testid="dictation-finishing">
        <span className="dictation-pill__spinner" aria-hidden="true" />
        <span className="dictation-pill__label">Tidying up…</span>
      </Pill>
    )
  }
  if (phase === 'error') {
    return (
      <>
        <Pill tone="error"><span className="dictation-pill__label">Dictation stopped</span></Pill>
        <div className="dictation-pill__card" role="alert" data-testid="dictation-error">
          <p className="dictation-pill__text">{state.error}</p>
          <div className="dictation-pill__actions">
            <button type="button" className="dictation-pill__btn" onMouseDown={keepFocus} onClick={dismiss}>Dismiss</button>
          </div>
        </div>
      </>
    )
  }
  if (phase === 'rescue') return <Rescue text={state.rescued} />
  if (state.notice) {
    return (
      <Pill testid="dictation-notice">
        <span className="dictation-pill__meta" title={state.notice}>{state.notice}</span>
        <Link onClick={dismiss}>OK</Link>
      </Pill>
    )
  }
  const last = state.last
  if (!last) return null
  return last.kind === 'editor' ? <DoneEditor target={last} /> : <DoneText target={last} />
}

function Rescue({ text }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true) } catch { setCopied(false) }
  }
  return (
    <>
      <Pill><span className="dictation-pill__label">Words kept</span></Pill>
      <div className="dictation-pill__card" role="alert" data-testid="dictation-rescue">
        <div className="dictation-pill__title">The place you were dictating into closed</div>
        <p className="dictation-pill__text dictation-pill__quote">{text}</p>
        <div className="dictation-pill__actions">
          <button type="button" className="dictation-pill__btn dictation-pill__btn--primary" onMouseDown={keepFocus} onClick={copy}>
            {copied ? 'Copied' : 'Copy text'}
          </button>
          <button type="button" className="dictation-pill__btn" onMouseDown={keepFocus} onClick={dismiss}>Dismiss</button>
        </div>
      </div>
    </>
  )
}

function isDismissible(state) {
  return state.phase === 'consent' || state.phase === 'error' || state.phase === 'rescue'
}

function useDismissOnEscape(available, dismissible) {
  useEffect(() => {
    if (!available || !dismissible) return undefined
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      dismiss()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [available, dismissible])
}

/**
 * Dictation's status, centered in the top bar: consent, download, listening
 * (and where to), tidying, errors, and Show original. It floats over the
 * app, so nothing in the surface you dictate into moves while you speak.
 */
export function DictationPill() {
  useDictationStatus()
  const state = useDictation()
  const available = dictationAvailable(state)
  useDismissOnEscape(available, isDismissible(state))
  if (!available) return null
  return (
    <div className="dictation-pill-anchor" data-testid="dictation-pill">
      <PillFor state={state} />
    </div>
  )
}
