#!/usr/bin/env node
/**
 * Code health ratchet: product code may not get harder to change.
 *
 * Health here is one number per function: its complexity, the count of
 * separate paths through it (every `if`, loop and `&&` adds one). Agents and
 * people both break complicated functions more often than simple ones.
 *
 * The rule for a pull request, on the product files it touches, compared with
 * the same file measured on the base commit (main):
 *   - a file with no function over LIMIT must stay that way,
 *   - a file that is already over may stay where it is, but its worst function
 *     may not get worse and it may not gain another function over LIMIT,
 *   - equal or better passes. A gain holds by itself: the next PR is measured
 *     against the improved code on main.
 *
 * The check fails only on a regression. The allowance is the code on the base
 * commit, so a PR cannot raise its own limit. A PR that really must make a file
 * worse says so in its body: `Health: worse — <why>`.
 *
 * scripts/health-baseline.json records the files that are over, for people and
 * the numbers page. When it is behind the code the check says so as a notice,
 * never as a failure: `npm run check:health -- --update` refreshes it.
 *
 *   npm run check:health                    summary of the whole repo
 *   npm run check:health -- --update        rewrite the baseline from the code
 *   node scripts/check-health.mjs --base <sha> [--head <sha>] [--body-file <file>]
 *
 * Base and head are found by scripts/pr-compare-point.mjs, as in the other PR checks.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { comparePoint } from './pr-compare-point.mjs'
import { PRODUCT_DIRS } from './check-test-lock.mjs'

async function loadSimplicityMetrics() {
  try {
    return await import('./simplicity-metrics.mjs')
  } catch {
    return null
  }
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** A function above this many paths is over. */
export const LIMIT = 15

export const BASELINE_FILE = 'scripts/health-baseline.json'

const SOURCE = /\.(js|jsx|mjs)$/
const UNIT_TEST = /\.test\.(js|jsx|mjs)$/

/** Product code this check measures: the same folders the test lock calls product code. */
export const isMeasured = (file) => PRODUCT_DIRS.some((dir) => file.startsWith(dir)) && SOURCE.test(file) && !UNIT_TEST.test(file)

// "Health: worse" plus a reason of a few words, on its own line.
const DECLARED = /^\s*Health:\s*worse\s*[—–:-]\s*\S.{8,}$/im

const HEALTHY = Object.freeze({ max: 0, over: 0 })

/** Reduce one file's function complexities to { max, over }. */
export function summarize(complexities = [], limit = LIMIT) {
  return {
    max: complexities.reduce((worst, c) => Math.max(worst, c), 0),
    over: complexities.filter((c) => c > limit).length,
  }
}

/**
 * Where a file stands, by how many of its functions are over the limit.
 * The count tracks how hard a file is to change better than its single worst
 * function does: one complex function in a clean file is a small problem,
 * several are a big one.
 */
export const BANDS = Object.freeze([
  { name: 'healthy', label: 'Healthy', test: (over) => over === 0, means: 'no function over the limit' },
  { name: 'watch', label: 'Watch', test: (over) => over === 1, means: 'one function over' },
  { name: 'unhealthy', label: 'Unhealthy', test: (over) => over === 2 || over === 3, means: 'two or three over' },
  { name: 'critical', label: 'Critical', test: (over) => over >= 4, means: 'four or more over' },
])

export const bandOf = (health) => BANDS.find((band) => band.test(health.over)).name

/** How many files sit in each band: { healthy, watch, unhealthy, critical }. */
export function countBands(healthByFile = {}) {
  const counts = Object.fromEntries(BANDS.map((band) => [band.name, 0]))
  for (const health of Object.values(healthByFile)) counts[bandOf(health)]++
  return counts
}

/** Files that most need work: most over-limit functions first, then the worst function. */
export function rankHotspots(healthByFile = {}, count = 10) {
  return Object.entries(healthByFile)
    .filter(([, h]) => h.over > 0)
    .sort(([a, x], [b, y]) => y.over - x.over || y.max - x.max || (a < b ? -1 : 1))
    .slice(0, count)
}

/** A baseline lists only files that are over; everything else is healthy. */
export const isOver = (health, limit = LIMIT) => health.max > limit

/**
 * What the check says about one PR: { ok, worse, stale, better, how, notice }.
 * `ok` is false only when a file got worse and the PR body does not say why.
 *
 * `files` is a list of { file, was, now, recorded }:
 *   was       what the code measured on the base commit ({ max, over }, or null: new file)
 *   now       what the code measures at head (null: the file is gone)
 *   recorded  what this PR's baseline says (null: not listed)
 */
export function judge(files = [], body = '', limit = LIMIT) {
  const worse = []
  const stale = []
  const better = []
  for (const { file, was, now, recorded } of files) {
    const allowed = was || HEALTHY
    if (!now) {
      if (recorded) stale.push(`${file} is gone but still listed`)
      continue
    }
    const ceiling = Math.max(allowed.max, limit)
    if (now.max > ceiling) worse.push(`${file}: worst function went from ${isOver(allowed, limit) ? allowed.max : `under ${limit + 1}`} to ${now.max} paths`)
    else if (now.over > allowed.over) worse.push(`${file}: ${now.over} functions over ${limit}, was ${allowed.over}`)
    else if (isOver(allowed, limit) && (now.max < allowed.max || now.over < allowed.over)) better.push(`${file}: worst ${allowed.max} → ${now.max}, over ${limit}: ${allowed.over} → ${now.over}`)

    const expected = isOver(now, limit) ? now : null
    const same = expected ? recorded && recorded.max === expected.max && recorded.over === expected.over : !recorded
    if (!same) stale.push(`${file} measures ${expected ? `${expected.max} worst, ${expected.over} over` : 'healthy'}, baseline says ${recorded ? `${recorded.max} worst, ${recorded.over} over` : 'nothing'}`)
  }

  // A baseline that is behind the code is worth fixing, but it is not a regression.
  const notice = stale.length
    ? `${BASELINE_FILE} is behind the code (not a failure):\n  ${stale.join('\n  ')}\nTo refresh it: npm run check:health -- --update, and commit the file.`
    : ''
  const result = (ok, how) => ({ ok, worse, stale, better, how, notice })

  const declared = DECLARED.test(String(body || ''))
  if (worse.length && !declared) {
    return result(false, `This PR makes code harder to change:\n  ${worse.join('\n  ')}\nMove the new logic into its own function. If it truly cannot be avoided, add a line to the PR body: "Health: worse — <why>".`)
  }
  if (worse.length) return result(true, `worse, declared in the PR body: ${worse.join('; ')}`)
  if (better.length) return result(true, `better: ${better.join('; ')}`)
  return result(true, files.length ? `${files.length} product files touched, none got worse` : 'no product code touched')
}

// ── Measuring ───────────────────────────────────────────────────────────────

async function makeEslint() {
  const { ESLint } = await import('eslint')
  return new ESLint({
    cwd: ROOT,
    overrideConfigFile: true,
    allowInlineConfig: false,
    overrideConfig: [{
      files: ['**/*.js', '**/*.jsx', '**/*.mjs'],
      languageOptions: { ecmaVersion: 'latest', sourceType: 'module', parserOptions: { ecmaFeatures: { jsx: true } } },
      linterOptions: { reportUnusedDisableDirectives: 'off' },
      // A threshold of 0 makes ESLint report the number for every function.
      rules: { complexity: ['warn', 0] },
    }],
  })
}

function complexityEntries(result, label) {
  const broken = result.messages.find((m) => m.fatal)
  if (broken) throw new Error(`check-health: cannot read ${label}: ${broken.message}`)
  return result.messages
    .filter((m) => m.ruleId === 'complexity')
    .map((m) => ({ line: m.line, cc: Number(m.message.match(/complexity of (\d+)/)[1]) }))
}

function complexities(result, label) {
  return complexityEntries(result, label).map((entry) => entry.cc)
}

/** Complexity of every function in each file: { file: [numbers] }. */
export async function measure(files) {
  const present = files.filter((file) => fs.existsSync(path.join(ROOT, file)))
  if (!present.length) return {}
  const eslint = await makeEslint()
  const out = {}
  for (const result of await eslint.lintFiles(present)) {
    const file = path.relative(ROOT, result.filePath).split(path.sep).join('/')
    out[file] = complexities(result, file)
  }
  return out
}

/**
 * The same measurement for source text that is not on disk, such as a file as
 * it was on the base commit: { file: [numbers] }. `sources` is { file: text }.
 */
export async function measureText(sources = {}) {
  const entries = Object.entries(sources)
  if (!entries.length) return {}
  const eslint = await makeEslint()
  const out = {}
  for (const [file, text] of entries) {
    const [result] = await eslint.lintText(text, { filePath: path.join(ROOT, file) })
    out[file] = complexities(result, file)
  }
  return out
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

function readArg(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

// The PR body comes from the GitHub event file in CI, or --body-file locally.
function readBody() {
  const file = readArg('--body-file')
  if (file) return fs.readFileSync(file, 'utf8')
  const event = process.env.GITHUB_EVENT_PATH
  if (!event || !fs.existsSync(event)) return ''
  return JSON.parse(fs.readFileSync(event, 'utf8')).pull_request?.body || ''
}

const parseBaseline = (text) => JSON.parse(text).files || {}

/** A file's text on a commit, or null when it did not exist there. */
function showAt(rev, file) {
  try {
    return execFileSync('git', ['show', `${rev}:${file}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
  } catch { return null }
}

function baselineOnDisk() {
  const file = path.join(ROOT, BASELINE_FILE)
  return fs.existsSync(file) ? parseBaseline(fs.readFileSync(file, 'utf8')) : {}
}

/** Product files a PR touches, each with the path it had on the base commit. */
export function parseTouched(nameStatus = '') {
  const touched = []
  for (const line of String(nameStatus).split('\n').filter(Boolean)) {
    const [status, first, second] = line.split('\t')
    const file = second || first
    // A renamed file keeps the allowance it had under its old name.
    const from = status[0] === 'R' ? first : file
    if (isMeasured(file)) touched.push({ file, from, gone: status[0] === 'D' })
    else if (status[0] === 'R' && isMeasured(first)) touched.push({ file: first, from: first, gone: true })
  }
  return touched
}

async function checkPullRequest(base, head) {
  const left = comparePoint(git, base, head)
  const touched = parseTouched(git(['diff', '--name-status', '-M', left, head, '--']))
  // The allowance is the code itself on the base commit, under its old name if renamed.
  const before = {}
  for (const { from } of touched) {
    const text = showAt(left, from)
    if (text !== null) before[from] = text
  }
  const measuredBefore = await measureText(before)
  const recorded = baselineOnDisk()
  const measured = await measure(touched.filter((t) => !t.gone).map((t) => t.file))
  const files = touched.map(({ file, from, gone }) => ({
    file,
    was: measuredBefore[from] ? summarize(measuredBefore[from]) : null,
    now: gone ? null : summarize(measured[file]),
    recorded: recorded[file] || null,
  }))
  return judge(files, readBody())
}

function productFiles() {
  return git(['ls-files', '--', ...PRODUCT_DIRS]).split('\n').filter(isMeasured)
}

async function measureWithLines(files) {
  const present = files.filter((file) => fs.existsSync(path.join(ROOT, file)))
  if (!present.length) return {}
  const eslint = await makeEslint()
  const out = {}
  for (const result of await eslint.lintFiles(present)) {
    const file = path.relative(ROOT, result.filePath).split(path.sep).join('/')
    out[file] = complexityEntries(result, file)
  }
  return out
}

async function measureRepo() {
  const entriesByFile = await measureWithLines(productFiles())
  const health = Object.fromEntries(
    Object.entries(entriesByFile).map(([file, entries]) => [file, summarize(entries.map((e) => e.cc))]),
  )
  const functions = Object.values(entriesByFile).reduce((sum, list) => sum + list.length, 0)
  const simplicityMod = await loadSimplicityMetrics()
  const simplicity = simplicityMod
    ? simplicityMod.measureSimplicity(ROOT, Object.keys(entriesByFile), entriesByFile)
    : null
  const limits = simplicityMod
    ? { cog: simplicityMod.COG_LIMIT, redMi: simplicityMod.RED_MI_LIMIT }
    : null
  return { health, functions, simplicity, limits }
}

function writeBaseline(health) {
  const files = Object.fromEntries(Object.entries(health).filter(([, h]) => isOver(h)).sort(([a], [b]) => (a < b ? -1 : 1)))
  const lines = Object.entries(files).map(([file, h]) => `    ${JSON.stringify(file)}: { "max": ${h.max}, "over": ${h.over} }`)
  fs.writeFileSync(path.join(ROOT, BASELINE_FILE), `{\n  "limit": ${LIMIT},\n  "files": {\n${lines.join(',\n')}\n  }\n}\n`)
  return Object.keys(files).length
}

function printSummary({ health, functions, simplicity, limits }) {
  const total = Object.keys(health).length
  const functionsOver = Object.values(health).reduce((sum, h) => sum + h.over, 0)
  const counts = countBands(health)
  console.log(`check-health: ${total} product files, ${functions} functions, limit ${LIMIT} paths per function`)
  console.log(`  functions over ${LIMIT}: ${functionsOver} of ${functions} (${(100 * functionsOver / functions).toFixed(1)}%)`)
  console.log('  files by band:')
  for (const band of BANDS) {
    const n = counts[band.name]
    console.log(`    ${band.label.padEnd(9)} ${String(n).padStart(4)}  ${String(Math.round(100 * n / total)).padStart(3)}%  ${band.means}`)
  }
  console.log('  files that most need work (functions over the limit, worst function):')
  for (const [file, h] of rankHotspots(health)) console.log(`    ${String(h.over).padStart(3)} over, worst ${String(h.max).padStart(3)} paths  ${file}`)
  if (simplicity && limits) {
    console.log('  advisory simplicity (does not gate CI):')
    console.log(`    local cognitive > ${limits.cog}:  ${simplicity.cogOver15} of ${simplicity.functions} (${simplicity.cogExcess} excess, worst ${simplicity.maxCog})`)
    console.log(`    maintainability index: ${simplicity.locWeightedMi} LOC-weighted (${simplicity.redMiCount} functions < ${limits.redMi} Red)`)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const base = readArg('--base')
  if (base) {
    const result = await checkPullRequest(base, readArg('--head') || 'HEAD')
    console.log(`check-health: ${result.ok ? 'ok' : 'FAIL'} — ${result.how}`)
    if (result.notice) {
      console.log(`check-health: note — ${result.notice}`)
      // In CI, also show the note on the PR's checks page without failing the job.
      if (process.env.GITHUB_ACTIONS) console.log(`::notice title=check-health::${result.notice.replace(/\n/g, '%0A')}`)
    }
    process.exit(result.ok ? 0 : 1)
  }
  const repo = await measureRepo()
  if (process.argv.includes('--update')) console.log(`check-health: wrote ${BASELINE_FILE}, ${writeBaseline(repo.health)} files over the limit`)
  printSummary(repo)
}
