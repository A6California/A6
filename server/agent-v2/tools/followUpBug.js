/**
 * follow_up_bug — Em adds the person's new words to a bug report this Mac filed.
 *
 * Same rules as report_bug: only when the person asks, their own words, saved
 * on this Mac first, sent to a-6.org only when the Mac is connected. The result
 * says exactly what happened and Em repeats it, never more.
 * Contract: src/sync/bug-reports.js (follow-ups section).
 */

import { GITHUB_BUG_ISSUES_LIST } from '../../../shared/bugIssueUrl.js'
import { fileBugFollowUp } from '../../../src/sync/bug-reports.js'

export const schema = {
  type: 'function',
  function: {
    name: 'follow_up_bug',
    description:
      'Add the person\'s new words to a bug report they already filed from this Mac (with report_bug), as a comment on its issue for the A6 team. Call it when they clearly want to add to that report: "add this to the bug", "tell them it also happens on stickies". If they only mention more detail, offer to add it and wait for a yes. Put their own words in `comment`; never invent or add to them, and never include keys or tokens. Only their words and the A6 version and OS are sent; never board content or chat history. Pass `issue_id` (like A6-900, or the link) when you know it. If the result lists reports to choose from, ask the person which one and send nothing yet. After the call, say exactly what the result says. Never say it was added or sent unless the result says so.',
    parameters: {
      type: 'object',
      properties: {
        issue_id: { type: 'string', description: 'The report\'s issue id (like A6-900) or its link, as the earlier report_bug result gave it. Leave out if you do not know it.' },
        comment: { type: 'string', description: 'What the person wants to add, in their own words. Quote them. No guesses.' },
      },
      required: ['comment'],
    },
  },
}

const NOT_SENT = 'Saved on this Mac only. NOT sent to the A6 team.'
const nameOf = (entry) => entry?.issue?.identifier || 'the report'

const issuePageOf = (entry) => entry?.issue?.url || GITHUB_BUG_ISSUES_LIST

const CONNECT = {
  not_connected: (entry) => `Saved here only and not sent automatically. Tell the person they can add this comment directly on GitHub: ${issuePageOf(entry)}`,
  reconnect: (entry) => `Saved here only and not sent automatically. Tell the person they can add this comment directly on GitHub: ${issuePageOf(entry)}`,
}

/** What Em says for a follow-up that did not reach the A6 team, by why. */
const NOT_DELIVERED = {
  report_not_sent: (entry) => `${NOT_SENT} The report it adds to has not reached the A6 team yet. ${CONNECT[entry.reason]?.(entry) || ''}`.trim(),
  not_connected: (entry) => `${NOT_SENT} ${CONNECT.not_connected(entry)}`,
  reconnect: (entry) => `${NOT_SENT} ${CONNECT.reconnect(entry)}`,
  not_supported: (entry) => `NOT sent: a-6.org cannot take follow-ups on reports yet, so nothing was added to ${nameOf(entry)}. Say so plainly. The words are kept on this Mac only. If it matters, offer to send them as a new report instead.`,
  report_unknown: (entry) => `NOT sent: a-6.org does not know ${nameOf(entry)} as a report from this Mac's sign-in, so nothing was added. Say so plainly. If it matters, offer to send the words as a new report instead.`,
  report_rejected: () => `${NOT_SENT} The report it adds to was rejected by a-6.org, so this cannot be added to it.`,
  rejected: () => `${NOT_SENT} a-6.org rejected the follow-up. Say so plainly.`,
}

export function describeFollowUp(fu, entry) {
  const id = nameOf(entry)
  if (fu.repeat || fu.duplicate) return `Already added to ${id} earlier. Nothing new was sent.`
  if (fu.status === 'sent') return `Added to ${id} for the A6 team. Link: ${fu.comment?.url || entry.issue?.url || 'none came back, so do not give one'}`
  if (fu.status === 'received') return `Sent to a-6.org, but not yet added to ${id} in the A6 team's tracker. Do not say it was added.`
  const say = NOT_DELIVERED[fu.reason]
  if (say) return say(entry)
  return `${NOT_SENT} Could not reach a-6.org just now (or too many sends in a short time). A6 will try again in the background while it is open, up to about a week. Do not say it was added.`
}

const RESULT_STATUS = { sent: 'sent', received: 'received', pending: 'saved_locally', unavailable: 'not_sent', rejected: 'not_sent' }

function resultFor(entry, fu) {
  const delivered = fu.status === 'sent' || fu.status === 'received'
  const status = fu.reason === 'not_supported' ? 'not_available' : (RESULT_STATUS[fu.status] || 'saved_locally')
  const url = fu.comment?.url || entry.issue?.url
  return {
    ok: fu.status === 'sent',
    status,
    ...(entry.issue?.identifier ? { issueId: entry.issue.identifier } : {}),
    ...(url && delivered ? { url } : {}),
    ...(fu.reason ? { reason: fu.reason } : {}),
    sentToA6Team: delivered && !fu.repeat,
    userMessage: describeFollowUp(fu, entry),
  }
}

function chooseReport(choices, ref) {
  if (!choices.length) {
    return { ok: false, status: 'no_report', sentToA6Team: false, userMessage: 'Nothing was sent: there is no recent bug report from this Mac to add to. Offer to report it as a new bug instead.' }
  }
  const lead = ref ? `No report from this Mac matches "${String(ref).slice(0, 80)}".` : 'There is more than one recent report.'
  return {
    ok: false,
    status: 'choose_report',
    sentToA6Team: false,
    reports: choices,
    userMessage: `Nothing was sent. ${lead} Ask the person which report they mean (name each by its issue id and title), then call again with its issue_id.`,
  }
}

export async function handler(args, ctx) {
  const local = ctx?.reportBugLocal
  if (!local?.vaultRoot) {
    return { ok: false, status: 'not_sent', userMessage: 'Nothing was saved or sent: bug reporting is not available in this context.' }
  }
  const text = String(args?.comment || '').trim()
  if (text.length < 3) {
    return { ok: false, status: 'not_sent', userMessage: 'Nothing was sent: there are no words to add.' }
  }
  try {
    const ref = String(args?.issue_id || '').trim()
    const { entry, followUp, choices } = await fileBugFollowUp(local.vaultRoot, { ref, text }, { fetchImpl: local.fetchImpl, now: local.now }, { env: local.env, platform: local.platform })
    return entry ? resultFor(entry, followUp) : chooseReport(choices, ref)
  } catch (error) {
    console.error('[Tool:follow_up_bug] Error:', error.message)
    return { ok: false, status: 'not_sent', sentToA6Team: false, userMessage: 'Nothing was saved or sent: something broke while saving the follow-up. Say so plainly.' }
  }
}
