// Shared privacy-safe GitHub issue URL builder for both the top-bar "Report a bug"
// button and Em's `report_bug` / `follow_up_bug` tools (never includes board content or names).

export const GITHUB_BUG_ISSUE_BASE = 'https://github.com/A6California/A6/issues/new'
export const GITHUB_BUG_ISSUES_LIST = 'https://github.com/A6California/A6/issues'

const TITLE_MAX = 80
const DESCRIPTION_MAX = 4000
const STRUCTURED_BODY_MAX = 3500

export const SEVERITY_CHIPS = [
  { id: 'blocker', label: 'Blocks me' },
  { id: 'major', label: 'Annoying' },
  { id: 'minor', label: 'Minor' },
]

/** Map a board surfaceId to a privacy-safe board kind (`home`, `daily`, or `project`). */
export function boardKindFromSurfaceId(surfaceId) {
  const id = String(surfaceId || '').trim()
  if (!id || id === 'home') return 'home'
  if (id.startsWith('project')) return 'project'
  if (/^(daily-)?\d{4}-\d{2}-\d{2}$/.test(id)) return 'daily'
  return 'home'
}

/** First non-empty line of the bug text, squashed and clipped cleanly for an issue title. */
export function titleFromBugText(text) {
  const squash = (t) => String(t || '').replace(/\s+/g, ' ').trim()
  const firstLine = squash(String(text || '').split(/\r?\n/).find((line) => line.trim()))
  const title = firstLine.length >= 3 ? firstLine : squash(text)
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1).trimEnd()}…` : title
}

function appendSection(sections, heading, value) {
  const trimmed = String(value || '').trim()
  if (trimmed) sections.push(`### ${heading}\n${trimmed}`)
}

function buildMetaLines({ severity, surfaceId, version, os }) {
  const chip = SEVERITY_CHIPS.find((item) => item.id === severity) || null
  const meta = []
  if (chip) meta.push(`- **Severity:** ${chip.label}`)
  meta.push(`- **Board:** ${boardKindFromSurfaceId(surfaceId)}`)
  const cleanVersion = String(version || '').trim()
  if (cleanVersion) meta.push(`- **A6 version:** ${cleanVersion}`)
  const cleanOs = String(os || '').trim()
  if (cleanOs) meta.push(`- **OS:** ${cleanOs}`)
  return meta.join('\n')
}

function buildBodyContent({ description, stepsToReproduce, expected, actual, metaText }) {
  const sections = []
  if (description) sections.push(description)
  appendSection(sections, 'Steps to reproduce', stepsToReproduce)
  appendSection(sections, 'Expected', expected)
  appendSection(sections, 'Actual', actual)
  if (!sections.length) return metaText

  const hasStructuredFields = sections.length > 1 || metaText.includes('- **OS:**')
  const joined = sections.join('\n\n')
  const footer = `\n\n---\n${metaText}`
  if (!hasStructuredFields) return `${joined}${footer}`

  const budget = Math.max(0, STRUCTURED_BODY_MAX - footer.length)
  const clipped = joined.length > budget ? `${joined.slice(0, Math.max(0, budget - 1)).trimEnd()}…` : joined
  return `${clipped}${footer}`
}

/** Build a prefilled GitHub new-issue URL; never includes board content or board names. */
export function githubBugIssueUrl({
  text = '',
  title = '',
  stepsToReproduce = '',
  expected = '',
  actual = '',
  severity = null,
  surfaceId = null,
  version = '',
  os = '',
} = {}) {
  const description = String(text || '').trim().slice(0, DESCRIPTION_MAX)
  const issueTitle = titleFromBugText(title || description)
  const metaText = buildMetaLines({ severity, surfaceId, version, os })
  const body = buildBodyContent({ description, stepsToReproduce, expected, actual, metaText })
  const params = new URLSearchParams()
  if (issueTitle) params.set('title', issueTitle)
  params.set('body', body)
  return `${GITHUB_BUG_ISSUE_BASE}?${params.toString()}`
}
