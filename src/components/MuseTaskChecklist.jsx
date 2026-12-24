import { useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Circle, CircleDot, CirclePause, LoaderCircle, X } from 'lucide-react'
import { activeStepIndex, describeApproval } from '../services/museTaskPlan.js'
import { arrivalLine, canDiscardArrival, isQueuedJobProgress, jobStepTag } from '../services/museJobDelivery.js'

function StepIcon({ status, active, running }) {
  if (status === 'done') return <Check size={12} strokeWidth={2.25} />
  if (running) return <LoaderCircle size={12} strokeWidth={2} className="em-task__spin" />
  if (status === 'skipped') return <ChevronRight size={12} strokeWidth={2} />
  if (status === 'blocked' || status === 'waiting') return <CirclePause size={12} strokeWidth={2} />
  if (active) return <CircleDot size={12} strokeWidth={2.25} />
  return <Circle size={12} strokeWidth={1.75} />
}

function isStepQueued(step, jobProgress) {
  if (!step?.jobId || step.status !== 'waiting') return false
  const progress = jobProgress?.[step.jobId]
  if (progress) return isQueuedJobProgress(progress)
  return /next|queued/i.test(step.note || '')
}

function stepTag(step, jobProgress) {
  if (step.jobId && step.status === 'waiting') {
    const progress = jobProgress?.[step.jobId]
    if (progress) return jobStepTag(progress)
    return /next|queued/i.test(step.note || '') ? 'Up next' : jobStepTag(null)
  }
  if (step.status === 'skipped') return 'Skipped'
  if (step.status === 'waiting') return 'Waiting'
  if (step.status === 'blocked') return /stopped/i.test(step.note || '') ? 'Stopped' : 'Blocked'
  return null
}

function BarStatusIcon({ activeStep, busy, runningJob }) {
  if (runningJob) return <LoaderCircle size={12} strokeWidth={2} className="em-task__spin" />
  if (activeStep?.status === 'blocked' || activeStep?.status === 'waiting') {
    return <CirclePause size={12} strokeWidth={2} />
  }
  if (busy) return <span className="em-task__live-dot" aria-hidden="true" />
  return <CircleDot size={12} strokeWidth={2.25} />
}

function countQueuedJobSteps(steps, current, jobProgress) {
  let count = 0
  for (let i = 0; i < (steps || []).length; i += 1) {
    if (i === current) continue
    if (isStepQueued(steps[i], jobProgress)) count += 1
  }
  return count
}

function barSummaryMeta({ steps, current, activeStep, jobProgress }) {
  const tag = activeStep ? stepTag(activeStep, jobProgress) : null
  const queued = countQueuedJobSteps(steps, current, jobProgress)
  if (tag && queued > 0) return `${tag} · ${queued} next`
  if (tag) return tag
  if (current >= 0 && steps.length > 1) return `${current + 1}/${steps.length}`
  return null
}

function isRunningJobStep(step, jobProgress) {
  return Boolean(step?.jobId && step.status === 'waiting' && !isStepQueued(step, jobProgress))
}

function useSkipGuard(taskId, current, onSkip) {
  const [skippingIndex, setSkippingIndex] = useState(null)
  const skippingRef = useRef(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    skippingRef.current = null
    setSkippingIndex(null)
  }, [taskId, current])

  const handleSkip = async (index) => {
    if (skippingRef.current !== null || !onSkip) return
    skippingRef.current = index
    setSkippingIndex(index)
    try {
      await onSkip(index)
    } finally {
      if (skippingRef.current === index) {
        skippingRef.current = null
        if (mountedRef.current) setSkippingIndex(null)
      }
    }
  }

  return { skippingIndex, handleSkip }
}

function TaskStepRow({ step, index, active, jobProgress, skipping = false, onSkip }) {
  const tag = stepTag(step, jobProgress)
  const queued = isStepQueued(step, jobProgress)
  // A research job runs on its own; the step has nothing to skip or stop.
  const running = Boolean(step.jobId && step.status === 'waiting' && !queued)
  const jobState = running ? 'running' : queued ? 'queued' : undefined
  return (
    <li
      className={`em-task__step${active ? ' is-active' : ''}`}
      data-status={step.status}
      data-job={jobState}
      data-testid={active ? 'em-task-active-step' : 'em-task-step'}
      aria-current={active ? 'step' : undefined}
    >
      <span className="em-task__step-icon" aria-hidden="true">
        <StepIcon status={step.status} active={active} running={running} />
      </span>
      <span className="em-task__step-text">
        {step.description}
        {tag && <span className="em-task__tag">{tag}</span>}
      </span>
      {active && !running && !queued && (
        <span className="em-task__actions">
          <button type="button" className="em-task__action" data-testid="em-task-skip" disabled={skipping} onClick={() => onSkip?.(index)}>
            Skip
          </button>
        </span>
      )}
    </li>
  )
}

function DoneTaskBar({ title, onDismiss }) {
  return (
    <section className="em-task em-task--top em-task--done" data-testid="em-task" data-state="done" aria-label="Em's task">
      <Check size={12} strokeWidth={2.25} className="em-task__done-icon" aria-hidden="true" />
      <span className="em-task__done-text">{title} · done</span>
      {onDismiss && (
        <button type="button" className="em-task__icon-button" aria-label="Dismiss task" onClick={onDismiss}>
          <X size={12} aria-hidden="true" />
        </button>
      )}
    </section>
  )
}

function ActiveTaskBar({ task, busy, expanded, onToggle, onSkip, onStop, jobProgress }) {
  const title = task.title || task.goal || 'Task'
  const current = activeStepIndex(task.steps)
  const activeStep = current >= 0 ? task.steps[current] : null
  const runningJob = isRunningJobStep(activeStep, jobProgress)
  const meta = barSummaryMeta({ steps: task.steps, current, activeStep, jobProgress })
  const stepsId = useId()
  const { skippingIndex, handleSkip } = useSkipGuard(task.taskId, current, onSkip)

  return (
    <section
      className={`em-task em-task--top${expanded ? ' is-expanded' : ''}`}
      data-testid="em-task"
      data-state="active"
      data-expanded={expanded ? 'true' : 'false'}
      aria-label="Em's task"
    >
      <div className="em-task__bar">
        <button
          type="button"
          className="em-task__bar-toggle"
          data-testid="em-task-toggle"
          aria-expanded={expanded}
          aria-controls={stepsId}
          title={task.goal || title}
          onClick={onToggle}
        >
          <span className="em-task__bar-icon" aria-hidden="true">
            <BarStatusIcon activeStep={activeStep} busy={busy} runningJob={runningJob} />
          </span>
          <span className="em-task__title" data-testid="em-task-title">{title}</span>
          {meta && <span className="em-task__bar-meta" data-testid="em-task-meta">{meta}</span>}
          <ChevronDown size={13} strokeWidth={1.85} className="em-task__bar-chevron" aria-hidden="true" />
        </button>
        {busy && !runningJob && (
          <button type="button" className="em-task__action em-task__bar-stop" data-testid="em-task-stop" onClick={onStop}>
            Stop
          </button>
        )}
      </div>
      {expanded && (
        <ol id={stepsId} className="em-task__steps" data-testid="em-task-steps">
          {task.steps.map((step, index) => (
            <TaskStepRow
              key={index}
              step={step}
              index={index}
              active={index === current}
              jobProgress={jobProgress}
              skipping={skippingIndex === index}
              onSkip={handleSkip}
            />
          ))}
        </ol>
      )}
    </section>
  )
}

function RunningWorkBar({ runningWork, onStop }) {
  const title = runningWork.title || 'Working on the board'
  const meta = runningWork.waitingForBoard ? 'Waiting for board' : (runningWork.activity || null)
  return (
    <section
      className="em-task em-task--top em-task--running"
      data-testid="em-task"
      data-state="running"
      data-expanded="false"
      aria-label="Em's running work"
    >
      <div className="em-task__bar">
        <div className="em-task__bar-toggle em-task__bar-toggle--static" title={runningWork.goal || title}>
          <span className="em-task__bar-icon" aria-hidden="true">
            <span className="em-task__live-dot" />
          </span>
          <span className="em-task__title" data-testid="em-task-title">{title}</span>
          {meta && <span className="em-task__bar-meta em-task__bar-meta--activity" data-testid="em-task-meta">{meta}</span>}
        </div>
        {onStop && (
          <button type="button" className="em-task__action em-task__bar-stop" data-testid="em-task-stop" onClick={onStop}>
            Stop
          </button>
        )}
      </div>
    </section>
  )
}

/**
 * Em's active task, docked as a calm collapsible bar under the Em header so
 * the conversation and composer stay open. Collapsed by default into one line
 * with quick Stop; expanding reveals every step with Skip. When long work is
 * running without a task checklist and the person chats in parallel, shows a
 * single-line running bar with live activity and Stop.
 */
export function EmTaskChecklist({ task, busy, runningWork = null, onSkip, onStop, onDismiss, jobProgress = {} }) {
  const [expandedTaskId, setExpandedTaskId] = useState(null)
  if (!task?.steps?.length) {
    return runningWork ? <RunningWorkBar runningWork={runningWork} onStop={onStop} /> : null
  }
  const title = task.title || task.goal || 'Task'
  if (task.status === 'done') return <DoneTaskBar title={title} onDismiss={onDismiss} />
  const expanded = expandedTaskId === task.taskId
  const toggleExpanded = () => setExpandedTaskId((id) => (id === task.taskId ? null : task.taskId))
  return (
    <ActiveTaskBar
      task={task}
      busy={busy}
      expanded={expanded}
      onToggle={toggleExpanded}
      onSkip={onSkip}
      onStop={onStop}
      jobProgress={jobProgress}
    />
  )
}

/**
 * Em asks before a big change, inside the conversation: one plain sentence,
 * an Apply pill and a quiet Cancel. No card, no heading.
 */
export function EmInlineApproval({ approval, onAnswer }) {
  if (!approval) return null
  return (
    <div className="em-approval" data-testid="em-approval" role="group" aria-label="Apply these changes?">
      {approval.board && <p className="em-approval__text">{`On “${approval.board.title}”, a board that is not open.`}</p>}
      <p className="em-approval__text">{describeApproval(approval)}</p>
      <div className="em-approval__actions">
        <button type="button" className="em-approval__apply" data-testid="em-approval-apply" onClick={() => onAnswer(true)}>
          Apply
        </button>
        <button type="button" className="em-approval__cancel" data-testid="em-approval-cancel" onClick={() => onAnswer(false)}>
          Cancel
        </button>
      </div>
    </div>
  )
}

export function EmQueuedMessages({ queue, onRemove }) {
  if (!queue?.length) return null
  return (
    <ul className="em-queue" data-testid="em-queue" aria-label="Queued messages">
      {queue.map((item) => (
        <li key={item.id} className="em-queue__item" data-testid="em-queued-message">
          <span className="em-queue__text">{item.text}</span>
          <span className="em-queue__nod" data-testid="em-queued-nod">{item.nod || 'Queued · sends when Em finishes'}</span>
          <button type="button" className="em-task__icon-button" aria-label="Remove queued message" onClick={() => onRemove(item.id)}>
            <X size={12} />
          </button>
        </li>
      ))}
    </ul>
  )
}

/**
 * One quiet line per background result: ready, on the board, or ready on
 * another board (with Open). Not a chat message and not a card.
 */
export function EmJobArrivals({ arrivals, surface, onOpen, onShow, onDiscard, onDismiss }) {
  const lines = (arrivals || []).map((arrival) => ({ arrival, line: arrivalLine(arrival, surface) })).filter(({ line }) => line)
  if (!lines.length) return null
  return (
    <ul className="em-arrivals" data-testid="em-job-arrivals" aria-label="Background results">
      {lines.map(({ arrival, line }) => (
        <li key={arrival.jobId} className="em-arrivals__item" data-testid="em-job-arrival" data-state={arrival.state}>
          <span className="em-arrivals__text">{line.text}</span>
          {line.action === 'open' && (
            <button type="button" className="em-arrivals__action" data-testid="em-job-open" onClick={() => onOpen?.(arrival)}>Open</button>
          )}
          {line.action === 'show' && Boolean(arrival.shapeIds?.length) && (
            <button type="button" className="em-arrivals__action" data-testid="em-job-show" onClick={() => onShow?.(arrival)}>Show</button>
          )}
          {onDiscard && canDiscardArrival(arrival) && (
            <button type="button" className="em-arrivals__action" data-testid="em-job-discard" onClick={() => onDiscard(arrival.jobId)}>Discard</button>
          )}
          <button type="button" className="em-task__icon-button" aria-label={`Dismiss result: ${line.text}`} onClick={() => onDismiss?.(arrival.jobId)}>
            <X size={12} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  )
}
