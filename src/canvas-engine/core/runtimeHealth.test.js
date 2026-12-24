import { describe, expect, it } from 'vitest'
import { isVaultUnreachable, nextRuntimeDownState, probeRuntimeHealth } from './runtimeHealth.js'

describe('runtime health', () => {
  it('replays only on the down → up edge', () => {
    expect(nextRuntimeDownState(false, true)).toEqual({ runtimeDown: false, shouldReplay: false })
    expect(nextRuntimeDownState(false, false)).toEqual({ runtimeDown: true, shouldReplay: false })
    expect(nextRuntimeDownState(true, false)).toEqual({ runtimeDown: true, shouldReplay: false })
    expect(nextRuntimeDownState(true, true)).toEqual({ runtimeDown: false, shouldReplay: true })
  })

  it('treats version/save transport failures as unreachable, not rev conflicts', () => {
    expect(isVaultUnreachable({ versionStatus: 'error' })).toBe(true)
    expect(isVaultUnreachable({ saveReason: 'error' })).toBe(true)
    expect(isVaultUnreachable({ saveReason: 'http-503' })).toBe(true)
    expect(isVaultUnreachable({ saveReason: 'conflict' })).toBe(false)
    expect(isVaultUnreachable({ versionStatus: 'found', saveReason: 'empty' })).toBe(false)
  })

  it('probes /health for ok:true', async () => {
    const ok = await probeRuntimeHealth(async () => ({
      ok: true,
      json: async () => ({ ok: true, muse: 'needs-key' }),
    }))
    const down = await probeRuntimeHealth(async () => { throw new Error('fetch failed') })
    const bad = await probeRuntimeHealth(async () => ({
      ok: true,
      json: async () => ({ ok: false }),
    }))
    expect(ok).toBe(true)
    expect(down).toBe(false)
    expect(bad).toBe(false)
  })
})
