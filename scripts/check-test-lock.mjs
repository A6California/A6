#!/usr/bin/env node
/**
 * Test lock: a pull request that changes an existing browser test together
 * with the product code it checks must say why.
 *
 * The Playwright specs say what A6 should do. An agent has two ways to turn a
 * red spec green: fix the code, or change what the spec expects. The second is
 * faster and looks the same in CI. This check makes it visible: such a PR adds
 * a line to its body, `Tests: changed — <why>`.
 *
 * What passes without the line:
 *   - new specs and new helpers (added files are never locked),
 *   - new tests appended to an existing spec (only added lines),
 *   - PRs that only change tests (a refactor of the specs),
 *   - PRs that only change product code.
 *
 * Base and head are found the way scripts/check-em-policy.mjs finds them.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { comparePoint } from './pr-compare-point.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Tests that state intended behaviour: the specs and the helpers they speak through. */
export const LOCKED_DIR = 'tests/playwright/'

/** Where product code lives. A unit test beside the code is not product code. */
export const PRODUCT_DIRS = Object.freeze(['src/', 'server/', 'shared/', 'routes/', 'bin/', 'desktop/'])

const UNIT_TEST = /\.test\.(js|jsx|mjs)$/

// "Tests: changed" plus a reason of a few words, on its own line.
const DECLARED = /^\s*Tests:\s*changed\s*[—–:-]\s*\S.{8,}$/im

const isLockedTest = (file) => file.startsWith(LOCKED_DIR)
const isProductCode = (file) => PRODUCT_DIRS.some((dir) => file.startsWith(dir)) && !UNIT_TEST.test(file)

// A modified file with no removed lines only gained tests; nothing it expected changed.
const changedWhatItExpected = (c) => c.status !== 'A' && !(c.status === 'M' && c.removed === 0)

/**
 * What the check says about one PR: { ok, tests, code, how }.
 * `changes` is a list of { status, file, removed }: status is git's letter
 * (A added, M modified, D deleted, R renamed); for a rename, file is the old
 * path. `removed` is how many lines the PR took out of the file; leave it out
 * when unknown and the file counts as changed.
 */
export function judge(changes = [], body = '') {
  const tests = changes.filter((c) => isLockedTest(c.file) && changedWhatItExpected(c)).map((c) => c.file)
  const code = changes.filter((c) => isProductCode(c.file)).map((c) => c.file)
  if (!tests.length) return { ok: true, tests, code, how: 'no existing browser test changed what it expects' }
  if (!code.length) return { ok: true, tests, code, how: 'tests changed, no product code with them' }
  if (DECLARED.test(String(body || ''))) return { ok: true, tests, code, how: 'declared in the PR body' }
  return {
    ok: false,
    tests,
    code,
    how: `This PR changes existing browser tests (${tests.join(', ')}) together with product code. If the expected behaviour really changed, add a line to the PR body: "Tests: changed — <why>". If the test only needed rewording, move that to its own PR.`,
  }
}

/**
 * Join `git diff --name-status` with `git diff --numstat` (both without rename
 * detection, so the paths line up) into { status, file, removed } rows.
 */
export function parseChanges(nameStatus = '', numstat = '') {
  const removed = new Map(String(numstat).split('\n').filter(Boolean).map((line) => {
    const [, gone, file] = line.split('\t')
    // Binary files report "-"; count them as changed.
    return [file, gone === '-' ? 1 : Number(gone)]
  }))
  return String(nameStatus).split('\n').filter(Boolean).map((line) => {
    const [status, file] = line.split('\t')
    return { status: status[0], file, removed: removed.get(file) ?? 1 }
  })
}

function readArg(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' })
}

// The PR body comes from the GitHub event file in CI, or --body-file locally.
function readBody() {
  const file = readArg('--body-file')
  if (file) return fs.readFileSync(file, 'utf8')
  const event = process.env.GITHUB_EVENT_PATH
  if (!event || !fs.existsSync(event)) return ''
  return JSON.parse(fs.readFileSync(event, 'utf8')).pull_request?.body || ''
}

function changes(base, head) {
  const left = comparePoint(git, base, head)
  const diff = (how) => git(['diff', '--no-renames', how, left, head, '--'])
  return parseChanges(diff('--name-status'), diff('--numstat'))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const base = readArg('--base')
  const head = readArg('--head') || 'HEAD'
  if (!base) {
    console.error('usage: check-test-lock.mjs --base <sha> [--head <sha>]  [--body-file <file>]')
    process.exit(2)
  }
  const result = judge(changes(base, head), readBody())
  console.log(`test-lock: ${result.ok ? 'ok' : 'FAIL'} — ${result.how}`)
  process.exit(result.ok ? 0 : 1)
}
