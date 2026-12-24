#!/usr/bin/env node
/**
 * Layer ratchet: product code may not gain an import that goes the wrong way.
 *
 * Code health (scripts/check-health.mjs) measures how tangled one function is.
 * This check measures the shape of the whole: which part of A6 imports which.
 * Each product file belongs to one layer, by its folder (LAYERS), and each
 * layer may import only the layers listed for it (MAY_IMPORT):
 *
 *   host     desktop/, bin/, src/cli.js          may import anything
 *   app      the window: pages, panels, hooks    kernel, board, core
 *   runtime  the local server                    kernel, core, places, em
 *   em       Em's loop, tools and skills         kernel, core, places
 *   board    the canvas engine                   kernel, core
 *   core     board rules with no UI in them      kernel
 *   places   vault files and the index           kernel
 *   kernel   small shared helpers                nothing above it
 *
 * `core` is the board core: the files in src/canvas-engine that say what a
 * board is (shapes, sizes, text, layout rules) and need no window to run. They
 * are named one by one in scripts/board-core.json, because they still sit
 * beside the canvas UI. Em and the local server may use the board core, not the
 * rest of the canvas engine. A board core file must stay pure: no React, no
 * store, no page (`document`, `window`), no Node built-ins. That part has no
 * list of exceptions. To add a file to the core, add its path to the file.
 *
 * An import outside that list is a wrong-way import. The ones that exist today
 * are listed one by one in scripts/layers-baseline.json. The rule for a pull
 * request is per import, not a total:
 *   - a wrong-way import that is not on the list of the base commit fails,
 *     even when the same PR removes another one,
 *   - one that is on the list may stay, and a file that is renamed keeps its
 *     entries under the new name,
 *   - removing one always passes. The list only gets shorter.
 *
 * The allowance is the list on the base commit, so a PR cannot extend its own.
 * A PR that really must add one says so in its body, `Layers: worse — <why>`,
 * and adds the line to the list with `npm run check:layers -- --update`.
 *
 *   npm run check:layers                    summary of the whole repo
 *   npm run check:layers -- --update        rewrite the list from the code
 *   node scripts/check-layers.mjs --base <sha> [--head <sha>] [--body-file <file>]
 *
 * Imports are read from the source text: static imports, re-exports,
 * `require()` and `import()` with a literal path. Test files are not measured.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { comparePoint } from './pr-compare-point.mjs'
import { PRODUCT_DIRS } from './check-test-lock.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const BASELINE_FILE = 'scripts/layers-baseline.json'
export const BOARD_CORE_FILE = 'scripts/board-core.json'

function readBoardCore() {
  const file = path.join(ROOT, BOARD_CORE_FILE)
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).files || [] : []
}

/** The board core, as listed on disk. */
export const BOARD_CORE = new Set(readBoardCore())

const SOURCE = /\.(js|jsx|mjs|cjs)$/
const UNIT_TEST = /\.test\.(js|jsx|mjs)$/

/** Product code this check reads: the folders the test lock calls product code, tests left out. */
export const isMeasured = (file) => PRODUCT_DIRS.some((dir) => file.startsWith(dir)) && SOURCE.test(file) && !UNIT_TEST.test(file)

/** Each layer and the folders in it. The first match wins, so `app` (the rest of src/) is last. */
export const LAYERS = Object.freeze([
  { name: 'host', test: (f) => f.startsWith('desktop/') || f.startsWith('bin/') || f === 'src/cli.js' },
  { name: 'kernel', test: (f) => /^(shared|src\/lib|src\/utils|src\/config)\//.test(f) },
  { name: 'core', test: (f) => BOARD_CORE.has(f) },
  { name: 'board', test: (f) => f.startsWith('src/canvas-engine/') },
  { name: 'places', test: (f) => /^src\/(vault|storage|index)\//.test(f) },
  { name: 'em', test: (f) => f.startsWith('server/') || f.startsWith('routes/') },
  { name: 'runtime', test: (f) => /^src\/(runtime|sync|editions|commands)\//.test(f) },
  { name: 'app', test: (f) => f.startsWith('src/') },
])

/** The layers each layer may import. A layer may always import itself. */
export const MAY_IMPORT = Object.freeze({
  host: ['app', 'runtime', 'em', 'board', 'core', 'places', 'kernel'],
  app: ['board', 'core', 'kernel'],
  runtime: ['em', 'core', 'places', 'kernel'],
  em: ['core', 'places', 'kernel'],
  board: ['core', 'kernel'],
  core: ['kernel'],
  places: ['kernel'],
  kernel: [],
})

export const layerOf = (file) => LAYERS.find((layer) => layer.test(file))?.name || null

const allowedBetween = (from, to) => from === to || MAY_IMPORT[from].includes(to)

// ── Reading imports ─────────────────────────────────────────────────────────

const stripComments = (source) => source
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')

const IMPORT_PATTERNS = [
  /\bimport\s+(?:[^'"()]*?\s+from\s+)?['"]([^'"]+)['"]/g,
  /\bexport\s+[^'"]*?\s+from\s+['"]([^'"]+)['"]/g,
  /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
]

/** Every path a file imports, as written. Package imports (no leading dot) are left out. */
export function importsOf(source = '') {
  const text = stripComments(String(source))
  const found = new Set()
  for (const pattern of IMPORT_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      if (match[1].startsWith('.')) found.add(match[1])
    }
  }
  return [...found]
}

const TRY_SUFFIXES = ['', '.js', '.jsx', '.mjs', '.cjs', '/index.js', '/index.jsx']

/** The repo file an import path points at, or null when it is not a file we know. */
export function resolveImport(from, spec, files) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec.replace(/\?.*$/, '')))
  for (const suffix of TRY_SUFFIXES) {
    if (files.has(base + suffix)) return base + suffix
  }
  return null
}

/** Imports between measured files: { file: [files it imports] }. `read(file)` returns the source text. */
export function buildGraph(files, read) {
  const known = new Set(files)
  const graph = {}
  for (const file of files) {
    graph[file] = importsOf(read(file))
      .map((spec) => resolveImport(file, spec, known))
      .filter((target) => target && target !== file)
  }
  return graph
}

export const keyOf = (from, to) => `${from} -> ${to}`

/** Every import that crosses layers against MAY_IMPORT, sorted: [{ key, from, to, fromLayer, toLayer }]. */
export function wrongWayImports(graph = {}) {
  const out = []
  for (const [from, targets] of Object.entries(graph)) {
    const fromLayer = layerOf(from)
    for (const to of new Set(targets)) {
      const toLayer = layerOf(to)
      if (fromLayer && toLayer && !allowedBetween(fromLayer, toLayer)) out.push({ key: keyOf(from, to), from, to, fromLayer, toLayer })
    }
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : 1))
}

/** How many imports cross from one layer to another: { 'board -> app': 29, ... }. */
export function countByPair(imports = []) {
  const counts = {}
  for (const { fromLayer, toLayer } of imports) {
    const pair = `${fromLayer} -> ${toLayer}`
    counts[pair] = (counts[pair] || 0) + 1
  }
  return counts
}

// ── The board core stays pure ───────────────────────────────────────────────

const IMPURE = [
  [/\b(?:from|import|require\()\s*['"](?:react|react-dom|zustand)(?:\/[^'"]*)?['"]/, 'imports React or the store library'],
  [/\b(?:from|import|require\()\s*['"](?:node:[^'"]+|fs|path|child_process)['"]/, 'imports a Node built-in'],
  [/\b(?:document|window|navigator|localStorage)\s*[.[]/, 'uses the page (document, window, navigator or localStorage)'],
]

/** Why a file cannot be board core, or '' when it can. */
export function impureReason(file, source = '') {
  if (file.endsWith('.jsx')) return 'is a React component file'
  const text = stripComments(String(source))
  return IMPURE.find(([pattern]) => pattern.test(text))?.[1] || ''
}

/** Listed board core files that are gone or no longer pure: ['<file>: <why>']. */
export function boardCoreProblems(core = [], known = new Set(), read = () => '') {
  const out = []
  for (const file of [...core].sort()) {
    if (!known.has(file)) out.push(`${file}: is on the list but not in the repo (renamed or removed? update ${BOARD_CORE_FILE})`)
    else {
      const why = impureReason(file, read(file))
      if (why) out.push(`${file}: ${why}`)
    }
  }
  return out
}

// ── Judging a pull request ──────────────────────────────────────────────────

// "Layers: worse" plus a reason of a few words, on its own line.
const DECLARED = /^\s*Layers:\s*worse\s*[—–:-]\s*\S.{8,}$/im

/** Baseline keys under the names the files have now: `renames` is { oldPath: newPath }. */
export function carryRenames(keys = [], renames = {}) {
  return keys.map((key) => {
    const [from, to] = key.split(' -> ')
    return keyOf(renames[from] || from, renames[to] || to)
  })
}

/**
 * What the check says about one PR: { ok, added, removed, how, notice }.
 *
 *   now       the wrong-way imports in the code at head (keys)
 *   allowed   the list on the base commit, renames carried over (keys)
 *   recorded  the list this PR has on disk (keys)
 */
export function judge({ now = [], allowed = [], recorded = [], body = '' } = {}) {
  const allowedSet = new Set(allowed)
  const nowSet = new Set(now)
  const added = now.filter((key) => !allowedSet.has(key))
  const removed = allowed.filter((key) => !nowSet.has(key))
  const recordedSet = new Set(recorded)
  const behind = now.filter((key) => !recordedSet.has(key)).length + recorded.filter((key) => !nowSet.has(key)).length
  const notice = behind
    ? `${BASELINE_FILE} is behind the code by ${behind} line${behind === 1 ? '' : 's'} (not a failure). To refresh it: npm run check:layers -- --update, and commit the file.`
    : ''
  const result = (ok, how) => ({ ok, added, removed, how, notice })

  if (added.length && !DECLARED.test(String(body || ''))) {
    return result(false, `This PR adds ${added.length} import${added.length === 1 ? '' : 's'} that go the wrong way between layers:\n  ${added.join('\n  ')}\nMove the shared code down to the layer both sides may import (see the table at the top of scripts/check-layers.mjs). If it truly cannot be avoided, add a line to the PR body: "Layers: worse — <why>".`)
  }
  if (added.length) return result(true, `worse, declared in the PR body: ${added.join('; ')}`)
  if (removed.length) return result(true, `better: ${removed.length} wrong-way import${removed.length === 1 ? '' : 's'} gone, ${now.length} left`)
  return result(true, `no new wrong-way import, ${now.length} on the list`)
}

// ── Measuring the repo ──────────────────────────────────────────────────────

export function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

export function readArg(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

// The PR body comes from the GitHub event file in CI, or --body-file locally.
export function readBody() {
  const file = readArg('--body-file')
  if (file) return fs.readFileSync(file, 'utf8')
  const event = process.env.GITHUB_EVENT_PATH
  if (!event || !fs.existsSync(event)) return ''
  return JSON.parse(fs.readFileSync(event, 'utf8')).pull_request?.body || ''
}

export function productFiles() {
  return git(['ls-files', '--', ...PRODUCT_DIRS]).split('\n').filter(isMeasured)
}

const readFromDisk = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8')

/** What is wrong with the board core on disk, as lines to print. Empty when all is well. */
export function measureBoardCore() {
  return boardCoreProblems(BOARD_CORE, new Set(productFiles()), readFromDisk)
}

function failOnBoardCore() {
  const problems = measureBoardCore()
  if (!problems.length) return
  console.log(`check-layers: FAIL — the board core must run with no window and no server. ${problems.length} file${problems.length === 1 ? '' : 's'} on the list in ${BOARD_CORE_FILE} break that:\n  ${problems.join('\n  ')}\nKeep page and store work in the canvas engine and pass its result in.`)
  process.exit(1)
}

/** The import graph of the product code on disk. */
export function measureGraph() {
  return buildGraph(productFiles(), readFromDisk)
}

const parseBaseline = (text) => JSON.parse(text).imports || []

function baselineOnDisk() {
  const file = path.join(ROOT, BASELINE_FILE)
  return fs.existsSync(file) ? parseBaseline(fs.readFileSync(file, 'utf8')) : []
}

/** The list as it was on a commit, or null when that commit has none (the PR that adds this check). */
function baselineAt(rev) {
  try {
    return parseBaseline(execFileSync('git', ['show', `${rev}:${BASELINE_FILE}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))
  } catch { return null }
}

/** Files a PR renamed: { oldPath: newPath }. */
export function parseRenames(nameStatus = '') {
  const renames = {}
  for (const line of String(nameStatus).split('\n').filter(Boolean)) {
    const [status, first, second] = line.split('\t')
    if (status[0] === 'R' && second) renames[first] = second
  }
  return renames
}

function checkPullRequest(base, head) {
  const left = comparePoint(git, base, head)
  const renames = parseRenames(git(['diff', '--name-status', '-M', left, head, '--']))
  const recorded = baselineOnDisk()
  const onBase = baselineAt(left)
  return judge({
    now: wrongWayImports(measureGraph()).map((i) => i.key),
    allowed: onBase ? carryRenames(onBase, renames) : recorded,
    recorded,
    body: readBody(),
  })
}

function writeBaseline(imports) {
  const lines = imports.map((i) => `    ${JSON.stringify(i.key)}`)
  fs.writeFileSync(path.join(ROOT, BASELINE_FILE), `{\n  "imports": [\n${lines.join(',\n')}\n  ]\n}\n`)
  return imports.length
}

function printSummary(graph, imports) {
  const crossing = Object.entries(graph).reduce((sum, [from, targets]) => sum + new Set(targets.filter((to) => layerOf(to) !== layerOf(from))).size, 0)
  console.log(`check-layers: ${Object.keys(graph).length} product files, ${crossing} imports cross a layer, ${imports.length} go the wrong way; board core ${BOARD_CORE.size} files`)
  for (const [pair, count] of Object.entries(countByPair(imports)).sort(([, a], [, b]) => b - a)) {
    console.log(`  ${String(count).padStart(4)}  ${pair}`)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const base = readArg('--base')
  failOnBoardCore()
  if (base) {
    const result = checkPullRequest(base, readArg('--head') || 'HEAD')
    console.log(`check-layers: ${result.ok ? 'ok' : 'FAIL'} — ${result.how}`)
    if (result.notice) {
      console.log(`check-layers: note — ${result.notice}`)
      if (process.env.GITHUB_ACTIONS) console.log(`::notice title=check-layers::${result.notice}`)
    }
    process.exit(result.ok ? 0 : 1)
  }
  const graph = measureGraph()
  const imports = wrongWayImports(graph)
  if (process.argv.includes('--update')) console.log(`check-layers: wrote ${BASELINE_FILE}, ${writeBaseline(imports)} wrong-way imports`)
  printSummary(graph, imports)
}
