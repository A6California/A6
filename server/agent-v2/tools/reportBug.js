/**
 * report_bug — Em saves a bug report locally and prepares a prefilled GitHub issue link.
 *
 * The report is saved on this Mac first. When this Mac is not connected to a
 * direct bug-ingest endpoint, Em returns a scrubbed, prefilled GitHub issue URL
 * for the person to review and post, and never claims it was already sent.
 * Contract: src/sync/bug-reports.js
 */

import { GITHUB_BUG_ISSUE_BASE, githubBugIssueUrl } from '../../../shared/bugIssueUrl.js'
import { buildReport, fileBugReport } from '../../../src/sync/bug-reports.js'
import { resolveChatFeedbackTurn } from '../../../src/runtime/feedback-report.js'

export const schema = {
  type: 'function',
  function: {
    name: 'report_bug',
    description:
      'Report a bug to the A6 team. The report is saved on this Mac first and prepares a prefilled GitHub issue link (`githubIssueUrl`) for the person to review and post (or sends directly when a connected ingest endpoint is configured). Call it when the person clearly wants a bug reported: "report this", "send this to the A6 team", or a #bug tag. If they only complain, offer to report it and wait for a yes. Put their own words in `description`. Add steps, expected and actual only from what they said; never invent them. Never include keys or tokens. The GitHub link carries their scrubbed words and steps, severity, board kind (home, daily, or project; never its name), A6 version, and OS. Never board content, chat history, Em\'s replies, file paths, or keys. After the call, say exactly what the result says: the issue id and link when `sentToA6Team` is true, or plainly that it was NOT sent automatically and share `githubIssueUrl` so they can post it on GitHub.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short plain title, under 100 characters.' },
        description: { type: 'string', description: 'What went wrong, in the person\'s own words. Quote them. No guesses.' },
        steps_to_reproduce: { type: 'string', description: 'Steps the person described. Leave out if none.' },
        expected: { type: 'string', description: 'What they expected. Leave out if not said.' },
        actual: { type: 'string', description: 'What happened instead. Leave out if not said.' },
        severity: { type: 'string', enum: ['blocker', 'major', 'minor', 'unsure'], description: 'The person\'s view: blocker = cannot work, major = painful, minor = annoying, unsure = unclear.' },
        turn_id: { type: 'string', description: 'Optional turn id of a specific earlier Em reply this report is about. Leave out to attach the latest prior reply.' },
      },
      required: ['title', 'description'],
    },
  },
}

const SENT_LIST = 'their words and steps, this turn\'s tool names and errors, the kind of board, the A6 version and OS, and a few recent error reports and turn timings. No board content or chat history.'
const NOT_SENT = 'Saved on this Mac only. NOT sent to the A6 team.'

function githubIssueUrlForReport(report) {
  return githubBugIssueUrl({
    title: report?.title,
    text: report?.description,
    stepsToReproduce: report?.stepsToReproduce,
    expected: report?.expected,
    actual: report?.actual,
    severity: report?.severity,
    surfaceId: report?.context?.surfaceId,
    version: report?.client?.version,
    os: report?.client?.os,
  })
}

function pendingOutcome(reason, githubIssueUrl) {
  if (reason === 'not_connected' || reason === 'reconnect') {
    const link = githubIssueUrl || GITHUB_BUG_ISSUE_BASE
    return `${NOT_SENT} Give the person this prefilled GitHub issue link so they can review and post it on GitHub: ${link} — never say it was already sent or filed.`
  }
  const base = `${NOT_SENT} Could not reach a-6.org just now (or too many reports in a short time). A6 will try again in the background while it is open, up to about a week. Do not say it was sent.`
  return githubIssueUrl ? `${base} Or they can post it directly on GitHub: ${githubIssueUrl}` : base
}

export function describeOutcome(entry, githubIssueUrl = '') {
  if (entry.repeat) {
    return entry.issue
      ? `Already sent earlier as ${entry.issue.identifier}. Link: ${entry.issue.url}. Nothing new was sent.`
      : 'Already sent earlier. Nothing new was sent. It has no issue number yet.'
  }
  if (entry.status === 'sent') {
    if (entry.issue && entry.duplicate) return `The A6 team already had this report as ${entry.issue.identifier}. Link: ${entry.issue.url}`
    if (entry.issue) return `Sent to the A6 team as ${entry.issue.identifier}. Link: ${entry.issue.url}`
    return 'Sent to the A6 team. No issue number came back, so do not give one.'
  }
  if (entry.status === 'received') {
    return 'Sent to a-6.org, but not yet in the A6 team\'s tracker, so there is no issue number. Do not give one.'
  }
  if (entry.status === 'rejected') return `${NOT_SENT} a-6.org rejected the report. Say so plainly.`
  return pendingOutcome(entry.reason, githubIssueUrl)
}

const firstPresent = (...values) => values.find((v) => v != null && v !== '')

function resolveReportTarget(args, ctx, local) {
  return resolveChatFeedbackTurn({
    vaultRoot: local.vaultRoot,
    surfaceStore: firstPresent(local.surfaceStore, ctx.surfaceStore),
    userId: firstPresent(local.userId, ctx.userId),
    threadSurfaceId: firstPresent(local.threadSurfaceId, ctx.threadSurfaceId, ctx.surfaceId),
    conversation: firstPresent(local.conversation, ctx.conversation),
    referencedTurnId: firstPresent(args?.turn_id, args?.turnId, local.targetTurnId),
    currentTurn: local.turn,
    env: local.env,
    platform: local.platform,
  })
}

function buildReportArgs({ title, description, args, ctx, target }) {
  const log = ctx.recentToolLog || { tools: [], errors: [] }
  return {
    title,
    description,
    stepsToReproduce: args.steps_to_reproduce,
    expected: args.expected,
    actual: args.actual,
    severity: args.severity,
    surfaceId: ctx.surfaceId,
    agentType: ctx.agentType,
    recentTools: target.fromPriorTurn ? target.recentTools : log.tools,
    recentErrors: target.fromPriorTurn ? target.recentErrors : log.errors,
    turnId: target.turnId,
    traceId: target.traceId,
    profile: target.profile,
    model: target.model,
    via: 'em',
  }
}

function formatReportResult(entry, report) {
  const delivered = entry.status === 'sent' || entry.status === 'received'
  const githubIssueUrl = delivered ? '' : githubIssueUrlForReport(report)
  return {
    ok: entry.status === 'sent',
    status: delivered ? entry.status : 'saved_locally',
    ...(entry.issue ? { issueId: entry.issue.identifier, url: entry.issue.url } : {}),
    ...(githubIssueUrl ? { githubIssueUrl } : {}),
    ...(entry.reason ? { reason: entry.reason } : {}),
    sentToA6Team: delivered,
    sent: delivered ? SENT_LIST : 'Nothing was sent.',
    userMessage: describeOutcome(entry, githubIssueUrl),
  }
}

export async function handler(args, ctx) {
  const local = ctx?.reportBugLocal
  if (!local?.vaultRoot) {
    return { ok: false, status: 'not_sent', userMessage: 'Nothing was saved or sent: bug reporting is not available in this context.' }
  }
  const title = String(args?.title || '').trim()
  const description = String(args?.description || '').trim()
  if (title.length < 3 || description.length < 3) {
    return { ok: false, status: 'not_sent', userMessage: 'Nothing was sent: the report needs a title and a description of what went wrong.' }
  }

  try {
    const target = await resolveReportTarget(args, ctx, local)
    const report = await buildReport(
      local.vaultRoot,
      buildReportArgs({ title, description, args, ctx, target }),
      { env: local.env, platform: local.platform },
    )
    const entry = await fileBugReport(local.vaultRoot, report, { fetchImpl: local.fetchImpl, now: local.now }, { env: local.env, platform: local.platform })
    return formatReportResult(entry, report)
  } catch (error) {
    console.error('[Tool:report_bug] Error:', error.message)
    return { ok: false, status: 'not_sent', sentToA6Team: false, userMessage: 'Nothing was saved or sent: something broke while saving the report. Say so plainly.' }
  }
}
