import { describe, expect, it } from 'vitest'
import { changedSpecs, isDocsOnly, testPlan, unitPhases } from '../scripts/verify.mjs'

describe('npm run verify', () => {
  it('treats a branch as docs-only when every file is under docs/ or markdown', () => {
    expect(isDocsOnly(['docs/CI.md', 'README.md'])).toBe(true)
    expect(isDocsOnly(['docs/CI.md', 'src/app.js'])).toBe(false)
  })

  it('runs only the Playwright specs the branch changed', () => {
    expect(changedSpecs([
      'tests/playwright/a.spec.js',
      'tests/playwright/helpers/x.js',
      'src/b.spec.js',
      'tests/playwright/c.spec.ts',
    ])).toEqual(['tests/playwright/a.spec.js', 'tests/playwright/c.spec.ts'])
  })
})

describe('local verification scope', () => {
  const unit = 'test/verify-script.test.js'
  const spec = 'tests/playwright/em-photo-duplicate.spec.js'
  const exists = () => true

  it('accepts unit, browser and mixed test edits without a build', () => {
    expect(testPlan([unit])).toEqual({ focused: true, units: [unit], specs: [] })
    expect(testPlan([spec])).toEqual({ focused: true, units: [], specs: [spec] })
    expect(testPlan([spec, unit])).toEqual({ focused: true, units: [unit], specs: [spec] })
  })

  it.each([
    'tests/playwright/helpers/setup.js', 'playwright.config.js', 'test/support/helper.js',
    'server/agent-v2/jobs/example.test.js', 'src/canvas-engine/core/snapshotFreshness.test.js',
    'tests/playwright/helpers/nested.spec.js', 'test/[odd].test.js', 'src/runtime/example.js',
  ])('keeps full checks when the diff includes %s', (file) => {
    expect(testPlan([unit, file], { exists }).focused).toBe(false)
  })

  it('never skips the suite for an empty diff, a deletion or an explicit full run', () => {
    expect(testPlan([]).focused).toBe(false)
    expect(testPlan([unit, spec], { exists: f => f !== spec }).focused).toBe(false)
    expect(testPlan([unit], { all: true }).focused).toBe(false)
    expect(testPlan([spec], { skipPlaywright: true }).focused).toBe(false)
  })

  it('puts edited and adjacent unit tests first, once each, while retaining full checks', () => {
    const adjacent = 'src/runtime/example.test.js'
    expect(testPlan([unit, 'src/runtime/example.js'], { exists })).toEqual({
      focused: false, units: [unit, adjacent],
    })
    expect(testPlan([adjacent, 'src/runtime/example.js'], { exists }).units).toEqual([adjacent])
  })

  it('runs native dictation alone and excludes completed files exactly once', () => {
    const audio = 'test/dictation-engine.test.js'
    expect(unitPhases(testPlan([spec]))).toEqual([])
    expect(unitPhases(testPlan([unit]))).toEqual([['vitest (focused)', [unit]]])
    expect(unitPhases(testPlan([audio]))).toEqual([['vitest (dictation)', [audio]]])
    const expected = [
      ['vitest (focused)', [unit]],
      ['vitest (dictation)', [audio]],
      ['vitest (remaining)', ['--exclude=' + unit, '--exclude=' + audio]],
    ]
    expect(unitPhases(testPlan([unit, 'package.json']))).toEqual(expected)
    expect(unitPhases(testPlan([unit, audio], { all: true }))).toEqual(expected)
  })
})
