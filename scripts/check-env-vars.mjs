#!/usr/bin/env node
// Fails when code reads an env var that .env.example does not list.
// Names only: this script never reads or prints values.
//
//   node scripts/check-env-vars.mjs           # check
//   node scripts/check-env-vars.mjs --list    # print every name the code reads, with one file
//   node scripts/check-env-vars.mjs --unused  # also list example names no code reads
//
// Matches process.env.X, import.meta.env.X, env.X (injected env objects), the
// bracket form with a string literal, *Env('X') helpers, and `env: ['X']` arrays.
// Other computed reads such as process.env[key] are invisible; list those by hand.
//
// Scans the files git tracks plus new files git does not ignore, so gitignored
// output (tmp-appdata/, tmp-vault/ from a Playwright run) is never read.

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, extname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const EXAMPLE = join(ROOT, '.env.example')

const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'coverage', 'docs', '.vercel', '.claude',
  'test-results', 'playwright-report', 'release', 'out',
])
const EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx'])

// Set by the OS, Node, npm, Vite, Vercel, or GitHub Actions. Never set by us.
const PLATFORM = new Set([
  'NODE_ENV', 'CI', 'HOME', 'PATH', 'PWD', 'USER', 'SHELL', 'TMPDIR', 'LANG',
  'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME',
  'DEV', 'PROD', 'MODE', 'SSR', 'BASE_URL',
  'VERCEL', 'VERCEL_ENV', 'VERCEL_URL', 'VERCEL_REGION', 'VERCEL_BRANCH_URL',
  'VERCEL_PROJECT_PRODUCTION_URL',
  'GITHUB_ACTIONS', 'GITHUB_BASE_REF', 'GITHUB_HEAD_REF', 'GITHUB_EVENT_NAME', 'GITHUB_EVENT_PATH',
  'GITHUB_REF', 'GITHUB_REF_NAME', 'GITHUB_REPOSITORY', 'GITHUB_RUN_ID', 'GITHUB_RUN_NUMBER',
  'GITHUB_TOKEN', 'GH_TOKEN',
  'GITHUB_SERVER_URL', 'GITHUB_SHA', 'GITHUB_OUTPUT', 'GITHUB_STEP_SUMMARY', 'GITHUB_WORKSPACE',
])
const PLATFORM_PREFIXES = ['RUNNER_', 'VERCEL_GIT_', 'npm_']

const SOURCE = String.raw`(?:process\.env|import\.meta\.env|\benv)\)?\??`
const NAME = String.raw`([A-Z][A-Z0-9_]*)`
const READS = [
  new RegExp(String.raw`${SOURCE}\.${NAME}\b`, 'g'),
  new RegExp(String.raw`${SOURCE}\[\s*['"\x60]${NAME}['"\x60]\s*\]`, 'g'),
  // Helpers such as isTruthyEnv('NAME') or readEnv("NAME").
  new RegExp(String.raw`\b\w*[Ee]nv\w*\(\s*['"]${NAME}['"]`, 'g'),
]
// Model registries list override names as `env: ['NAME', ...]`.
const ENV_ARRAY = /\benv:\s*\[([^\]]*)\]/g

function isSource(name) {
  return EXTENSIONS.has(extname(name)) && !name.endsWith('.min.js')
}

// Tracked files plus untracked files that .gitignore does not cover.
// Returns null when this is not a git checkout (a zip download, say).
function gitFiles() {
  let listing
  try {
    listing = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return null
  }
  return listing
    .split('\0')
    .filter((rel) => rel && isSource(rel) && !rel.split('/').some((part) => SKIP_DIRS.has(part)))
    .map((rel) => join(ROOT, rel))
    // A tracked file deleted in the working copy is still listed.
    .filter((path) => existsSync(path))
}

// Without git: walk the folder, skipping build output and tmp-* test folders.
function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || name.startsWith('tmp-')) continue
    const path = join(dir, name)
    const stat = statSync(path)
    if (stat.isDirectory()) walk(path, out)
    else if (isSource(name)) out.push(path)
  }
  return out
}

function isPlatform(name) {
  return PLATFORM.has(name) || PLATFORM_PREFIXES.some((p) => name.startsWith(p))
}

function readsInCode() {
  const found = new Map()
  for (const file of gitFiles() ?? walk(ROOT, [])) {
    if (file === fileURLToPath(import.meta.url)) continue
    // A line marked `env-check: ignore` holds a fake name, e.g. a test fixture string.
    const text = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => !line.includes('env-check: ignore'))
      .join('\n')
    const names = []
    for (const re of READS) for (const m of text.matchAll(re)) names.push(m[1])
    for (const m of text.matchAll(ENV_ARRAY)) {
      for (const s of m[1].matchAll(/['"]([A-Z][A-Z0-9_]*)['"]/g)) names.push(s[1])
    }
    for (const name of names) {
      if (isPlatform(name)) continue
      if (!found.has(name)) found.set(name, relative(ROOT, file))
    }
  }
  return found
}

function namesInExample() {
  const names = new Set()
  for (const line of readFileSync(EXAMPLE, 'utf8').split('\n')) {
    const m = line.match(/^\s*#?\s*([A-Z][A-Z0-9_]*)=/)
    if (m) names.add(m[1])
  }
  return names
}

const args = new Set(process.argv.slice(2))
const reads = readsInCode()

if (args.has('--list')) {
  for (const [name, file] of [...reads].sort()) console.log(`${name}\t${file}`)
  process.exit(0)
}

const listed = namesInExample()
const missing = [...reads].filter(([name]) => !listed.has(name)).sort()

if (args.has('--unused')) {
  const unused = [...listed].filter((name) => !reads.has(name)).sort()
  if (unused.length) {
    console.log(`Listed in .env.example but not read by a literal in code (${unused.length}):`)
    for (const name of unused) console.log(`  ${name}`)
  }
}

if (missing.length) {
  console.error(`Code reads ${missing.length} env var(s) that .env.example does not list:`)
  for (const [name, file] of missing) console.error(`  ${name}  (first seen in ${file})`)
  console.error('\nAdd each name to .env.example with a one-line comment and no value.')
  console.error('See the A6 env-var standard: names only, VITE_* is public.')
  process.exit(1)
}

console.log(`env check ok: ${reads.size} names read in code, all listed in .env.example.`)
