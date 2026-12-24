import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The assistant is Em and the product is A6. The old name stays only where it
 * keeps old data, old links or old settings working. Each rename phase lowers
 * this list; anything else that says the old name fails here.
 *
 * Phase 1: identifiers, comments, test titles, events, CSS classes, test ids.
 * Phase 2: file and folder names (and the import paths that name them).
 * Phase 3: /api/<old>/* routes.
 * Phase 4: stored data, storage keys, status fields, env vars.
 */
const PHASE = 1

const ROOT = join(import.meta.dirname, '..')
const OLD = ['m', 'u', 's', 'e'].join('')
const CASES = [OLD, OLD[0].toUpperCase() + OLD.slice(1), OLD.toUpperCase()].join('|')
const TOKEN = new RegExp(`[\\w$./:@#-]*(?:${CASES})(?!um)[\\w$./:@#-]*`, 'g')
const SELF = 'test/legacy-name-guard.test.js'

const SKIP_FILE = [
  /^docs\//,
  /\.(png|jpe?g|gif|ico|icns|webp|woff2?|ttf|pdf|zip|dmg)$/i,
  /^package-lock\.json$/,
  /(^|\/)[^/]*\.md$/,
]
const KEEP_MARKDOWN = /^server\/agent-v2\/skills\/.*\.md$/

/** Kept for good: these read or reject the old name on purpose. */
const LEGACY = [
  { file: /^shared\/assistantName\.js$/, line: /LEGACY_ASSISTANT_NAMES? =|Muse\/Waffle|legacy identifier/, why: 'old assistant name users may still have saved' },
  { file: /./, line: /Do not introduce yourself as M/, why: 'stops the model calling itself the old name' },
  { file: /^src\/runtime\/em-labels(\.test)?\.js$/, line: /./, why: 'renames old bylines on stored jobs' },
  { file: /^src\/runtime\/openaiCompatible\.js$/, line: /hawkhill\)\$\/i/, why: 'rejects the old hosted model alias' },
  { file: /^src\/runtime\/openaiCompatible\.test\.js$/, line: /'Muse'|such as Muse/, why: 'pins the old hosted model alias' },
  { file: /^server\/agent-v2\/loop\.test\.js$/, line: /valid model ID|model Muse\)/, why: 'pins the old hosted model alias error' },
  { file: /^test\/muse-runtime\.test\.js$|^test\/em-runtime\.test\.js$/, line: /'Muse'|MUSE_MODEL=Muse|valid model ID/, why: 'pins the old hosted model alias' },
  { file: /^\.env\.example$/, line: /Never set this to "Muse"/, why: 'the bad model slug is still the old name' },
  { file: /\.test\.js$/, line: /not\.toMatch\(\/\\bMuse\\b\/\)/, why: 'asserts the old name is gone' },
]

/** Phase 4: values written to disk, the browser or the environment. */
const ENV_NAMES = new Set([
  'A6_LIVE_MUSE', 'MUSE_BUDGET_MODEL', 'MUSE_CONSEQUENTIAL_POLICY', 'MUSE_CONSEQUENTIAL_POLICY_USER_IDS',
  'MUSE_CRITIC_MODEL', 'MUSE_FAST_VISUAL_MODEL', 'MUSE_JOBS_AUTO_START_WORKFLOW', 'MUSE_JOBS_DEFAULT_RUNNER',
  'MUSE_JOBS_FORCE_INLINE_WORKFLOW', 'MUSE_JOBS_WORKFLOW_DISABLED', 'MUSE_JOBS_WORKFLOW_ENABLED', 'MUSE_JOB_SYNTH_MODEL',
  'MUSE_LONG_RUN_ESPEN_USER_ID', 'MUSE_MEMORY_MODEL', 'MUSE_MILESTONE_CHAPTERS', 'MUSE_MODEL', 'MUSE_TURN_DEBUG',
  'MUSE_V2_MODEL', 'MUSE_V2_PROMPT_CANDIDATE', 'MUSE_V2_RESEARCH_COMPOSER',
  'MUSE_V2_RESEARCH_EXTRACT_MODEL', 'MUSE_V2_RESEARCH_PLAN_MODEL', 'MUSE_V2_RESEARCH_SEARCH_ENGINE',
  'MUSE_V2_RESEARCH_SEARCH_MODEL', 'MUSE_V2_RESEARCH_SYNTH_MODEL', 'MUSE_V2_RESEARCH_WRITE_MODEL', 'MUSE_V2_TRIAL_MODEL',
  'MUSE_V2_TRIAL_MODEL_USER_IDS', 'MUSE_V2_TRIAL_PROMPT_CANDIDATE', 'MUSE_V2_TRIAL_PROMPT_USER_IDS',
  'MUSE_VISUAL_DIAGNOSTIC_MODEL', 'MUSE_WATCHER_JUDGE_MODEL', 'MUSE_WATCHER_MODEL', 'MUSE_WATCHER_VISION_MODEL',
  'MUSE_WORK_POSTURE_SHADOW',
])
const STORAGE_KEY = /^(a6:muse-(open|greeted|conversation(:.*)?)|muse-(job|jobs-pending|image-grid-slot|recipe-jobs|active-task)(:.*)?|muse-task:.*|muse-board|muse-turns(\.jsonl)?)\$?$/
const DATA_LINE = /\b(author|createdBy|lastSourceEditBy|actor|AUTHOR_[A-Z]+)\b[^\n]*['"]muse['"]|['"]muse['"][^\n]*\b(author|createdBy)\b|toBe\('muse'\)|=== 'muse'/
const STATUS_FILE = /^(src\/runtime\/(http|home-http|keys)\.js|src\/pages\/homeDeskText\.js|src\/pages\/EmSettings\.jsx|src\/services\/museLocalClient\.js|src\/components\/MusePanel\.jsx|src\/commands\/doctor\.js|src\/canvas-engine\/core\/runtimeHealth(\.test)?\.js|test\/.*\.test\.js|src\/.*\.test\.js|tests\/playwright\/.*\.spec\.js)$/
const STATUS_TOKEN = /^(\.\.\.|\w*\??\.)?(muse(\.muse)?[:,]?|museTurns(Path)?)$/

function stripEnvPrefix(token) {
  return token.replace(/^(process\.env\.|t\.ctx\.env\.|ctx\.env\.|env\.|\.)/, '').replace(/[:,.]$/, '')
}

function pending(token, file, line) {
  const pathLike = /\.(m?js|jsx|cjs|css|json|jsonl|md|png|html)\b/.test(token)
    || /^(\.\.?\/|\/?api\/)/.test(token)
    || /(^|\/)(server|src|shared|test|tests|docs|scripts|desktop|bin)\//.test(token)
    || /\/$/.test(token)
  if (PHASE < 2 && pathLike) return 'phase 2: file path'
  if (PHASE < 3 && token.includes(`/api/${OLD}`)) return 'phase 3: route'
  if (PHASE < 4) {
    if (ENV_NAMES.has(stripEnvPrefix(token))) return 'phase 4: env var'
    if (STORAGE_KEY.test(token.replace(/^['"`]|['"`]$/g, '').replace(/^kv\//, ''))) return 'phase 4: storage key'
    if (/^muse$/.test(token) && DATA_LINE.test(line)) return 'phase 4: board data value'
    if (STATUS_FILE.test(file) && STATUS_TOKEN.test(token)) return 'phase 4: status field'
  }
  return null
}

const WALK_SKIP = new Set([
  'node_modules', '.git', 'dist', 'release', 'test-results', 'playwright-report', 'coverage',
])

function walkRepoFiles(dir = ROOT, out = []) {
  for (const name of readdirSync(dir)) {
    if (WALK_SKIP.has(name) || name.startsWith('tmp-')) continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walkRepoFiles(full, out)
    else out.push(relative(ROOT, full).replace(/\\/g, '/'))
  }
  return out
}

function trackedFiles() {
  let files
  try {
    files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n')
      .filter(Boolean)
  } catch {
    files = walkRepoFiles()
  }
  return files
    .filter((file) => file !== SELF)
    .filter((file) => KEEP_MARKDOWN.test(file) || !SKIP_FILE.some((re) => re.test(file)))
}

export function findLegacyNameUses() {
  const found = []
  for (const file of trackedFiles()) {
    let text
    try { text = readFileSync(join(ROOT, file), 'utf8') } catch { continue }
    if (!text.toLowerCase().includes(OLD)) continue
    text.split('\n').forEach((line, index) => {
      if (LEGACY.some((rule) => rule.file.test(file) && rule.line.test(line))) return
      for (const match of line.matchAll(TOKEN)) {
        let token = match[0]
        let column = match.index
        if (token.startsWith('/') && line[column - 1] === '<') {
          token = token.slice(1)
          column += 1
        }
        if (pending(token, file, line)) continue
        found.push({ file, line: index + 1, column, token })
      }
    })
  }
  return found
}

describe('legacy name guard', () => {
  it(`no old assistant name outside the phase ${PHASE} allowlist`, () => {
    const found = findLegacyNameUses().map((use) => `${use.file}:${use.line}: ${use.token}`)
    expect(found.slice(0, 40), `${found.length} uses left`).toEqual([])
  })
})
