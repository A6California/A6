import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import { access, chmod, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

// Check for Updates in the Mac app. Two kinds of install:
//
// - Packaged A6.app: read the latest GitHub Release of `a6.updateRepo`
//   (package.json), download its Mac zip, require a match in SHA256SUMS.txt,
//   then a small script swaps the .app after A6 quits and reopens it.
//   The build is unsigned, so Squirrel / electron-updater cannot install it.
//   A file Node downloads gets no quarantine flag, so the swapped app opens.
// - Checkout (`npm run desktop`): the standing recipe from USER_FEEDBACK.md,
//   `git pull --ff-only` on main then `npm install`, then relaunch.

const API = 'https://api.github.com'

/** Compare x.y.z versions (a leading v and any -suffix are ignored). */
export function compareVersions(a, b) {
  const parts = (v) => String(v || '').replace(/^v/i, '').split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0)
  const pa = parts(a)
  const pb = parts(b)
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0)
    if (diff) return diff > 0 ? 1 : -1
  }
  return 0
}

/** The electron-builder Mac zip for this machine, e.g. A6-0.1.42-arm64-mac.zip. */
export function pickMacZip(assets = [], arch = 'arm64') {
  const zips = assets.filter((a) => /\.zip$/i.test(a?.name || ''))
  return zips.find((a) => a.name.includes(arch) && /mac/i.test(a.name))
    || zips.find((a) => /mac/i.test(a.name))
    || null
}

/** `shasum -a 256` output → { fileName: hex }. */
export function parseShaSums(text = '') {
  const sums = {}
  for (const line of String(text).split('\n')) {
    const match = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i)
    if (match) sums[match[2].trim()] = match[1].toLowerCase()
  }
  return sums
}

export function githubHeaders(token) {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'A6-desktop-updater' }
  if (token) headers.Authorization = `Bearer ${token}`
  return headers
}

/**
 * A release tag as a version. It names a temp folder that is created and
 * removed, so anything that is not a plain name reads as no version at all.
 */
export function releaseVersion(tag) {
  const version = String(tag || '').replace(/^v/i, '')
  return /^[\w.-]{1,40}$/.test(version) ? version : ''
}

/**
 * Ask GitHub for the newest release. Returns { kind: 'available' | 'up-to-date' | 'none', ... }.
 * `none` means nothing is published (or the repo is private and we have no token).
 */
export async function checkForAppUpdate({ currentVersion, repo, arch = process.arch, token = '', fetchImpl = fetch } = {}) {
  if (!repo) return { kind: 'none', reason: 'No update source is set for this build.' }
  const res = await fetchImpl(`${API}/repos/${repo}/releases/latest`, { headers: githubHeaders(token) })
  if (res.status === 404) return { kind: 'none', reason: 'A6 could not find a published update to download.' }
  if (!res.ok) throw new Error(`GitHub answered ${res.status} when A6 checked for updates.`)
  const release = await res.json()
  const version = releaseVersion(release.tag_name)
  const zip = pickMacZip(release.assets, arch)
  const sums = (release.assets || []).find((a) => a.name === 'SHA256SUMS.txt') || null
  const base = {
    currentVersion,
    version,
    notes: String(release.body || '').trim(),
    page: release.html_url || '',
  }
  if (!version || compareVersions(version, currentVersion) <= 0) return { kind: 'up-to-date', ...base }
  if (!zip) return { kind: 'none', ...base, reason: `A6 ${version} has no Mac download attached.` }
  if (!sums) return { kind: 'none', ...base, reason: `A6 ${version} has no checksum file, so A6 will not install it.` }
  return {
    kind: 'available',
    ...base,
    zip: { name: zip.name, url: zip.browser_download_url, size: zip.size || 0 },
    sums: { url: sums.browser_download_url },
  }
}

/** Fetch `url` into memory, reporting 0..1 progress. Returns the bytes and their sha256. */
export async function downloadBytes(url, {
  token = '', size = 0, accept = 'application/octet-stream', fetchImpl = fetch, onProgress = () => {},
} = {}) {
  const res = await fetchImpl(url, { headers: { ...githubHeaders(token), Accept: accept } })
  if (!res.ok || !res.body) throw new Error(`The download failed (${res.status}).`)
  const total = Number(res.headers?.get?.('content-length')) || size || 0
  const hash = createHash('sha256')
  const chunks = []
  let received = 0
  for await (const chunk of res.body) {
    const buf = Buffer.from(chunk)
    hash.update(buf)
    chunks.push(buf)
    received += buf.length
    if (total) onProgress(Math.min(1, received / total))
  }
  return { bytes: Buffer.concat(chunks), sha256: hash.digest('hex') }
}

/** Download the zip into `dir`, reporting 0..1 progress; refuse it unless SHA256SUMS.txt matches. */
export async function downloadUpdate(update, { dir, token = '', fetchImpl = fetch, onProgress = () => {} } = {}) {
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  const { bytes, sha256: digest } = await downloadBytes(update.zip.url, { token, size: update.zip.size, fetchImpl, onProgress })
  if (!update.sums?.url) throw new Error('This update has no checksum file. Nothing was changed.')
  const sumsRes = await fetchImpl(update.sums.url, { headers: { ...githubHeaders(token), Accept: 'application/octet-stream' } })
  if (!sumsRes.ok) throw new Error('Could not read the checksum file for this update.')
  const expected = parseShaSums(await sumsRes.text())[update.zip.name]
  if (!expected) throw new Error(`The checksum file does not list ${update.zip.name}.`)
  if (expected !== digest) throw new Error('The download did not match its checksum. Nothing was changed.')
  const zipPath = path.join(dir, path.basename(update.zip.name))
  await writeFile(zipPath, bytes)
  return { zipPath, sha256: digest }
}

/** /Applications/A6.app from /Applications/A6.app/Contents/MacOS/A6. */
export function appBundlePath(exePath) {
  let dir = path.dirname(exePath)
  while (dir && dir !== path.dirname(dir)) {
    if (dir.endsWith('.app')) return dir
    dir = path.dirname(dir)
  }
  return ''
}

/** Why this .app cannot be replaced in place, or '' when it can. */
export async function bundleBlocker(bundlePath, { accessImpl = access } = {}) {
  if (!bundlePath) return 'A6 is not running from an app bundle.'
  if (bundlePath.includes('/AppTranslocation/') || bundlePath.startsWith('/Volumes/')) {
    return 'Move A6 into your Applications folder and open it from there, then check again.'
  }
  try {
    await accessImpl(path.dirname(bundlePath), fsConstants.W_OK)
    await accessImpl(bundlePath, fsConstants.W_OK)
  } catch {
    return `A6 cannot write to ${path.dirname(bundlePath)}. Move A6 into your Applications folder, then check again.`
  }
  return ''
}

// Runs after A6 quits: swap the bundle, keep the old one if anything fails, reopen.
export const SWAP_SCRIPT = `#!/bin/bash
pid="$1"; app="$2"; new="$3"
for _ in $(seq 1 300); do kill -0 "$pid" 2>/dev/null || break; sleep 0.2; done
backup="\${app%.app}.previous.app"
rm -rf "$backup"
if mv "$app" "$backup"; then
  if mv "$new" "$app"; then rm -rf "$backup"; else mv "$backup" "$app"; fi
fi
xattr -cr "$app" 2>/dev/null
open "$app"
`

export function runFile(cmd, args, options = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) })
    })
  })
}

/**
 * Unzip the update next to nothing important (its own temp dir), write the swap script,
 * and start it detached. The caller quits A6 right after.
 */
export async function stageAndSwap({ zipPath, bundlePath, pid, run = runFile, spawnDetached }) {
  const stageDir = path.join(path.dirname(zipPath), 'unzipped')
  await rm(stageDir, { recursive: true, force: true })
  const unzip = await run('/usr/bin/ditto', ['-x', '-k', zipPath, stageDir])
  if (unzip.code !== 0) throw new Error(`Could not unpack the update: ${unzip.stderr.trim() || 'ditto failed'}`)
  const app = (await readdir(stageDir)).find((name) => name.endsWith('.app'))
  if (!app) throw new Error('The update did not contain A6.app.')
  const script = path.join(path.dirname(zipPath), 'swap.sh')
  await writeFile(script, SWAP_SCRIPT)
  await chmod(script, 0o755)
  spawnDetached('/bin/bash', [script, String(pid), bundlePath, path.join(stageDir, app)])
  return { script, newApp: path.join(stageDir, app) }
}

// ── Checkout (`npm run desktop`) ────────────────────────────────────────────

const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' }

/** Is the checkout behind origin/main, and is it safe to fast-forward? */
export async function checkCheckoutUpdate({ root, run = runFile, env = gitEnv } = {}) {
  const git = (...args) => run('git', args, { cwd: root, env })
  const branch = (await git('rev-parse', '--abbrev-ref', 'HEAD')).stdout.trim()
  if (branch !== 'main') return { kind: 'not-main', branch }
  const dirty = (await git('status', '--porcelain', '--untracked-files=no')).stdout.split('\n').filter(Boolean)
  const fetched = await git('fetch', 'origin', 'main')
  if (fetched.code !== 0) {
    throw new Error(`git could not reach GitHub: ${fetched.stderr.trim().split('\n').pop() || 'fetch failed'}`)
  }
  const behind = Number((await git('rev-list', '--count', 'HEAD..origin/main')).stdout.trim()) || 0
  const ahead = Number((await git('rev-list', '--count', 'origin/main..HEAD')).stdout.trim()) || 0
  if (!behind) return { kind: 'up-to-date', branch }
  if (ahead) return { kind: 'diverged', branch, behind, ahead }
  if (dirty.length) return { kind: 'dirty', branch, behind, files: dirty.map((line) => line.slice(3)) }
  const log = (await git('log', '--format=%s', '-n', '8', 'HEAD..origin/main')).stdout.trim()
  return { kind: 'available', branch, behind, summary: log.split('\n').filter(Boolean) }
}

/** Fast-forward main and install packages (always `npm install` after a pull). */
export async function applyCheckoutUpdate({ root, run = runFile, env = gitEnv } = {}) {
  const merged = await run('git', ['merge', '--ff-only', 'origin/main'], { cwd: root, env })
  if (merged.code !== 0) throw new Error(`git could not fast-forward: ${merged.stderr.trim() || 'merge failed'}`)
  const npm = env.npm_execpath
    ? await run(env.npm_node_execpath || 'node', [env.npm_execpath, 'install'], { cwd: root, env })
    : await run('npm', ['install'], { cwd: root, env })
  if (npm.code !== 0) throw new Error(`npm install failed: ${npm.stderr.trim().split('\n').slice(-3).join(' ')}`)
  return { ok: true }
}
