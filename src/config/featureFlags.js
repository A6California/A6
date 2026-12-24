export const FLAGS = {
  // Default off: new/single-page projects hide tab chrome. Boards that already
  // have 2+ pages still show tabs via shouldShowProjectPageTabs() so content
  // is not stranded. Re-enable globally with a6:ff:projectPageTabs=1.
  projectPageTabs: { default: false, desc: 'Project canvas page tabs (create/navigate pages); legacy multi-page boards still show when pageCount > 1' },
}

export function isEnabled(name) {
  try {
    const stored = localStorage.getItem(`a6:ff:${name}`)
    if (stored === '1' || stored === 'true') return true
    if (stored === '0' || stored === 'false') return false
  } catch { /* ignore */ }
  return FLAGS[name]?.default ?? false
}

export function shouldShowProjectPageTabs(pageCount) {
  if (isEnabled('projectPageTabs')) return true
  return Number(pageCount) > 1
}
