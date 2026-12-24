import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { comparePoint } from './pr-compare-point.mjs'

// A real repository: main, and a branch that changed one file of its own.
function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a6-compare-point-'))
  const git = (args) => execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
  })
  const commit = (file, text) => {
    fs.writeFileSync(path.join(dir, file), text)
    git(['add', '.'])
    git(['commit', '-q', '-m', file])
    return git(['rev-parse', 'HEAD']).trim()
  }
  git(['init', '-q', '-b', 'main'])
  commit('shared.js', 'one')
  git(['checkout', '-q', '-b', 'work'])
  commit('mine.js', 'the branch wrote this')
  git(['checkout', '-q', 'main'])
  const mainTip = commit('theirs.js', 'main moved on')
  return { dir, git, mainTip }
}

const changed = (git, left, head) => git(['diff', '--name-only', left, head, '--']).split('\n').filter(Boolean)

test("a branch that ends in a merge of main is compared from main, so its own changes show", () => {
  const { dir, git, mainTip } = repo()
  git(['checkout', '-q', 'work'])
  git(['merge', '-q', '--no-ff', '-m', 'merge main into work', 'main'])
  const left = comparePoint(git, 'main', 'HEAD')
  assert.equal(left, mainTip)
  assert.deepEqual(changed(git, left, 'HEAD'), ['mine.js'])
  // The old rule compared from the first parent and saw only what main brought in.
  assert.deepEqual(changed(git, 'HEAD^1', 'HEAD'), ['theirs.js'])
  fs.rmSync(dir, { recursive: true, force: true })
})

test("GitHub's merge commit (main first, the branch second) is compared from main", () => {
  const { dir, git, mainTip } = repo()
  git(['merge', '-q', '--no-ff', '-m', 'merge work into main', 'work'])
  const head = git(['rev-parse', 'HEAD']).trim()
  git(['reset', '-q', '--hard', mainTip])
  const left = comparePoint(git, mainTip, head)
  assert.equal(left, mainTip)
  assert.deepEqual(changed(git, left, head), ['mine.js'])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a branch with no merge is compared from where it left main', () => {
  const { dir, git } = repo()
  const left = comparePoint(git, 'main', 'work')
  assert.deepEqual(changed(git, left, 'work'), ['mine.js'])
  fs.rmSync(dir, { recursive: true, force: true })
})
