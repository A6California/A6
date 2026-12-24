import { describe, expect, it } from 'vitest'
import { assetHrefFromUpload, resolveAssetSrc } from '../src/lib/asset-src.js'
import { chooseInitialSnapshot, isRemoteNewer } from '../src/canvas-engine/core/snapshotFreshness.js'

describe('asset src helpers', () => {
  it('rewrites a6-asset hrefs to same-origin URLs', () => {
    expect(resolveAssetSrc('a6-asset://abc')).toBe('/a6-asset/abc')
    expect(resolveAssetSrc('/a6-asset/abc')).toBe('/a6-asset/abc')
    expect(resolveAssetSrc('data:image/png;base64,xx')).toBe('data:image/png;base64,xx')
  })

  it('prefers hashed hrefs from upload responses', () => {
    expect(assetHrefFromUpload({ hash: 'abc', url: '/a6-asset/abc' })).toBe('a6-asset://abc')
    expect(assetHrefFromUpload({ href: 'a6-asset://abc' })).toBe('a6-asset://abc')
  })
})

describe('vault rev freshness', () => {
  it('treats integer revs as newer without ISO skew', () => {
    expect(isRemoteNewer('2', '1')).toBe(true)
    expect(isRemoteNewer('1', '1')).toBe(false)
    expect(isRemoteNewer('1', '2')).toBe(false)
  })

  it('adopts the vault when its rev is ahead of the local base', () => {
    const result = chooseInitialSnapshot({
      localRecord: {
        snapshot: { version: 2, shapes: { local: { id: 'local' } } },
        savedAt: '2026-09-05T12:00:00.000Z',
        cloudUpdatedAt: '1',
      },
      cloudResult: {
        status: 'found',
        snapshot: { version: 2, shapes: { vault: { id: 'vault' } } },
        updatedAt: '2',
      },
    })
    expect(result.source).toBe('cloud')
    expect(result.reason).toBe('cloud-newer-than-local-base')
  })

  it('adopts the vault when the local base is an ISO timestamp', () => {
    const result = chooseInitialSnapshot({
      localRecord: {
        snapshot: { version: 2, shapes: { local: { id: 'local' } } },
        savedAt: '2026-09-05T12:00:00.000Z',
        cloudUpdatedAt: '2026-09-05T11:00:00.000Z',
      },
      cloudResult: {
        status: 'found',
        snapshot: { version: 2, shapes: { vault: { id: 'vault' } } },
        updatedAt: '3',
      },
    })
    expect(result.source).toBe('cloud')
    expect(result.reason).toBe('vault-rev')
  })
})

