import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { judge, POLICY_FILE, POLICY_SOURCES } from './check-em-policy.mjs'

test('a PR that touches no policy source passes', () => {
  assert.equal(judge(['src/canvas-engine/core/store.js'], '').ok, true)
})

test('a PR that changes the soul fails unless it changes the policy or says why not', () => {
  const soul = 'server/agent-v2/prompt/em-prompt.md'
  const bare = judge([soul], 'Fix a typo.')
  assert.equal(bare.ok, false)
  assert.deepEqual(bare.touched, [soul])
  assert.match(bare.how, /Policy: unchanged/)
  assert.equal(judge([soul, POLICY_FILE], '').ok, true)
  assert.equal(judge([soul], 'Fixes a typo.\n\nPolicy: unchanged — wording only, same rule').ok, true)
  assert.equal(judge([soul], 'Policy: unchanged - a comment in the file, no prompt text').ok, true)
})

test('"Policy: unchanged" needs a reason', () => {
  assert.equal(judge(['src/runtime/em-profiles.js'], 'Policy: unchanged').ok, false)
  assert.equal(judge(['src/runtime/em-profiles.js'], 'Policy: unchanged —').ok, false)
})

test('every policy source exists, and the policy file names each one', () => {
  const policy = fs.readFileSync(new URL(`../${POLICY_FILE}`, import.meta.url), 'utf8')
  for (const file of POLICY_SOURCES) {
    assert.ok(fs.existsSync(new URL(`../${file}`, import.meta.url)), `${file} is missing`)
    assert.ok(policy.includes(`\`${file}`), `${POLICY_FILE} does not name ${file}`)
  }
})

test('the policy has seven principles and a version', () => {
  const policy = fs.readFileSync(new URL(`../${POLICY_FILE}`, import.meta.url), 'utf8')
  assert.deepEqual(policy.match(/^## P\d\./gm), ['## P1.', '## P2.', '## P3.', '## P4.', '## P5.', '## P6.', '## P7.'])
  assert.match(policy, /^\*\*Version:\*\* \d+\.\d+/m)
})
