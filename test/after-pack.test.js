import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { codesignArgs } = require('../desktop/after-pack.cjs')

describe('unsigned Mac ad-hoc sign', () => {
  it('force-signs the .app with the ad-hoc identity', () => {
    expect(codesignArgs('/tmp/A6.app')).toEqual(['--force', '--deep', '--sign', '-', '/tmp/A6.app'])
  })
})
