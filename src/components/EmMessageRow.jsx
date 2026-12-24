import { Fragment, memo, useId, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { ChatMessageBody } from './chatMessageBody.jsx'
import { EmMark } from './icons/EmMark.jsx'
import { EmInlineApproval } from './MuseTaskChecklist.jsx'
import { EmDownNote, EmElapsed, EmMessageActions, EmReactionPills } from './MuseTurnExtras.jsx'
import { putReplyOnBoard } from '../services/museLocalClient.js'
import {
  INTERRUPTED_LINE,
  formatTurnDuration,
  formatTurnModelMeta,
  liveTraceLines,
  missedEditsLine,
  replyText,
  traceSummary,
} from '../services/museTraceSteps.js'

export function messageTraces(msg) {
  if (msg?.traces?.length) return msg.traces
  return msg?.actions || []
}

export function isLiveMessageRow(msg, index, total, { liveRowIds, anyBusy, workDetached }) {
  if (liveRowIds.size > 0) return Boolean(msg._rowId && liveRowIds.has(msg._rowId))
  if (workDetached) return false
  return anyBusy && index === total - 1 && msg.role === 'assistant'
}

/**
 * Em's trace trail, as in hosted beta: while Em works, at most two live
 * lines; once the turn ends, one quiet line that opens the full list.
 * Until Em's first words, her flower fades softly on the current line: a
 * wordless sign she is with you (before any event it is the only thing shown).
 * After that a small dot pulses. The current line and the folded line carry
 * the turn's time.
 */
function EmLiveTraces({ traces, activity, waiting, startedAt }) {
  let lines = liveTraceLines(traces, activity)
  if (!lines.length && waiting) lines = [{ text: '', current: true }]
  if (!lines.length) return null
  return (
    <ul className="em-traces em-traces--live" data-testid="em-board-actions">
      {lines.map((line, idx) => (
        <li
          key={`${line.text}-${idx}`}
          className={line.current ? 'em-traces__live' : 'em-traces__prev'}
          data-testid="em-trace-live-line"
          aria-live={line.current && !line.text ? 'polite' : undefined}
          aria-label={line.text ? undefined : 'Em is thinking'}
        >
          {line.current && (waiting
            ? <span className="em-traces__em" data-testid="em-signal"><EmMark size={12} /></span>
            : <span className="em-traces__dot" aria-hidden="true" />)}
          {line.text && <span className="em-traces__text" aria-live={line.current ? 'polite' : undefined}>{line.text}</span>}
          {line.current && line.text && (
            <span aria-hidden="true" style={{ flexShrink: 0 }}>
              <EmElapsed startedAt={startedAt} />
            </span>
          )}
        </li>
      ))}
    </ul>
  )
}

function EmTraceExpandedList({ id, summary, missed, meta }) {
  return (
    <ol id={id} className="em-traces__list">
      {summary.rows.map((row, idx) => (
        <li key={`${row.text}-${idx}`} data-testid="em-trace-step">
          {row.text}
          {row.count > 1 && <span className="em-traces__repeat">×{row.count}</span>}
        </li>
      ))}
      {missed?.rows.map((row, idx) => (
        <li key={`missed-${idx}`} data-testid="em-trace-missed-step">{row}</li>
      ))}
      {meta && <li className="em-traces__model" data-testid="em-trace-model">{meta.full}</li>}
    </ol>
  )
}

function EmMissedDisclosure({ missed, expanded, onToggle, listId }) {
  if (!missed) return null
  if (!missed.rows.length) {
    return <p className="em-traces__missed" data-testid="em-trace-missed">{missed.label}</p>
  }
  return (
    <>
      <button
        type="button"
        className="em-traces__toggle"
        style={{ color: 'var(--text-secondary)' }}
        data-testid="em-trace-missed"
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={onToggle}
      >
        <ChevronRight size={12} strokeWidth={2} className="em-traces__chevron" aria-hidden="true" />
        <span className="em-traces__label">{missed.label}</span>
      </button>
      {expanded && (
        <ol id={listId} className="em-traces__list" data-testid="em-trace-missed-list">
          {missed.rows.map((row, idx) => (
            <li key={`missed-${idx}`} data-testid="em-trace-missed-step">{row}</li>
          ))}
        </ol>
      )}
    </>
  )
}

function EmDoneNoSteps({ missed, meta, duration, expanded, onToggle, listId }) {
  if (!missed && !meta?.highlight) return null
  const label = [meta?.compact, duration].filter(Boolean).join(' · ')
  return (
    <div className="em-traces em-traces--done" data-testid="em-board-actions">
      {meta?.highlight && <span className="em-traces__meta-only" data-testid="em-trace-model-badge">{label}</span>}
      <EmMissedDisclosure missed={missed} expanded={expanded} onToggle={onToggle} listId={listId} />
    </div>
  )
}

function EmDoneTraces({ traces, durationMs, boardCheck, model, effort, effortOverride }) {
  const [expanded, setExpanded] = useState(false)
  const listId = useId()
  const summary = traceSummary(traces)
  const missed = missedEditsLine(boardCheck)
  const meta = formatTurnModelMeta({ model, effort, effortOverride })
  const duration = formatTurnDuration(durationMs)
  const toggleExpanded = () => setExpanded((v) => !v)
  if (!summary) {
    return (
      <EmDoneNoSteps
        missed={missed}
        meta={meta}
        duration={duration}
        expanded={expanded}
        onToggle={toggleExpanded}
        listId={listId}
      />
    )
  }
  const missedLine = missed && (
    <p className="em-traces__missed" data-testid="em-trace-missed">
      {missed.label}
    </p>
  )
  return (
    <div className="em-traces em-traces--done" data-testid="em-board-actions">
      <button
        type="button"
        className="em-traces__toggle"
        data-testid="em-trace-toggle"
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={toggleExpanded}
      >
        <ChevronRight size={12} strokeWidth={2} className="em-traces__chevron" aria-hidden="true" />
        <span className="em-traces__label">{summary.label}</span>
        {summary.count > 1 && <span className="em-traces__count">{summary.count} steps</span>}
        {meta?.highlight && <span className="em-traces__count" data-testid="em-trace-model-badge">{meta.compact}</span>}
        {duration && <span className="em-traces__count" data-testid="em-trace-duration">{duration}</span>}
      </button>
      {expanded && <EmTraceExpandedList id={listId} summary={summary} missed={missed} meta={meta} />}
      {missedLine}
    </div>
  )
}

function EmTraces({ traces, activity, live, waiting, startedAt, durationMs, boardCheck, model, effort, effortOverride }) {
  if (live) return <EmLiveTraces traces={traces} activity={activity} waiting={waiting} startedAt={startedAt} />
  return <EmDoneTraces traces={traces} durationMs={durationMs} boardCheck={boardCheck} model={model} effort={effort} effortOverride={effortOverride} />
}

function EmMessageFooter({ msg, index, isLive, onReact, boardReady, addReplyToNotes, showDownNote, onSendDownNote, onSkipDownNote }) {
  const isAssistant = msg.role === 'assistant'
  const reactHandler = isAssistant ? (id, on) => onReact(index, id, on) : null
  return (
    <>
      <EmReactionPills reactions={msg.reactions} onToggle={reactHandler} />
      <div className="em-message-foot">
        {!isLive && (
          <EmMessageActions
            message={msg}
            onReact={reactHandler}
            onPutOnBoard={isAssistant && boardReady ? putReplyOnBoard : null}
            onAddToNotes={isAssistant ? addReplyToNotes : null}
          />
        )}
      </div>
      {showDownNote && (
        <EmDownNote onSend={(note) => onSendDownNote(index, note)} onSkip={onSkipDownNote} />
      )}
    </>
  )
}

export const EmMessageRow = memo(function EmMessageRow({
  msg,
  index,
  divider,
  docked,
  isLive,
  rowStartedAt,
  approval,
  onAnswer,
  onReact,
  boardReady,
  addReplyToNotes,
  showDownNote,
  onSendDownNote,
  onSkipDownNote,
}) {
  return (
    <Fragment>
      {divider && (
        <div className="em-day-divider" data-testid="em-day-divider" role="separator">{divider}</div>
      )}
      <div
        data-testid={`em-message-${msg.role}`}
        className={docked ? `chat-message ${msg.role}` : `em-bubble em-bubble--${msg.role}`}
      >
        <div className={docked ? 'chat-message-content' : undefined}>
          {msg.workLabel && (
            <p className="em-work-finished" data-testid="em-work-finished">{msg.workLabel}</p>
          )}
          <EmTraces
            traces={messageTraces(msg)}
            activity={msg.activity}
            live={isLive}
            waiting={!msg.content}
            startedAt={rowStartedAt}
            durationMs={msg.durationMs}
            boardCheck={msg.boardCheck}
            model={msg.model}
            effort={msg.effort}
            effortOverride={msg.effortOverride}
          />
          <ChatMessageBody docked={docked} role={msg.role} text={replyText(msg)} />
          {msg.interrupted && !isLive && (
            <p className="em-turn-interrupted" data-testid="em-turn-interrupted">{INTERRUPTED_LINE}</p>
          )}
          {approval && <EmInlineApproval approval={approval} onAnswer={onAnswer} />}
        </div>
        {/* Grounded reaction capsules sit directly on the message edge; quiet hover actions sit centered beneath. */}
        <EmMessageFooter
          msg={msg}
          index={index}
          isLive={isLive}
          onReact={onReact}
          boardReady={boardReady}
          addReplyToNotes={addReplyToNotes}
          showDownNote={showDownNote}
          onSendDownNote={onSendDownNote}
          onSkipDownNote={onSkipDownNote}
        />
      </div>
    </Fragment>
  )
})
