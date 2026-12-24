function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`
}

function timeLabel(iso, now = new Date()) {
  const d = new Date(iso)
  const hhmm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (d.toDateString() === now.toDateString()) return `today ${hhmm}`
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (d.toDateString() === yesterday.toDateString()) return `yesterday ${hhmm}`
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${hhmm}`
}

/** One quiet line: "Last backup today 03:30 · 3 boards · 1 side copy". */
export function describeLastRun(run, now = new Date()) {
  if (!run) return 'No backup yet.'
  const parts = [`Last backup ${timeLabel(run.at, now)}`]
  const up = (run.created || 0) + (run.updated || 0)
  parts.push(up ? plural(up, 'board', 'boards') : 'nothing new')
  if (run.sideCopies) parts.push(plural(run.sideCopies, 'side copy', 'side copies'))
  if (run.chats) parts.push(plural(run.chats, 'chat', 'chats'))
  if (run.imagesLeftOut) parts.push(`${plural(run.imagesLeftOut, 'image', 'images')} too large`)
  let line = parts.join(' · ')
  if (run.errors) line += `. ${run.firstError || 'Something went wrong.'}`
  return line
}

/** While a backup runs: "Backing up 3 of 12 · Kiln Firings". */
export function describeProgress(progress) {
  if (!progress || !progress.total) return 'Checking what changed…'
  const shown = Math.min(progress.done + 1, progress.total)
  const head = `Backing up ${shown} of ${progress.total}`
  return progress.current ? `${head} · ${progress.current}` : head
}

/** Fraction done, 0..1; a small sliver while the list is being worked out. */
export function progressFraction(progress) {
  if (!progress || !progress.total) return 0.04
  return Math.max(0.04, Math.min(1, progress.done / progress.total))
}
