/**
 * The machine's date and time, as one factual line at the top of Em's turn.
 * Without it Em guesses the time of day from the conversation's mood (an
 * 8:50 pm session got "enjoy the morning thinking"). Turn-only: the saved
 * chat history keeps the person's own words.
 */

export function machineTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** e.g. "[Local time: Monday, September 28, 2026, 8:50 PM (America/Los_Angeles)]" */
export function describeLocalNow(now = new Date(), timeZone = machineTimeZone()) {
  const zone = timeZone || machineTimeZone()
  let text
  try {
    text = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(now)
  } catch {
    return describeLocalNow(now, 'UTC')
  }
  return `[Local time: ${text} (${zone})]`
}

export function applyLocalNowToUserMessage(message, line) {
  return line ? `${line}\n${message}` : message
}
