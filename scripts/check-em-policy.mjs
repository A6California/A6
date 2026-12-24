#!/usr/bin/env node
/**
 * Em Policy guard: a pull request that changes what Em is told must say so.
 *
 * docs/EM_POLICY.md is the one source of truth for how Em behaves. The files
 * below apply it. A change to one of them either changes the policy file too,
 * or its PR body says `Policy: unchanged — <why>`. Fixes and agent setup then
 * cannot drift the policy without it showing in the PR. See docs/EM_POLICY.md,
 * "Changing the policy".
 *
 * Base and head are found the way scripts/check-doc-policy.mjs finds them.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { comparePoint } from './pr-compare-point.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const POLICY_FILE = 'docs/EM_POLICY.md'

/** Files that carry Em's policy into a turn (the table in docs/EM_POLICY.md). */
export const POLICY_SOURCES = Object.freeze([
  'server/agent-v2/prompt/em-prompt-empowered.md',
  'server/agent-v2/prompt/em-prompt.md',
  'src/runtime/em-profiles.js',
  'src/runtime/localPrompt.js',
  'server/agent-v2/loop.js',
  'server/agent-v2/critic/outcomeCritic.js',
  'server/agent-v2/scene/editResult.js',
])

// "Policy: unchanged" plus a reason of a few words, on its own line.
const DECLARED = /^\s*Policy:\s*unchanged\s*[—–:-]\s*\S.{8,}$/im

/** What the check says about one PR: { ok, touched, how } . */
export function judge(changed = [], body = '') {
  const touched = POLICY_SOURCES.filter((file) => changed.includes(file))
  if (!touched.length) return { ok: true, touched, how: 'no policy file touched' }
  if (changed.includes(POLICY_FILE)) return { ok: true, touched, how: `${POLICY_FILE} changed with it` }
  if (DECLARED.test(String(body || ''))) return { ok: true, touched, how: 'declared unchanged in the PR body' }
  return {
    ok: false,
    touched,
    how: `This PR changes what Em is told (${touched.join(', ')}). Change ${POLICY_FILE} with it, or add a line to the PR body: "Policy: unchanged — <why>". Changing the policy needs Espen's written go.`,
  }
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

function changedFiles(base, head) {
  const left = comparePoint(git, base, head)
  return git(['diff', '--name-only', left, head, '--']).split('\n').filter(Boolean)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const base = readArg('--base')
  const head = readArg('--head') || 'HEAD'
  if (!base) {
    console.error('usage: check-em-policy.mjs --base <sha> [--head <sha>]  [--body-file <file>]')
    process.exit(2)
  }
  for (const file of [POLICY_FILE, ...POLICY_SOURCES]) {
    if (!fs.existsSync(path.join(ROOT, file))) {
      console.error(`em-policy: ${file} is gone. Update POLICY_SOURCES and the table in ${POLICY_FILE}.`)
      process.exit(1)
    }
  }
  const result = judge(changedFiles(base, head), readBody())
  console.log(`em-policy: ${result.ok ? 'ok' : 'FAIL'} — ${result.how}`)
  process.exit(result.ok ? 0 : 1)
}
