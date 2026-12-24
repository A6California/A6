#!/usr/bin/env node
/**
 * Fail a PR that adds a doc nothing load-bearing names.
 * Existing files are not judged. See docs/DOC_POLICY.md.
 *
 * On a pull_request run, head is the merge commit GitHub checked out.
 * Compare that commit to its first parent: the base the merge was built
 * on. pull_request.base.sha can be older than that parent, and a
 * three-dot diff from the older SHA includes docs that landed on the
 * base branch. A branch tip is compared to the merge-base with --base.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const ALLOW_EXACT = new Set([
  'docs/DOC_POLICY.md',
  'AGENTS.md',
  'README.md',
  'SECURITY.md',
  'CODE_OF_CONDUCT.md',
  'CONTRIBUTING.md',
  '.cursorrules',
  '.github/pull_request_template.md',
])

const ALLOW_PREFIX = [
  'docs/ops/cursor-automations/',
  '.cursor/rules/',
  '.cursor/skills/',
  '.github/',
  // Agent policy versions: runtime data the MCP server loads (src/runtime/mcp-policy.js).
  'src/runtime/mcp-policy/',
]

export function storiesAreWalked(root = ROOT) {
  return fs.existsSync(path.join(root, 'scripts/build-story-index.mjs'))
}

export function isDocLike(rel) {
  const base = path.posix.basename(rel)
  if (base === 'AGENTS.md' || base === 'CLAUDE.md' || base === '.cursorrules') return true
  if (rel.startsWith('.cursor/rules/') || rel.startsWith('.cursor/skills/')) return true
  if (/\.(md|mdx|mdc)$/i.test(rel)) return true
  if (/^readme/i.test(base)) return true
  return false
}

export function isAllowlisted(rel, { storiesWalked = false } = {}) {
  if (ALLOW_EXACT.has(rel)) return true
  if (ALLOW_PREFIX.some((prefix) => rel.startsWith(prefix))) return true
  if (/\/SKILL\.md$/i.test(rel) && rel.startsWith('server/')) return true
  if (storiesWalked && rel.startsWith('docs/product/stories/') && /\.md$/i.test(rel)) return true
  return false
}

export function violationReason(rel, referenced, opts = {}) {
  if (!isDocLike(rel)) return null
  if (isAllowlisted(rel, opts)) return null
  if (referenced) return null
  return `${rel} is a new doc nothing load-bearing names. Point code, a test, CI, a script, an automation prompt, or a Cursor rule at it, or add an allowlist entry in docs/DOC_POLICY.md.`
}

/**
 * Left side of the "what did this change add?" diff.
 * A merge commit (CI's pull_request checkout) uses its first parent.
 * Anything else uses the merge-base with the given base.
 */
export function comparisonBase(eventBase, { parents = [], mergeBaseSha } = {}) {
  if (parents.length >= 2 && parents[0]) return parents[0]
  return mergeBaseSha || eventBase
}

function readArg(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' })
}

function commitParents(head, cwd) {
  const line = git(['rev-list', '--parents', '-n', '1', head], cwd).trim()
  return line.split(/\s+/).slice(1)
}

function resolveBase(eventBase, head, cwd) {
  const parents = commitParents(head, cwd)
  if (parents.length >= 2) return comparisonBase(eventBase, { parents })
  const mergeBaseSha = git(['merge-base', eventBase, head], cwd).trim()
  return comparisonBase(eventBase, { parents, mergeBaseSha })
}

function addedDocs(left, head, cwd) {
  const output = git(
    ['diff', '--name-status', '-z', '--diff-filter=ARC', left, head, '--'],
    cwd,
  )
  const parts = output.split('\0').filter(Boolean)
  const added = []
  for (let i = 0; i < parts.length; i++) {
    const status = parts[i]
    if (status.startsWith('A') || status.startsWith('C')) {
      added.push(parts[++i])
    } else if (status.startsWith('R')) {
      i += 1
      added.push(parts[++i])
    }
  }
  return added.filter(Boolean)
}

function isReferenced(rel, cwd) {
  try {
    const hits = git(
      [
        'grep', '-F', '-I', '-l', '-e', rel, '--',
        '*.js', '*.jsx', '*.mjs', '*.cjs', '*.ts', '*.tsx', '*.py', '*.sh',
        '*.yml', '*.yaml', '*.css', '*.mdc',
        ':(glob).cursor/**',
        ':(glob)docs/ops/cursor-automations/**',
        ':(glob)scripts/**',
        ':(glob).github/**',
        ':(glob)package.json',
        ':!package-lock.json',
        `:!${rel}`,
      ],
      cwd,
    )
    return hits.trim().length > 0
  } catch (error) {
    if (error.status === 1) return false
    throw error
  }
}

export function runCheck({ base, head = 'HEAD', cwd = ROOT } = {}) {
  const resolved = resolveBase(base, head, cwd)
  const opts = { storiesWalked: storiesAreWalked(cwd) }
  const added = addedDocs(resolved, head, cwd)
  const violations = []
  for (const rel of added) {
    const reason = violationReason(rel, isReferenced(rel, cwd), opts)
    if (reason) violations.push(reason)
  }
  return { base: resolved, added, violations }
}

function main() {
  const base = readArg('--base')
  const head = readArg('--head') || 'HEAD'
  if (!base) {
    console.error('Usage: node scripts/check-doc-policy.mjs --base <sha> [--head <sha>]')
    process.exit(2)
  }
  const result = runCheck({ base, head })
  console.log(`check-doc-policy: base ${result.base} head ${head}`)
  if (result.violations.length) {
    console.error('check-doc-policy failed:')
    for (const line of result.violations) console.error(`  - ${line}`)
    process.exit(1)
  }
  console.log('check-doc-policy: new docs are allowlisted or referenced')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main()
}
