import { describe, expect, it } from 'vitest'
import { connectDesktopRuntime, resolveDesktopVault } from '../src/desktop/runtime.js'

describe('desktop runtime host', () => {
  it('defaults the vault to Documents/A6', () => {
    expect(resolveDesktopVault({}, '/Users/espen')).toBe('/Users/espen/Documents/A6')
    expect(resolveDesktopVault({ A6_VAULT: '/tmp/vault' }, '/Users/espen')).toBe('/tmp/vault')
  })

  it('does not resolve Documents/A6 relative to cwd when HOME is missing', () => {
    const vault = resolveDesktopVault({})
    expect(vault.endsWith('/Documents/A6')).toBe(true)
    expect(vault.startsWith('/')).toBe(true)
    expect(vault).not.toBe('Documents/A6')
  })

  it('attaches when an A6 already answers /health', async () => {
    const started = []
    const runtime = await connectDesktopRuntime({
      vaultRoot: '/tmp/vault',
      packaged: true,
      staticRoot: '/tmp/dist',
      startServer: async () => {
        started.push('embedded')
        return { host: '127.0.0.1', port: 7340, close: async () => {} }
      },
      probe: async () => ({ kind: 'a6', home: 'http://127.0.0.1:7340/home' }),
    })
    expect(runtime.mode).toBe('attach')
    expect(runtime.url).toBe('http://127.0.0.1:7340/home')
    expect(started).toEqual([])
  })

  it('embeds startServer with the Vite dist in a packaged app', async () => {
    const calls = []
    const runtime = await connectDesktopRuntime({
      vaultRoot: '/tmp/vault',
      packaged: true,
      staticRoot: '/tmp/dist',
      startServer: async (vaultRoot, ctx) => {
        calls.push({ vaultRoot, ctx })
        return { host: '127.0.0.1', port: 7340, close: async () => {} }
      },
      probe: async () => ({ kind: 'free' }),
    })
    expect(runtime.mode).toBe('embedded')
    expect(calls[0].vaultRoot).toBe('/tmp/vault')
    expect(calls[0].ctx.staticRoot).toBe('/tmp/dist')
    expect(calls[0].ctx.skipVite).toBe(true)
  })

  it('spawns system Node serve from a checkout so better-sqlite3 keeps the Node ABI', async () => {
    const spawned = []
    const runtime = await connectDesktopRuntime({
      vaultRoot: '/tmp/vault',
      packaged: false,
      spawnServe: async ({ vaultRoot }) => {
        spawned.push(vaultRoot)
        return { close: async () => {} }
      },
      probe: async () => ({ kind: 'free' }),
      waitForReady: async () => ({ kind: 'a6', home: 'http://127.0.0.1:7340/home' }),
    })
    expect(runtime.mode).toBe('spawn')
    expect(spawned).toEqual(['/tmp/vault'])
    expect(runtime.url).toBe('http://127.0.0.1:7340/home')
  })

  it('refuses to steal a port that is not A6', async () => {
    await expect(connectDesktopRuntime({
      vaultRoot: '/tmp/vault',
      packaged: true,
      staticRoot: '/tmp/dist',
      startServer: async () => ({ host: '127.0.0.1', port: 7340, close: async () => {} }),
      probe: async () => ({ kind: 'other' }),
    })).rejects.toThrow(/already in use/)
  })
})
