import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export function resolveScreenshotPath(env = process.env, cwd = process.cwd()) {
  const raw = env.A6_SCREENSHOT
  if (!raw || String(raw).trim() === '') return ''
  return path.resolve(cwd, String(raw).trim())
}

export function screencaptureRectArgs(bounds, dest) {
  const x = Math.round(Number(bounds?.x) || 0)
  const y = Math.round(Number(bounds?.y) || 0)
  const width = Math.round(Number(bounds?.width) || 0)
  const height = Math.round(Number(bounds?.height) || 0)
  return ['-R', `${x},${y},${width},${height}`, '-x', dest]
}

export async function captureNativeWindow(win, dest, { exec = execFileAsync, write = writeFile } = {}) {
  const args = screencaptureRectArgs(win.getBounds(), dest)
  try {
    await exec('screencapture', args)
    return { method: 'screencapture', path: dest }
  } catch {
    const image = await win.capturePage()
    const png = typeof image.toPNG === 'function' ? image.toPNG() : image
    await write(dest, png)
    return { method: 'capturePage', path: dest }
  }
}
