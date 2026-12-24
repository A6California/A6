import { describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { getPackageRoot, packageInfo } from '../src/lib/package-info.js'

describe('packageInfo', () => {
  it('reads the repo package.json from src/lib', () => {
    const info = packageInfo()
    expect(info.name).toBe('a6')
    expect(info.version).toMatch(/^\d+\.\d+\.\d+/)
    expect(existsSync(join(getPackageRoot(), 'package.json'))).toBe(true)
    expect(existsSync(join(getPackageRoot(), 'desktop/main.js'))).toBe(true)
  })
})
