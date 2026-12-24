function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`
}

/** One quiet line under the switch: "Last sent 14:05 · 12 turns · 2 ratings · 1 error report". */
export function describeDiagnosticsRun(run) {
  if (!run) return 'Nothing sent yet.'
  const hhmm = new Date(run.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (!run.ok) return `Could not send at ${hhmm}. ${run.error || 'A6 will try again.'}`
  if (!run.turns && !run.feedback && !run.errors) return `Checked ${hhmm} · nothing new.`
  const parts = [`Last sent ${hhmm}`]
  if (run.turns) parts.push(plural(run.turns, 'turn', 'turns'))
  if (run.feedback) parts.push(plural(run.feedback, 'rating', 'ratings'))
  if (run.errors) parts.push(plural(run.errors, 'error report', 'error reports'))
  return parts.join(' · ')
}
