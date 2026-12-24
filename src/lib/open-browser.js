import { spawn } from 'node:child_process'

export function shouldOpenBrowser(env = process.env) {
  if (env.A6_NO_BROWSER === '1') return false
  if (env.CI === 'true' || env.CI === '1') return false
  if (env.A6_SERVE_EXIT === '1' || env.A6_API_ONLY === '1') return false
  return true
}

export function openBrowser(url, env = process.env, spawnFn = spawn) {
  if (!shouldOpenBrowser(env) || !url) return false
  const platform = env.A6_PLATFORM || process.platform
  try {
    const child = platform === 'darwin'
      ? spawnFn('open', [url], { detached: true, stdio: 'ignore' })
      : platform === 'win32'
        ? spawnFn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' })
        : spawnFn('xdg-open', [url], { detached: true, stdio: 'ignore' })
    child.on?.('error', () => {})
    child.unref?.()
    return true
  } catch {
    return false
  }
}
