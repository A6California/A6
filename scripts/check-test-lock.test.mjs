import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { judge, parseChanges, LOCKED_DIR, PRODUCT_DIRS } from './check-test-lock.mjs'

const spec = { status: 'M', file: 'tests/playwright/em-change-board.spec.js', removed: 3 }
const code = { status: 'M', file: 'server/agent-v2/tools/changeBoard.js' }

test('an existing spec changed with product code fails unless the PR says why', () => {
  const bare = judge([spec, code], 'Fix the grid layout.')
  assert.equal(bare.ok, false)
  assert.deepEqual(bare.tests, [spec.file])
  assert.deepEqual(bare.code, [code.file])
  assert.match(bare.how, /Tests: changed/)
  assert.equal(judge([spec, code], 'Fix the grid.\n\nTests: changed — the grid now has four columns').ok, true)
  assert.equal(judge([spec, code], 'Tests: changed - the arrow default is elbow now').ok, true)
})

test('"Tests: changed" needs a reason', () => {
  assert.equal(judge([spec, code], 'Tests: changed').ok, false)
  assert.equal(judge([spec, code], 'Tests: changed —').ok, false)
})

test('a new spec with product code passes: adding tests is never locked', () => {
  assert.equal(judge([{ status: 'A', file: 'tests/playwright/new-thing.spec.js' }, code], '').ok, true)
})

test('a PR that only changes tests passes: a spec refactor', () => {
  assert.equal(judge([spec, { status: 'A', file: 'tests/playwright/helpers/emBoard.js' }], '').ok, true)
})

test('a PR that only changes product code passes', () => {
  assert.equal(judge([code], '').ok, true)
})

test('new tests appended to an existing spec pass: only lines added', () => {
  assert.equal(judge([{ ...spec, removed: 0 }, code], '').ok, true)
})

test('a spec with an unknown line count is treated as changed', () => {
  assert.equal(judge([{ status: 'M', file: spec.file }, code], '').ok, false)
})

test('deleting a spec with product code is a change', () => {
  assert.equal(judge([{ ...spec, status: 'D' }, code], '').ok, false)
})

test('a changed helper counts: the matchers hold the expectations', () => {
  assert.equal(judge([{ status: 'M', file: 'tests/playwright/helpers/emBoard.js', removed: 1 }, code], '').ok, false)
})

test('a unit test beside the code is not product code', () => {
  assert.equal(judge([spec, { status: 'M', file: 'server/agent-v2/tools/changeBoard.test.js', removed: 9 }], '').ok, true)
})

test('docs, scripts and CI files are not product code', () => {
  const others = ['docs/ARCHITECTURE.md', 'scripts/dev-serve.sh', '.github/workflows/ci.yml', 'package-lock.json']
  assert.equal(judge([spec, ...others.map((file) => ({ status: 'M', file }))], '').ok, true)
})

test('git output is read: status and removed lines per file, a rename as delete plus add', () => {
  const rows = parseChanges(
    'M\tsrc/a.js\nA\ttests/playwright/b.spec.js\nM\ttests/playwright/c.spec.js\nD\ttests/playwright/old.spec.js\nA\ttests/playwright/new.spec.js\nM\tpublic/logo.png\n',
    '4\t2\tsrc/a.js\n30\t0\ttests/playwright/b.spec.js\n12\t0\ttests/playwright/c.spec.js\n0\t40\ttests/playwright/old.spec.js\n40\t0\ttests/playwright/new.spec.js\n-\t-\tpublic/logo.png\n',
  )
  assert.deepEqual(rows, [
    { status: 'M', file: 'src/a.js', removed: 2 },
    { status: 'A', file: 'tests/playwright/b.spec.js', removed: 0 },
    { status: 'M', file: 'tests/playwright/c.spec.js', removed: 0 },
    { status: 'D', file: 'tests/playwright/old.spec.js', removed: 40 },
    { status: 'A', file: 'tests/playwright/new.spec.js', removed: 0 },
    { status: 'M', file: 'public/logo.png', removed: 1 },
  ])
})

test('the locked folder and every product folder exist', () => {
  for (const dir of [LOCKED_DIR, ...PRODUCT_DIRS]) {
    assert.ok(fs.existsSync(new URL(`../${dir}`, import.meta.url)), `${dir} is missing`)
  }
})
