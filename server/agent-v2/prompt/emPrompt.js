/**
 * Em's prompt, from one file: server/agent-v2/prompt/em-prompt.md.
 *
 * The file is the source of truth for what Em reads every turn (Em Policy applies it).
 * Its <!-- notes --> say why each section and rule is there; they are for people and are
 * stripped here, so Em never sees them. Placeholders are filled per turn:
 *   {{name}}              the assistant's name (Em unless renamed)
 *   {{capability_table}}  what each capability takes and gives (capabilities/toolMap.js)
 *   {{skills_list}}       the skills this turn can load (skills/index.js)
 *   {{live_board}}        marks where the per-turn half goes; the stable half ends there
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DEFAULT_ASSISTANT_NAME, normalizeAssistantName } from '../../../shared/assistantName.js'

const FILE = new URL('./em-prompt.md', import.meta.url)
// The empowered profile's own file (A6_EM_PROFILE=empowered): a trial arm, the skills prompt stays the control.
const EMPOWERED_FILE = new URL('./em-prompt-empowered.md', import.meta.url)
let cached = null
let cachedEmpowered = null

/** The empowered profile's prompt file as written. */
export function readEmpoweredPromptFile() {
  if (cachedEmpowered == null) cachedEmpowered = readFileSync(EMPOWERED_FILE, 'utf8')
  return cachedEmpowered
}

/** The file as written, notes included. */
export function readEmPromptFile() {
  if (cached == null) cached = readFileSync(FILE, 'utf8')
  return cached
}

/** "v2.2" from the file's first note ("EM PROMPT · v2.2 · ..."). */
export function emPromptVersion(text = readEmPromptFile()) {
  return text.match(/EM PROMPT\s*·\s*(v[\d.]+)/)?.[1] || 'unknown'
}

/**
 * Which prompt a profile's turn read, for feedback rows and the turn journal: "em-skills-v2.2-1a2b3c4d".
 * The hash is of the file as written, so any edit shows, bumped or not.
 */
export function emPromptStamp(profileId) {
  const id = profileId === 'empowered' ? 'empowered' : 'skills'
  const text = id === 'empowered' ? readEmpoweredPromptFile() : readEmPromptFile()
  const version = emPromptVersion(text)
  const hash = createHash('sha256').update(text).digest('hex').slice(0, 8)
  return ['em', id, ...(version === 'unknown' ? [] : [version]), hash].join('-')
}

/** The text Em reads: notes stripped, placeholders filled, blank runs collapsed. */
export function buildEmPrompt({ assistantName = DEFAULT_ASSISTANT_NAME, capabilityTable = '', skillsList = '', text = readEmPromptFile() } = {}) {
  const name = normalizeAssistantName(assistantName)
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .split('{{live_board}}')[0]
    .replaceAll('{{name}}', name)
    .replace('{{capability_table}}', capabilityTable)
    .replace('{{skills_list}}', skillsList)
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
