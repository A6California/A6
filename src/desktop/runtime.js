import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { SERVE_HOST, SERVE_PORT, defaultVaultPath } from '../lib/paths.js'
import { describeListenConflict, desktopHomeUrl, probeA6Health, waitForA6Health } from '../lib/listen-conflict.js'

export function resolveDesktopVault(env = process.env, home = env.HOME || env.USERPROFILE) {
  if (env.A6_VAULT) return resolve(env.A6_VAULT)
  return resolve(defaultVaultPath(home || homedir()))
}

export async function connectDesktopRuntime({
  vaultRoot,
  packaged = false,
  staticRoot = '',
  env = process.env,
  startServer,
  spawnServe,
  probe = probeA6Health,
  waitForReady = waitForA6Health,
} = {}) {
  const host = env.A6_HOST || SERVE_HOST
  const port = env.A6_PORT != null && env.A6_PORT !== '' ? Number(env.A6_PORT) : SERVE_PORT
  const existing = await probe({ host, port })

  if (existing.kind === 'a6') {
    return {
      mode: 'attach',
      url: existing.home,
      host,
      port,
      vaultRoot,
      close: async () => {},
    }
  }
  if (existing.kind === 'other') {
    const error = new Error(describeListenConflict(port))
    error.code = 'EADDRINUSE'
    throw error
  }

  if (packaged) {
    if (!staticRoot) {
      throw new Error('Packaged A6 needs a Vite production build in dist/')
    }
    const started = await startServer(vaultRoot, {
      env,
      host,
      port,
      staticRoot,
      skipVite: true,
      warmEm: true,
    })
    return {
      mode: 'embedded',
      url: desktopHomeUrl(started.host, started.port),
      host: started.host,
      port: started.port,
      vaultRoot,
      close: started.close,
    }
  }

  if (typeof spawnServe !== 'function') {
    throw new Error('Unpackaged desktop needs spawnServe (system Node + a6 serve)')
  }
  const child = await spawnServe({ vaultRoot, host, port, env })
  const ready = await waitForReady({ host, port })
  return {
    mode: 'spawn',
    url: ready.home,
    host,
    port,
    vaultRoot,
    close: child.close,
  }
}
