#!/usr/bin/env node
/**
 * npm run verify: the checks paid CI runs, on this machine, before a PR goes ready.
 *
 * Agents keep a PR draft while they work (draft PRs run no CI) and mark it ready
 * only after this passes, pasting the last line into the PR body (docs/CI.md).
 *
 * Runs, in order, stopping at the first failure:
 *   doc-policy, env, LLM providers, Vitest, production build,
 *   and the Playwright specs this branch can break: the specs it added or
 *   changed, plus the specs that run the product files it changed, from
 *   tests/playwright/spec-map.json (npm run spec-map:build). If they come to
 *   most of the suite, it runs every spec.
 * Standalone test changes run just those tests. Other changes run changed and
 * adjacent unit tests first, then the rest of the suite and the build.
 * A docs-only branch stops after doc-policy, env and providers, like CI.
 *
 *   npm run verify             # the above
 *   npm run verify -- --all    # every Playwright spec (what nightly and release run)
 *   npm run verify -- --no-playwright
 *
 * Base: merge-base with origin/main (override with --base <ref>).
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { lstatSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import vitest from '../vitest.config.js'
import { pathToFileURL } from 'node:url'

let selectSpecs = null
try {
  ;({ selectSpecs } = await import('./spec-map/select.mjs'))
} catch {
  selectSpecs = null
}

const SPEC_DIR = 'tests/playwright'
const SPEC_MAP = 'tests/playwright/spec-map.json'

export function isDocsOnly(files) {
  return files.every((f) => f.startsWith('docs/') || f.endsWith('.md'))
}

export function changedSpecs(files) {
  return files.filter((f) => f.startsWith('tests/playwright/') && /\.spec\.[cm]?[jt]s$/.test(f))
}

/** Spec files that import each helper under tests/playwright/helpers/. */
function helperUsers(specNames) {
  const users = {}
  for (const spec of specNames) {
    const text = readFileSync(`${SPEC_DIR}/${spec}`, 'utf8')
    for (const m of text.matchAll(/from ['"]\.\/helpers\/([^'"]+)['"]/g)) {
      ;(users[`${SPEC_DIR}/helpers/${m[1]}`] ||= []).push(spec)
    }
  }
  return users
}

/** The browser specs this branch should run, with the reason for each. */
export function pickSpecs(files) {
  const allSpecs = readdirSync(SPEC_DIR).filter((f) => /\.spec\.[cm]?[jt]s$/.test(f)).sort()
  const map = existsSync(SPEC_MAP) ? JSON.parse(readFileSync(SPEC_MAP, 'utf8')) : null
  if (!selectSpecs) {
    const specs = changedSpecs(files).map((f) => f.slice(SPEC_DIR.length + 1)).sort()
    const reasons = Object.fromEntries(specs.map((s) => [s, [`changed ${SPEC_DIR}/${s}`]]))
    return { all: false, specs, reasons, unmapped: [], why: '', map, total: allSpecs.length }
  }
  const picked = selectSpecs({ changed: files, map, allSpecs, helperUsers: helperUsers(allSpecs) })
  return { ...picked, map, total: allSpecs.length }
}

function explain(picked) {
  const { map } = picked
  console.log(`\n▶ verify: picking browser specs (map ${map ? `built ${map.built} at ${map.commit}` : 'missing: run npm run spec-map:build'})`)
  if (map && Date.now() - Date.parse(map.built) > 30 * 86400_000) console.log('  the spec map is over 30 days old; rebuild it with npm run spec-map:build')
  if (picked.all) console.log(`  every spec: ${picked.why}`)
  else for (const s of picked.specs) console.log(`  ${s}  ← ${picked.reasons[s].slice(0, 3).join(', ')}${picked.reasons[s].length > 3 ? ` +${picked.reasons[s].length - 3}` : ''}`)
  if (picked.unmapped.length) console.log(`  not in the map, no spec picked for: ${picked.unmapped.join(', ')}`)
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

// Deleted files count, so a branch that removes code is never docs-only.
function changedFiles(base) {
  const committed = git('diff', '--no-renames', '--name-only', `${base}...HEAD`)
  const working = git('diff', '--no-renames', '--name-only', 'HEAD')
  const untracked = git('ls-files', '--others', '--exclude-standard')
  return [...new Set([committed, working, untracked].join('\n').split('\n').filter(Boolean))]
}

function step(name, cmd, args) {
  const started = Date.now()
  console.log(`\n▶ verify: ${name}`)
  const r = spawnSync(cmd, args, { stdio: 'inherit', env: process.env })
  const secs = Math.round((Date.now() - started) / 1000)
  if (r.status !== 0) {
    console.log(`\nverify: FAIL at ${name} (${secs}s). Fix it before marking the PR ready.`)
    process.exit(r.status || 1)
  }
  return `${name} ${secs}s`
}

// Keep filters literal. Unknown paths, helpers, removals and symlinks never
// qualify for the shortcut. Use the same include/exclude list as npm test.
function unitFile(file) {
  const matches = (glob) => path.matchesGlob?.(file, glob)
  return vitest.test.include.some(matches) && !vitest.test.exclude.some(matches)
}

function regularFile(file) {
  return lstatSync(file, { throwIfNoEntry: false })?.isFile()
}

export function testPlan(files, { all, skipPlaywright, exists = regularFile } = {}) {
  const safe = (file) => /^[\w./-]+$/.test(file) && exists(file)
  const units = files.filter((file) => safe(file) && unitFile(file))
  const specs = changedSpecs(files).filter((file) => /^tests\/playwright\/[^/]+$/.test(file) && safe(file))
  if (!all && files.length && units.length + specs.length === files.length && !(skipPlaywright && specs.length)) {
    return { focused: true, units, specs }
  }
  const adjacent = files.filter((file) => /\.[cm]?[jt]sx?$/.test(file) && !file.endsWith('.test.js'))
    .map((file) => file.replace(/\.[^.]+$/, '.test.js'))
    .filter((file) => safe(file) && unitFile(file))
  return { focused: false, units: [...new Set([...units, ...adjacent])] }
}

// The native dictation fixture checks partial transcripts while audio streams.
// Competing CPU-heavy suites can delay the live read until the clip is over.
const DICTATION = 'test/dictation-engine.test.js'

export function unitPhases(plan) {
  const phases = []
  const first = plan.units.filter(file => file !== DICTATION)
  if (first.length) phases.push(['vitest (focused)', first])
  if (plan.units.includes(DICTATION) || (!plan.focused && regularFile(DICTATION) && unitFile(DICTATION))) {
    phases.push(['vitest (dictation)', [DICTATION]])
  }
  if (!plan.focused) {
    const rest = phases.flatMap(([, files]) => files.map(file => '--exclude=' + file))
    phases.push([rest.length ? 'vitest (remaining)' : 'vitest', rest])
  }
  return phases
}

function runUnits(done, plan) {
  const workers = Math.min(4, availableParallelism())
  const args = ['test', '--', '--fileParallelism', '--minWorkers=1', '--maxWorkers=' + workers, '--bail=1']
  for (const [name, filters] of unitPhases(plan)) {
    done.push(step(name, 'npm', [...args, ...filters]))
  }
}

function runChecks(files, options, done) {
  if (!options.all && files.length && isDocsOnly(files)) {
    done.push('docs-only: vitest, build and playwright skipped')
    return
  }
  const plan = testPlan(files, options)
  runUnits(done, plan)
  if (plan.focused) {
    if (plan.specs.length) done.push(step('playwright (changed)', 'npx', ['playwright', 'test', ...plan.specs]))
    done.push('tests-only: build skipped')
    return
  }
  done.push(step('build', 'npm', ['run', '--silent', 'build']))
  if (options.skipPlaywright) done.push('playwright skipped (--no-playwright)')
  else if (options.all) done.push(step('playwright (all)', 'npx', ['playwright', 'test']))
  else {
    const picked = pickSpecs(files)
    explain(picked)
    if (picked.all) done.push(step(`playwright (all: ${picked.why})`, 'npx', ['playwright', 'test']))
    else if (picked.specs.length) done.push(step(`playwright (${picked.specs.length} of ${picked.total} specs)`, 'npx', ['playwright', 'test', ...picked.specs.map((s) => `${SPEC_DIR}/${s}`)]))
    else done.push('playwright: no spec runs the changed files (nightly and release run them all)')
  }
}

function main(argv) {
  const all = argv.includes('--all')
  const skipPlaywright = argv.includes('--no-playwright')
  const baseAt = argv.indexOf('--base')
  const base = baseAt >= 0 ? argv[baseAt + 1] : git('merge-base', 'origin/main', 'HEAD')
  const files = changedFiles(base)
  const done = []

  done.push(step('doc-policy', 'node', ['scripts/check-doc-policy.mjs', '--base', base, '--head', 'HEAD']))
  done.push(step('env', 'npm', ['run', '--silent', 'check:env']))
  done.push(step('providers', 'npm', ['run', '--silent', 'check:llm-providers']))

  runChecks(files, { all, skipPlaywright }, done)

  console.log(`\nverify: PASS ${git('rev-parse', '--short', 'HEAD')} · ${done.join(' · ')}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2))
