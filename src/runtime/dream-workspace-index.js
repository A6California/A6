import { readFile, stat } from 'node:fs/promises'
import { displayInboxTitle } from '../lib/home-board.js'
import { productCanvasId } from '../storage/store.js'
import { workspaceIndexToc, writeWorkspaceIndex } from '../vault/dream-artifacts.js'
export { workspaceIndexToc }
import { listDreamNoteKeys, noteSections, readDreamNote } from '../vault/dream-notes.js'
import { machineTimeZone } from '../vault/schedules.js'
import { boardDisplayTitle } from './board-title.js'
import { localDay } from './dream-days.js'
import { readSavedSkills } from './saved-skills.js'
import { boardFiles } from './workspace-search.js'

/**
 * Deterministic Workspace Index compiler (0 LLM calls).
 *
 * Scans active boards, recent daily notes' open threads, and saved skills into
 * a structured vault file (`memory/workspace-index.md`) mounted in `canvas_bash`
 * at `/canvases/memory/index.md`. Em gets only a tiny Table of Contents in the
 * live prompt and reads the full map on demand in one tool call.
 */

const MAX_BOARD_BYTES = 5 * 1024 * 1024
const MAX_PROJECTS = 30
const MAX_DAILIES = 14
const MAX_SNIPPETS = 4
const MAX_SNIPPET_CHARS = 75
const MAX_TOPICS = 6
const MAX_OPEN_THREADS = 8

const INDEX_TEXT_FIELDS = ['title', 'label', 'text', 'content', 'htmlContent', 'caption', 'description']

const BOILERPLATE_SNIPPET_RE = /^(frame|board journal|references|reference|images|image|visual|placed here for now|today'?s journal note|hello|test|untitled|\d+(\s+items?)?|[-–—>•·]+|->|=>)$/i
const DAILY_EDITION_RE = /\b(?:recipe|edition|briefing)\s+by\s+a6\b|^(?:morning|daily|weekly)\s+(?:briefing|edition|digest)\b/i

const TOPIC_STOPWORDS = new Set([
  'about', 'across', 'after', 'again', 'also', 'already', 'always', 'among', 'another',
  'appear', 'around', 'article', 'background', 'because', 'been', 'before', 'being',
  'below', 'beside', 'between', 'board', 'boards', 'brief', 'briefing', 'bring',
  'canvas', 'could', 'daily', 'does', 'doing', 'done', 'down', 'each', 'empty',
  'even', 'every', 'first', 'frame', 'from', 'good', 'have', 'here', 'http', 'https',
  'image', 'images', 'into', 'item', 'items', 'journal', 'just', 'keep', 'large',
  'last', 'like', 'list', 'make', 'many', 'more', 'most', 'much', 'need', 'next',
  'note', 'notes', 'only', 'other', 'over', 'page', 'pages', 'paper', 'papers',
  'part', 'parts', 'placed', 'recipe', 'reference', 'references', 'same', 'should',
  'show', 'some', 'something', 'start', 'still', 'such', 'take', 'than', 'that',
  'their', 'them', 'then', 'there', 'these', 'they', 'thing', 'things', 'this',
  'those', 'through', 'time', 'today', 'very', 'want', 'well', 'were', 'what',
  'when', 'where', 'which', 'while', 'white', 'black', 'brown', 'blue', 'will',
  'with', 'without', 'work', 'would', 'your', 'monday', 'tuesday', 'wednesday',
  'thursday', 'friday', 'saturday', 'sunday', 'jan', 'feb', 'mar', 'apr', 'may',
  'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'org', 'com', 'www', 'arxiv',
  'abs', 'amp', 'html',
])

const HTML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

export function decodeHtmlEntities(text) {
  return String(text || '').replace(/&(amp|lt|gt|quot|apos|nbsp|#39|#x27);/gi, (match, name) => {
    const key = name.toLowerCase()
    if (key === '#39' || key === '#x27') return "'"
    return HTML_ENTITIES[key] ?? match
  })
}

function trimWordBoundary(text, max) {
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)
  const lastSpace = cut.lastIndexOf(' ')
  const clipped = lastSpace >= Math.floor(max * 0.55) ? cut.slice(0, lastSpace) : cut
  return `${clipped.trimEnd()}…`
}

function cleanInline(text, max = MAX_SNIPPET_CHARS) {
  const flat = decodeHtmlEntities(String(text || '').replace(/<[^>]*>/g, ' '))
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[`#*<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return trimWordBoundary(flat, max)
}

function normalizeKey(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

function shapesOf(doc) {
  return Array.isArray(doc?.shapes) ? doc.shapes : Object.values(doc?.shapes || {})
}

function readingOrder(a, b) {
  return (Number(a?.y) || 0) - (Number(b?.y) || 0) || (Number(a?.x) || 0) - (Number(b?.x) || 0)
}

function shapeIndexParts(shape) {
  const props = shape?.props || {}
  const parts = []
  for (const field of INDEX_TEXT_FIELDS) {
    if (typeof props[field] !== 'string') continue
    const cleaned = cleanInline(props[field], 240)
    if (cleaned) parts.push(cleaned)
  }
  return dedupeByContainment(parts)
}

function dedupeByContainment(items) {
  const kept = []
  for (const raw of items) {
    const norm = normalizeKey(raw)
    if (!norm) continue
    const existingIdx = kept.findIndex((item) => item.norm === norm || item.norm.startsWith(norm) || norm.startsWith(item.norm))
    if (existingIdx === -1) {
      kept.push({ raw, norm })
    } else if (norm.length > kept[existingIdx].norm.length) {
      kept[existingIdx] = { raw, norm }
    }
  }
  return kept.map((item) => item.raw)
}

function isBoilerplateSnippet(text) {
  const trimmed = String(text || '').trim()
  if (trimmed.length < 3) return true
  return BOILERPLATE_SNIPPET_RE.test(trimmed)
}

function selectBoardSnippets(texts, kind) {
  const candidates = dedupeByContainment(texts).filter((text) => !isBoilerplateSnippet(text))
  const nonEdition = kind === 'daily' ? candidates.filter((text) => !DAILY_EDITION_RE.test(text)) : candidates
  const pool = nonEdition.length ? nonEdition : candidates
  return pool.slice(0, MAX_SNIPPETS).map((text) => trimWordBoundary(text, MAX_SNIPPET_CHARS))
}

export function extractTopicWords(text) {
  const cleaned = decodeHtmlEntities(String(text || '').replace(/<[^>]*>/g, ' '))
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^a-z0-9'-]+/g, ' ')
  const words = []
  for (const raw of cleaned.split(/\s+/)) {
    const word = raw.replace(/^['-]+|['-]+$/g, '')
    if (word.length < 3 || /^\d+$/.test(word)) continue
    if (TOPIC_STOPWORDS.has(word)) continue
    words.push(word)
  }
  return words
}

function topKeywords(texts, limit = MAX_TOPICS) {
  const counts = new Map()
  for (const text of texts) {
    for (const token of extractTopicWords(text)) {
      counts.set(token, (counts.get(token) || 0) + 1)
    }
  }
  // Fold simple trailing-s plurals only when the exact singular already appears.
  for (const [word, count] of [...counts.entries()]) {
    if (word.length <= 4 || !word.endsWith('s') || word.endsWith('ss')) continue
    const singular = word.slice(0, -1)
    if (!counts.has(singular)) continue
    counts.set(singular, counts.get(singular) + count)
    counts.delete(word)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([token]) => token)
}

async function readBoardSummary(board, timeZone) {
  const info = await stat(board.file).catch(() => null)
  if (!info || info.size > MAX_BOARD_BYTES) return null
  let doc
  try { doc = JSON.parse(await readFile(board.file, 'utf8')) } catch { return null }
  if (doc?.archived === true) return null

  const surfaceId = productCanvasId(board.kind, board.id)
  const fallback = board.kind === 'daily' ? board.id : 'Untitled'
  const title = cleanInline(boardDisplayTitle(board.kind, doc.title, fallback), 60)
  const sortedShapes = shapesOf(doc).sort(readingOrder)
  const texts = sortedShapes.flatMap((shape) => shapeIndexParts(shape))
  if (!sortedShapes.length && board.kind !== 'home') return null

  const updatedMs = Number(doc.updatedAt) || info.mtimeMs
  const snippets = selectBoardSnippets(texts, board.kind)
  const topicSource = board.kind === 'daily'
    ? texts.filter((text) => !DAILY_EDITION_RE.test(text))
    : texts
  return {
    surfaceId,
    kind: board.kind,
    title,
    updatedMs,
    updatedDay: localDay(new Date(updatedMs), timeZone),
    itemCount: sortedShapes.length,
    snippets,
    topics: topKeywords([title, ...(topicSource.length ? topicSource : texts).slice(0, 40)]),
  }
}

async function collectOpenThreads(vaultRoot) {
  const keys = await listDreamNoteKeys(vaultRoot).catch(() => ({ days: [], weeks: [] }))
  const recentDays = keys.days.slice(-7).reverse()
  const seen = new Set()
  const out = []
  for (const day of recentDays) {
    const note = await readDreamNote(vaultRoot, day).catch(() => null)
    if (!note?.body) continue
    const items = noteSections(note.body).get('open threads / follow-ups') || []
    for (const raw of items) {
      const text = cleanInline(raw, 120)
      const norm = normalizeKey(text)
      if (!text || seen.has(norm)) continue
      seen.add(norm)
      out.push({ day, text })
      if (out.length >= MAX_OPEN_THREADS) return out
    }
  }
  return out
}

function formatBoardLine(board) {
  const preview = board.snippets.length ? `: ${board.snippets.join(' · ')}` : ''
  const topics = board.topics.length ? ` [topics: ${board.topics.join(', ')}]` : ''
  return `- **${board.title}** (\`/canvases/${board.surfaceId}.md\`, ${board.updatedDay}, ${board.itemCount} items)${preview}${topics}`
}

function renderIndexBody({ projects, dailies, home, openThreads, skills }) {
  const blocks = [
    '# Workspace Index',
    'Compiled navigation map of active boards, topics, and open threads. Read the linked `/canvases/<board>.md` file for live truth.',
  ]
  if (projects.length) {
    blocks.push(`## Project boards (${projects.length})\n${projects.map(formatBoardLine).join('\n')}`)
  }
  if (home) {
    blocks.push(`## ${displayInboxTitle(home.title)}\n${formatBoardLine(home)}`)
  }
  if (dailies.length) {
    blocks.push(`## Recent daily boards (${dailies.length})\n${dailies.map(formatBoardLine).join('\n')}`)
  }
  if (openThreads.length) {
    blocks.push(`## Open threads\n${openThreads.map((t) => `- [${t.day}] ${t.text}`).join('\n')}`)
  }
  if (skills.length) {
    const lines = skills.map((s) => `- ${s.name}: ${cleanInline(s.description || 'saved skill', 90)}`)
    blocks.push(`## Saved skills (${skills.length})\n${lines.join('\n')}`)
  }
  return blocks.join('\n\n')
}

/**
 * Compile and write `memory/workspace-index.md` deterministically (0 LLM calls).
 */
export async function rebuildWorkspaceIndex({
  vaultRoot,
  now = new Date(),
  timeZone = machineTimeZone(),
  write = true,
} = {}) {
  const files = await boardFiles(vaultRoot).catch(() => [])
  const summaries = (await Promise.all(files.map((board) => readBoardSummary(board, timeZone)))).filter(Boolean)

  const projects = summaries
    .filter((b) => b.kind === 'project')
    .sort((a, b) => b.updatedMs - a.updatedMs)
    .slice(0, MAX_PROJECTS)
  const dailies = summaries
    .filter((b) => b.kind === 'daily')
    .sort((a, b) => b.surfaceId.localeCompare(a.surfaceId))
    .slice(0, MAX_DAILIES)
  const home = summaries.find((b) => b.kind === 'home' && b.itemCount > 0) || null

  const [openThreads, skills] = await Promise.all([
    collectOpenThreads(vaultRoot),
    readSavedSkills(vaultRoot).catch(() => []),
  ])
  const enabledSkills = skills.filter((s) => s.enabled !== false)
  const body = renderIndexBody({ projects, dailies, home, openThreads, skills: enabledSkills })

  const counts = {
    projects: projects.length,
    dailies: dailies.length,
    openThreads: openThreads.length,
    skills: enabledSkills.length,
  }
  if (!write) return { status: 'dry-run', counts, body, chars: body.length }
  const written = await writeWorkspaceIndex(vaultRoot, {
    meta: {
      updated_at: (now instanceof Date ? now : new Date(now)).toISOString(),
      projects: counts.projects,
      dailies: counts.dailies,
      open_threads: counts.openThreads,
    },
    body,
  })
  return { ...written, counts, body }
}
