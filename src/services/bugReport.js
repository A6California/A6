// The "Report a bug" button's client side: build a prefilled GitHub issue URL
// with the user's description, optional severity chip, board kind, and A6 version
// (never board content), and return a toast notice after opening it.

export {
  GITHUB_BUG_ISSUE_BASE,
  SEVERITY_CHIPS,
  boardKindFromSurfaceId,
  githubBugIssueUrl,
  titleFromBugText,
} from '../../shared/bugIssueUrl.js'

/** Fetch the running A6 version from `/health`, returning '' if unavailable. */
export async function fetchAppVersion(fetchImpl = globalThis.fetch) {
  try {
    const res = await fetchImpl('/health')
    if (!res?.ok) return ''
    const health = await res.json()
    return String(health?.version || '').trim()
  } catch {
    return ''
  }
}

/** Toast shown after opening the prefilled GitHub issue draft. */
export function bugReportOpenedNotice() {
  return {
    title: 'Opened GitHub issue draft',
    message: 'Finish posting it on GitHub, or reopen it here.',
    variant: 'success',
  }
}
