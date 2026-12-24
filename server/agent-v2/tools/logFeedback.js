/**
 * log_feedback — Persist thumbs-style product feedback from a chat turn.
 *
 * Same append-only store as panel thumbs (`POST /api/feedback/log` → KV).
 * Em calls this when the user praises or criticizes the assistant in chat
 * so feedback is not dependent on always-visible chrome.
 */

import crypto from 'node:crypto'
import { appendFeedbackLog } from '../../local-stubs/feedbackLogStore.js'
import { resolveChatFeedbackTurn } from '../../../src/runtime/feedback-report.js'

export const schema = {
  type: 'function',
  function: {
    name: 'log_feedback',
    description:
      'Save a rating of your help on this Mac (same file as thumbs up/down). Call when the user clearly praises or criticizes your help, quality, or behavior. This is a rating, not a bug report: it stays on this Mac unless the person turned on sharing in Settings. After a write, say it is noted as feedback on this Mac, never that it was reported, sent, or filed. If the person says something in A6 is broken and wants it reported, call report_bug. Do not call for ordinary canvas work requests.',
    parameters: {
      type: 'object',
      properties: {
        verdict: {
          type: 'string',
          enum: ['up', 'down'],
          description: 'up = helpful / good; down = needs work / unhelpful / wrong',
        },
        note: {
          type: 'string',
          description:
            'Short paraphrase of what the user said (required for down; optional for up). Max ~500 chars. No secrets.',
        },
        turn_id: {
          type: 'string',
          description:
            'Optional turn id of a specific earlier Em reply this feedback is about. Leave out to attach the latest prior reply.',
        },
      },
      required: ['verdict'],
    },
  },
}

const firstText = (...values) => values.find((v) => typeof v === 'string' && v.trim())?.trim() || ''
const firstPresent = (...values) => values.find((v) => v != null && v !== '')

function attachOptional(payload, pairs) {
  for (const [key, value] of pairs) {
    if (value) payload[key] = value
  }
  return payload
}

function buildFeedbackPayload({ verdict, note, userId, ctx, target }) {
  const sessionId = firstText(ctx.feedbackSessionId, ctx.surfaceId, `session-${userId}`)
  const promptVersion = firstText(target.promptVersion, ctx.promptVersion, 'em-unknown')
  const agentType = firstText(ctx.agentType, 'home')
  const model = firstText(target.model)
  const turnId = firstText(target.turnId)
  const langsmithRunId = firstText(target.traceId)
  const noteText = verdict === 'down' || note ? (note || 'Logged via Em chat').slice(0, 5000) : ''

  return attachOptional({
    sessionId: sessionId.slice(0, 200),
    promptVersion: promptVersion.slice(0, 120),
    messageId: `verbal-${crypto.randomUUID()}`,
    verdict,
    agentType: agentType.slice(0, 80),
    outputPreview: `[via Em chat] ${note || verdict}`.slice(0, 600),
  }, [
    ['note', noteText],
    ['model', model.slice(0, 120)],
    ['turnId', turnId.slice(0, 200)],
    ['langsmithRunId', langsmithRunId.slice(0, 200)],
    ['context', verdict === 'down' ? target.context : null],
  ])
}

function resolveFeedbackTarget(args, ctx, userId) {
  const local = ctx.reportBugLocal || {}
  const current = local.turn || {}
  return resolveChatFeedbackTurn({
    vaultRoot: firstPresent(ctx.vaultRoot, local.vaultRoot),
    surfaceStore: ctx.surfaceStore,
    userId,
    threadSurfaceId: firstPresent(ctx.threadSurfaceId, ctx.surfaceId),
    conversation: ctx.conversation,
    referencedTurnId: firstPresent(args?.turn_id, args?.turnId, ctx.targetTurnId),
    currentTurn: {
      turnId: firstPresent(ctx.turnId, current.turnId),
      traceId: firstPresent(ctx.langsmithRunId, current.traceId),
      model: firstPresent(ctx.model, current.model),
      promptVersion: ctx.promptVersion,
    },
    env: firstPresent(ctx.env, local.env),
    platform: firstPresent(ctx.platform, local.platform),
  })
}

export async function handler(args, ctx) {
  const verdict = args?.verdict === 'down' ? 'down' : args?.verdict === 'up' ? 'up' : null
  if (!verdict) return { error: 'verdict must be "up" or "down"' }

  const note = typeof args?.note === 'string' ? args.note.trim().slice(0, 500) : ''
  if (verdict === 'down' && !note) {
    return { error: 'note is required for down feedback — paraphrase what went wrong' }
  }

  const userId = ctx?.userId
  if (!userId) return { error: 'Internal: userId missing; cannot log feedback' }

  const target = await resolveFeedbackTarget(args, ctx, userId)
  const payload = buildFeedbackPayload({ verdict, note, userId, ctx, target })

  try {
    const entry = await appendFeedbackLog(payload, ctx.feedbackLogPath ? { userId, path: ctx.feedbackLogPath } : { userId })
    ctx.sseWriter?.write({
      type: 'feedback_logged',
      verdict,
      feedbackId: entry.id,
      messageId: entry.messageId,
      ...(entry.turnId ? { turnId: entry.turnId } : {}),
    })
    return {
      ok: true,
      logged: true,
      verdict,
      feedbackId: entry.id,
      messageId: entry.messageId,
      ...(entry.turnId ? { turnId: entry.turnId } : {}),
      userMessage: 'Noted as a rating on this Mac. This is not a bug report: nothing was sent to the A6 team.',
    }
  } catch (err) {
    console.error('[Tool:log_feedback] Error:', err.message)
    return { error: `Failed to log feedback: ${err.message}` }
  }
}
