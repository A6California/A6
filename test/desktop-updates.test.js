import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  SWAP_SCRIPT,
  appBundlePath,
  bundleBlocker,
  checkCheckoutUpdate,
  checkForAppUpdate,
  compareVersions,
  downloadUpdate,
  parseShaSums,
  pickMacZip,
} from '../src/desktop/updates.js'

const zipBytes = Buffer.from('pretend A6 zip')
const zipSha = createHash('sha256').update(zipBytes).digest('hex')

const release = {
  tag_name: 'v0.1.42',
  body: 'Built from A6California/A6-releases@abc123',
  html_url: 'https://github.com/A6California/A6-releases/releases/tag/v0.1.42',
  assets: [
    { name: 'A6-0.1.42-arm64.dmg', browser_download_url: 'https://dl/dmg', size: 200 },
    { name: 'A6-0.1.42-arm64-mac.zip', browser_download_url: 'https://dl/zip', size: zipBytes.length },
    { name: 'SHA256SUMS.txt', browser_download_url: 'https://dl/sums' },
  ],
}

function fakeFetch(routes) {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url, init })
    const route = routes[url]
    if (!route) return { ok: false, status: 404, json: async () => ({}), text: async () => '' }
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => route,
      text: async () => String(route),
      body: (async function* body() { yield route })(),
    }
  }
  impl.calls = calls
  return impl
}

describe('Check for Updates: versions and assets', () => {
  it('compares x.y.z numerically and ignores v and suffixes', () => {
    expect(compareVersions('0.1.42', '0.1.9')).toBe(1)
    expect(compareVersions('v0.1.9', '0.1.42')).toBe(-1)
    expect(compareVersions('0.2.0', '0.1.99')).toBe(1)
    expect(compareVersions('0.1.0', '0.1.0-local')).toBe(0)
  })

  it('picks the Mac zip, not the dmg', () => {
    expect(pickMacZip(release.assets, 'arm64').name).toBe('A6-0.1.42-arm64-mac.zip')
    expect(pickMacZip([{ name: 'notes.txt' }])).toBeNull()
  })

  it('reads shasum output', () => {
    expect(parseShaSums(`${zipSha}  A6-0.1.42-arm64-mac.zip\n`)).toEqual({ 'A6-0.1.42-arm64-mac.zip': zipSha })
  })
})

describe('Check for Updates: packaged app', () => {
  const api = 'https://api.github.com/repos/A6California/A6-releases/releases/latest'

  it('offers a newer release with its zip and checksum file', async () => {
    const found = await checkForAppUpdate({
      currentVersion: '0.1.40',
      repo: 'A6California/A6-releases',
      arch: 'arm64',
      fetchImpl: fakeFetch({ [api]: release }),
    })
    expect(found).toMatchObject({
      kind: 'available',
      version: '0.1.42',
      currentVersion: '0.1.40',
      zip: { name: 'A6-0.1.42-arm64-mac.zip', url: 'https://dl/zip' },
      sums: { url: 'https://dl/sums' },
    })
  })

  it('will not offer a release without SHA256SUMS.txt', async () => {
    const noSums = { ...release, assets: release.assets.filter((a) => a.name !== 'SHA256SUMS.txt') }
    const found = await checkForAppUpdate({ currentVersion: '0.1.40', repo: 'A6California/A6-releases', arch: 'arm64', fetchImpl: fakeFetch({ [api]: noSums }) })
    expect(found).toMatchObject({ kind: 'none', reason: expect.stringMatching(/no checksum file/) })
  })

  it('says up to date when the release is not newer', async () => {
    const found = await checkForAppUpdate({ currentVersion: '0.1.42', repo: 'A6California/A6-releases', fetchImpl: fakeFetch({ [api]: release }) })
    expect(found.kind).toBe('up-to-date')
  })

  it('says nothing is published on 404 (no releases yet, or a private repo)', async () => {
    const found = await checkForAppUpdate({ currentVersion: '0.1.0', repo: 'A6California/A6-releases', fetchImpl: fakeFetch({}) })
    expect(found).toMatchObject({ kind: 'none', reason: 'A6 could not find a published update to download.' })
  })

  it('downloads and checks the zip against SHA256SUMS.txt', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'a6-update-'))
    const progress = []
    const update = { zip: { name: 'A6-0.1.42-arm64-mac.zip', url: 'https://dl/zip', size: zipBytes.length }, sums: { url: 'https://dl/sums' } }
    const { zipPath, sha256 } = await downloadUpdate(update, {
      dir,
      fetchImpl: fakeFetch({ 'https://dl/zip': zipBytes, 'https://dl/sums': `${zipSha}  A6-0.1.42-arm64-mac.zip\n` }),
      onProgress: (f) => progress.push(f),
    })
    expect(sha256).toBe(zipSha)
    expect(readFileSync(zipPath)).toEqual(zipBytes)
    expect(progress.at(-1)).toBe(1)
  })

  it('refuses a download that does not match its checksum and writes nothing', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'a6-update-'))
    const update = { zip: { name: 'A6-0.1.42-arm64-mac.zip', url: 'https://dl/zip' }, sums: { url: 'https://dl/sums' } }
    await expect(downloadUpdate(update, {
      dir,
      fetchImpl: fakeFetch({ 'https://dl/zip': zipBytes, 'https://dl/sums': `${'0'.repeat(64)}  A6-0.1.42-arm64-mac.zip\n` }),
    })).rejects.toThrow(/did not match its checksum/)
    expect(existsSync(path.join(dir, 'A6-0.1.42-arm64-mac.zip'))).toBe(false)
  })

  it('finds the .app from its executable and refuses translocated or read-only installs', async () => {
    expect(appBundlePath('/Applications/A6.app/Contents/MacOS/A6')).toBe('/Applications/A6.app')
    expect(await bundleBlocker('/private/var/folders/x/AppTranslocation/y/d/A6.app')).toMatch(/Applications folder/)
    expect(await bundleBlocker('/Applications/A6.app', { accessImpl: async () => { throw new Error('EACCES') } })).toMatch(/cannot write/)
    expect(await bundleBlocker('/Applications/A6.app', { accessImpl: async () => {} })).toBe('')
  })

  it('swap script waits for A6 to quit, replaces the app, and reopens it', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'a6-swap-'))
    const bin = path.join(root, 'bin')
    mkdirSync(bin)
    const opened = path.join(root, 'opened.txt')
    writeFileSync(path.join(bin, 'open'), `#!/bin/bash\necho "$1" > "${opened}"\n`, { mode: 0o755 })
    writeFileSync(path.join(bin, 'xattr'), '#!/bin/bash\nexit 0\n', { mode: 0o755 })
    const app = path.join(root, 'Applications/A6.app')
    const next = path.join(root, 'stage/A6.app')
    mkdirSync(app, { recursive: true })
    mkdirSync(next, { recursive: true })
    writeFileSync(path.join(app, 'version'), 'old')
    writeFileSync(path.join(next, 'version'), 'new')
    const script = path.join(root, 'swap.sh')
    writeFileSync(script, SWAP_SCRIPT, { mode: 0o755 })

    // A stand-in for A6 that is not our child, so the script sees it exit like the real app.
    const fakeA6 = execFileSync('/bin/bash', ['-c', 'sleep 0.5 >/dev/null 2>&1 & echo $!'], { encoding: 'utf8' }).trim()
    const started = Date.now()
    execFileSync('/bin/bash', [script, fakeA6, app, next], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
    expect(Date.now() - started).toBeGreaterThanOrEqual(300)
    expect(readFileSync(path.join(app, 'version'), 'utf8')).toBe('new')
    expect(existsSync(path.join(root, 'Applications/A6.previous.app'))).toBe(false)
    expect(readFileSync(opened, 'utf8').trim()).toBe(app)
  })
})

describe('Check for Updates: checkout (npm run desktop)', () => {
  function git(cwd, ...args) {
    return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
  }
  function setup() {
    const root = mkdtempSync(path.join(tmpdir(), 'a6-checkout-'))
    const origin = path.join(root, 'origin')
    mkdirSync(origin)
    git(origin, 'init', '-q', '-b', 'main')
    writeFileSync(path.join(origin, 'a.txt'), '1')
    git(origin, 'add', '.')
    git(origin, 'commit', '-qm', 'first')
    git(root, 'clone', '-q', origin, 'local')
    const local = path.join(root, 'local')
    writeFileSync(path.join(origin, 'a.txt'), '2')
    git(origin, 'commit', '-qam', 'feat: Em draws diagrams')
    return { origin, local }
  }

  it('reports new commits on main with their titles', async () => {
    const { local } = setup()
    const found = await checkCheckoutUpdate({ root: local })
    expect(found).toEqual({ kind: 'available', branch: 'main', behind: 1, summary: ['feat: Em draws diagrams'] })
  })

  it('will not pull over code edits', async () => {
    const { local } = setup()
    writeFileSync(path.join(local, 'a.txt'), 'my edit')
    const found = await checkCheckoutUpdate({ root: local })
    expect(found).toMatchObject({ kind: 'dirty', behind: 1, files: ['a.txt'] })
  })

  it('stays out of other branches', async () => {
    const { local } = setup()
    git(local, 'checkout', '-qb', 'my-work')
    expect(await checkCheckoutUpdate({ root: local })).toEqual({ kind: 'not-main', branch: 'my-work' })
  })

  it('says up to date after a pull', async () => {
    const { local } = setup()
    git(local, 'pull', '-q', '--ff-only')
    expect((await checkCheckoutUpdate({ root: local })).kind).toBe('up-to-date')
  })
})

describe('Check for Updates: applying a checkout update', () => {
  it('fast-forwards main, then always runs npm install', async () => {
    const { applyCheckoutUpdate } = await import('../src/desktop/updates.js')
    const calls = []
    const run = async (cmd, args) => { calls.push([cmd, ...args].join(' ')); return { code: 0, stdout: '', stderr: '' } }
    await applyCheckoutUpdate({ root: '/x', run, env: { npm_execpath: '/npm-cli.js', npm_node_execpath: '/node' } })
    expect(calls).toEqual(['git merge --ff-only origin/main', '/node /npm-cli.js install'])
  })
})
