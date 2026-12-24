import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { comparisonBase, isDocLike, runCheck, violationReason } from './check-doc-policy.mjs'

const walked = { storiesWalked: true }

const MAIN_DOCS = [
  'docs/MCP.md',
  'src/runtime/mcp-policy/README.md',
  'src/runtime/mcp-policy/v1.0/guides/connectors.md',
  'src/runtime/mcp-policy/v1.0/guides/flows-and-maps.md',
  'src/runtime/mcp-policy/v1.0/guides/groups-and-trays.md',
  'src/runtime/mcp-policy/v1.0/guides/organize.md',
  'src/runtime/mcp-policy/v1.0/playbook.md',
]

test('the policy doc and runtime skills are allowed', () => {
  assert.equal(violationReason('docs/DOC_POLICY.md', false), null)
  assert.equal(violationReason('server/agent-v2/skills/demo/SKILL.md', false), null)
  assert.equal(violationReason('docs/ops/cursor-automations/prompts/pr-shepherd.md', false), null)
  assert.equal(violationReason('docs/product/stories/trust/01-example.md', false, walked), null)
  // A new agent policy version is runtime data, loaded by src/runtime/mcp-policy.js.
  assert.equal(violationReason('src/runtime/mcp-policy/v9.9/guides/new-job.md', false), null)
})

test('a product story is not allowlisted when nothing walks that folder', () => {
  assert.match(
    violationReason('docs/product/stories/trust/01-example.md', false, { storiesWalked: false }),
    /load-bearing/,
  )
})

test('an unreferenced plan fails', () => {
  assert.match(violationReason('docs/plans/later.md', false), /load-bearing/)
  assert.match(violationReason('NOTES.md', false), /load-bearing/)
})

test('a referenced contract passes', () => {
  assert.equal(violationReason('docs/ai/user-bug-reports.md', true), null)
})

test('source files are not docs', () => {
  assert.equal(isDocLike('src/App.jsx'), false)
  assert.equal(violationReason('src/App.jsx', false), null)
})

test('a merge commit is judged from its first parent, not a stale event base', () => {
  const stale = 'f4c067658e2ca75cf1aa93d7d747945cbacad2c3'
  const mainTip = '11e77116685e9565dd82f21feed1896e8a3df2c5'
  const prHead = 'ece767d7e132c81774381406b3d915624f6a6428'
  assert.equal(
    comparisonBase(stale, { parents: [mainTip, prHead], mergeBaseSha: stale }),
    mainTip,
  )
})

test('a branch tip is judged from the merge-base with the base branch', () => {
  assert.equal(
    comparisonBase('origin/main', { parents: ['branchpoint'], mergeBaseSha: 'branchpoint' }),
    'branchpoint',
  )
})

test('a stale event base does not flag docs that landed on the base branch', () => {
  const repo = initRepo()
  try {
    const stale = repo.base
    for (const rel of MAIN_DOCS) write(repo.cwd, rel, '# landed on main\n')
    const mainTip = commitAll(repo.cwd, 'docs that landed on main')

    git(repo.cwd, ['checkout', '-b', 'pr', stale])
    write(repo.cwd, 'docs/DOC_POLICY.md', '# policy\n')
    write(repo.cwd, 'docs/plans/mine.md', '# plan\n')
    const prHead = commitAll(repo.cwd, 'this pull request')

    git(repo.cwd, ['checkout', 'main'])
    git(repo.cwd, ['merge', '--no-ff', 'pr', '-m', 'Merge pr into main'])
    const merge = git(repo.cwd, ['rev-parse', 'HEAD']).trim()

    const threeDot = git(repo.cwd, [
      'diff', '--name-only', '--diff-filter=A', `${stale}...${merge}`,
    ])
    for (const rel of MAIN_DOCS) assert.match(threeDot, new RegExp(rel.replace(/[.]/g, '\\.')))

    const result = runCheck({ base: stale, head: merge, cwd: repo.cwd })
    assert.equal(result.base, mainTip)
    for (const rel of MAIN_DOCS) assert.equal(result.added.includes(rel), false)
    assert.equal(result.added.includes('docs/plans/mine.md'), true)
    assert.equal(result.added.includes('docs/DOC_POLICY.md'), true)
    assert.deepEqual(
      result.violations.map((line) => line.split(' ')[0]),
      ['docs/plans/mine.md'],
    )

    const branch = runCheck({ base: mainTip, head: prHead, cwd: repo.cwd })
    assert.equal(branch.base, stale)
    assert.equal(branch.added.includes('docs/plans/mine.md'), true)
    for (const rel of MAIN_DOCS) assert.equal(branch.added.includes(rel), false)
  } finally {
    fs.rmSync(repo.cwd, { recursive: true, force: true })
  }
})

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' })
}

function initRepo() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-policy-'))
  git(cwd, ['init', '-b', 'main'])
  git(cwd, ['config', 'user.email', 'doc-policy@example.com'])
  git(cwd, ['config', 'user.name', 'Doc Policy Test'])
  git(cwd, ['config', 'commit.gpgsign', 'false'])
  write(cwd, 'README.md', '# readme\n')
  const base = commitAll(cwd, 'base')
  return { cwd, base }
}

function write(cwd, rel, body) {
  const abs = path.join(cwd, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, body)
}

function commitAll(cwd, message) {
  git(cwd, ['add', '-A'])
  git(cwd, ['commit', '-m', message])
  return git(cwd, ['rev-parse', 'HEAD']).trim()
}
