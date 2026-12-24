import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveViteCacheDir } from './serve.js'

describe('resolveViteCacheDir', () => {
  it('isolates Vite cache under A6_APPDATA when set', () => {
    expect(resolveViteCacheDir({ A6_APPDATA: '/tmp/a6-race-skills/appdata' })).toBe(
      path.join('/tmp/a6-race-skills/appdata', 'vite-cache'),
    )
  })

  it('keeps Vite default cacheDir when A6_APPDATA is unset or blank', () => {
    expect(resolveViteCacheDir({})).toBeUndefined()
    expect(resolveViteCacheDir({ A6_APPDATA: '   ' })).toBeUndefined()
    expect(resolveViteCacheDir(undefined)).toBeUndefined()
  })
})
