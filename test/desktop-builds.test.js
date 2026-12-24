import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  PR_KEEP_DAYS,
  appFingerprint,
  buildDate,
  buildTitle,
  buildsMenuTemplate,
  changesApp,
  checkAdminKey,
  refusal,
  wrap,
  cleanAdminKey,
  downloadBuild,
  listMainBuilds,
  listPrBuilds,
  shipBuild,
  waitForRelease,
} from '../src/desktop/builds.js'

const REPO = 'A6California/A6-local'
const API = `https://api.github.com/repos/${REPO}`
const NOW = Date.parse('2026-10-10T18:00:00Z')
const hoursAgo = (h) => new Date(NOW - h * 3_600_000).toISOString()

function fakeFetch(routes) {
  const calls = []
  const impl = async (url, init = {}) => {
    calls.push({ url, init })
    const route = routes[url]
    if (route === undefined) return { ok: false, status: 404, json: async () => ({}) }
    const { status = 200, json, bytes } = typeof route === 'function' ? route(init) : route
    return {
      ok: status < 300,
      status,
      json: async () => json,
      headers: { get: () => null },
      body: bytes ? (async function* stream() { yield bytes })() : null,
    }
  }
  return { impl, calls }
}

const run = (id, number, title, h, extra = {}) => ({
  id, run_number: number, display_title: title, created_at: hoursAgo(h), event: 'push', ...extra,
})

describe('admin key', () => {
  it('accepts fine-grained and classic GitHub tokens, trimmed', () => {
    expect(cleanAdminKey(`  github_pat_${'a'.repeat(30)}\n`)).toBe(`github_pat_${'a'.repeat(30)}`)
    expect(cleanAdminKey(`ghp_${'B'.repeat(36)}`)).toBe(`ghp_${'B'.repeat(36)}`)
    expect(() => cleanAdminKey('sk-or-123')).toThrow(/github_pat_/)
    expect(() => cleanAdminKey('')).toThrow()
  })

  it('explains a key GitHub refuses or that cannot see A6-local', async () => {
    const url = `${API}/actions/workflows/desktop-mac.yml/runs?per_page=1`
    await expect(checkAdminKey({ repo: REPO, token: 't', fetchImpl: fakeFetch({ [url]: { status: 401 } }).impl })).rejects.toThrow(/did not accept/)
    await expect(checkAdminKey({ repo: REPO, token: 't', fetchImpl: fakeFetch({}).impl })).rejects.toThrow(/Actions: Read and write/)
    const ok = fakeFetch({ [url]: { json: { workflow_runs: [] } } })
    await checkAdminKey({ repo: REPO, token: 'tok', fetchImpl: ok.impl })
    expect(ok.calls[0].init.headers.Authorization).toBe('Bearer tok')
  })

  it('keeps what GitHub said when it refuses the key, and spots a rate limit', async () => {
    const reply = (status, json, headers = {}) => ({ status, json: async () => json, headers: { get: (k) => headers[k] ?? null } })
    const org = await refusal(reply(403, { message: 'The A6California organization forbids access via a fine-grained personal access tokens if the token\'s lifetime is greater than 90 days.' }))
    expect(org).toMatch(/Actions: Read and write/)
    expect(org).toMatch(/GitHub said \(403\): The A6California organization forbids/)
    expect(await refusal(reply(404, {}))).toMatch(/GitHub said 404\.$/)
    expect(await refusal(reply(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0' }))).toMatch(/limiting requests/)
  })

  it('wraps a long menu message into whole lines', () => {
    const lines = wrap('The admin key cannot reach A6-local builds. It needs Actions: Read and write on A6-local. GitHub said 404.', 40)
    expect(lines.length).toBeGreaterThan(1)
    expect(lines.every((l) => l.length <= 40)).toBe(true)
    expect(lines.join(' ')).toMatch(/GitHub said 404\.$/)
    expect(wrap('a '.repeat(200), 10, 3)).toHaveLength(3)
  })
})

describe('main builds', () => {
  it('names a build in plain words', () => {
    expect(buildTitle({ head_commit: { message: 'Merge pull request #137 from A6California/x\n\nfeat: notes pane opens written shapes' } }))
      .toBe('Notes pane opens written shapes')
    expect(buildTitle({ head_commit: { message: 'ci: try Depot runners for the test job (#134)' } })).toBe('Try Depot runners for the test job')
    expect(buildTitle({ head_commit: { message: 'fix(canvas)!: keep arrows' } })).toBe('Keep arrows')
    expect(buildTitle({ head_commit: { message: 'Merge pull request #9 from a/b' } })).toBe('Pull request #9')
  })

  it('counts only files that ship inside A6.app as app changes', () => {
    expect(changesApp(['.github/workflows/ci.yml', 'docs/NOTIFICATIONS.md', 'AGENTS.md', 'scripts/check-env-vars.mjs'])).toBe(false)
    expect(changesApp(['test/desktop-builds.test.js', 'src/desktop/builds.test.js', 'tests/playwright/a.spec.js'])).toBe(false)
    expect(changesApp(['desktop/electron-builder.yml', 'desktop/icon.svg'])).toBe(false)
    for (const file of ['src/App.jsx', 'server/agent-v2/loop.js', 'desktop/main.js', 'package-lock.json', 'index.html', 'bin/a6.js']) {
      expect(changesApp([file]), file).toBe(true)
    }
  })

  it('lists recent main builds and marks the ones whose app did not change', async () => {
    const url = `${API}/actions/workflows/desktop-mac.yml/runs?branch=main&status=success&per_page=7`
    const compare = (base, head) => `${API}/compare/${base}...${head}?per_page=300`
    const files = (...names) => ({ json: { files: names.map((filename) => ({ filename })) } })
    const { impl } = fakeFetch({
      [url]: {
        json: {
          workflow_runs: [
            run(11, 417, 'ci: try Depot runners (#134)', 0.5, { head_sha: 'e' }),
            run(10, 416, 'Merge pull request #137 from A6California/cursor/notes-lens-8494', 1, {
              head_sha: 'd',
              head_commit: { message: 'Merge pull request #137 from A6California/cursor/notes-lens-8494\n\nfeat: Notes pane opens written shapes' },
            }),
            run(9, 415, 'feat: Notes pane\n\nbody', 2, { event: 'schedule', head_sha: 'c' }),
            run(7, 413, 'from a PR', 3, { event: 'pull_request', head_sha: 'pr' }),
            run(8, 414, 'ci: manual', 30, { event: 'workflow_dispatch', head_sha: 'b' }),
            run(6, 412, 'fix: old', 24 * 31, { head_sha: 'a' }),
          ],
        },
      },
      [compare('d', 'e')]: files('.github/workflows/ci.yml'),
      [compare('c', 'd')]: files('docs/x.md', 'src/components/NotesPane.jsx'),
      [compare('b', 'c')]: { status: 404 },
      [`${API}/actions/runs/11/artifacts`]: { json: { artifacts: [{ name: 'A6-mac-arm64-unsigned', expired: false }] } },
      [`${API}/actions/runs/10/artifacts`]: { json: { artifacts: [{ name: 'A6-mac-arm64-unsigned', expired: false }] } },
      [`${API}/actions/runs/9/artifacts`]: { json: { artifacts: [{ name: 'A6-mac-arm64-unsigned', expired: false }] } },
    })
    const builds = await listMainBuilds({ repo: REPO, token: 't', base: '0.1', limit: 3, now: NOW, fetchImpl: impl })
    expect(builds).toEqual([
      { runId: 11, version: '0.1.417', title: 'Try Depot runners', createdAt: hoursAgo(0.5), appChanged: false, sameAppAs: '0.1.416' },
      { runId: 10, version: '0.1.416', title: 'Notes pane opens written shapes', createdAt: hoursAgo(1), appChanged: true },
      { runId: 9, version: '0.1.415', title: 'Notes pane', createdAt: hoursAgo(2), appChanged: null },
    ])
  })

  it('compares app fingerprints from artifact names, with no Contents: Read', async () => {
    const url = `${API}/actions/workflows/desktop-mac.yml/runs?branch=main&status=success&per_page=7`
    const prints = (name) => ({ json: { artifacts: [{ name: 'A6-mac-arm64-unsigned' }, { name: `A6-app-${name}` }] } })
    const { impl, calls } = fakeFetch({
      [url]: {
        json: {
          workflow_runs: [
            run(13, 420, 'docs: nightly', 1, { event: 'schedule', head_sha: 'z' }),
            run(12, 419, 'feat: notes', 25, { event: 'schedule', head_sha: 'y' }),
            run(11, 418, 'ci: depot', 49, { event: 'schedule', head_sha: 'x' }),
          ],
        },
      },
      [`${API}/actions/runs/13/artifacts`]: prints('bbbb'),
      [`${API}/actions/runs/12/artifacts`]: prints('bbbb'),
      [`${API}/actions/runs/11/artifacts`]: prints('aaaa'),
    })
    const builds = await listMainBuilds({ repo: REPO, token: 't', base: '0.1', limit: 3, now: NOW, fetchImpl: impl })
    expect(builds.map(({ version, appChanged, sameAppAs }) => ({ version, appChanged, sameAppAs }))).toEqual([
      { version: '0.1.420', appChanged: false, sameAppAs: '0.1.419' },
      { version: '0.1.419', appChanged: true, sameAppAs: undefined },
      { version: '0.1.418', appChanged: null, sameAppAs: undefined },
    ])
    expect(calls.some((c) => c.url.includes('/compare/'))).toBe(false)
  })

  it('fingerprints only the files packed into A6.app', () => {
    const tree = (...rows) => rows.map(([sha, file]) => `100644 blob ${sha}\t${file}`).join('\n')
    const app = ['1111', 'src/App.jsx']
    const base = appFingerprint(tree(app, ['2222', 'docs/x.md']))
    expect(base).toMatch(/^[0-9a-f]{16}$/)
    expect(appFingerprint(tree(['3333', 'docs/x.md'], app, ['4444', 'test/a.test.js']))).toBe(base)
    expect(appFingerprint(tree(['5555', 'src/App.jsx'], ['2222', 'docs/x.md']))).not.toBe(base)
  })

  const prSince = encodeURIComponent(`>=${new Date(NOW - PR_KEEP_DAYS * 86_400_000).toISOString().slice(0, 19)}Z`)
  const prRunsUrl = (page) => `${API}/actions/workflows/desktop-mac.yml/runs?event=pull_request&status=success`
    + `&created=${prSince}&per_page=100&page=${page}`

  it('lists the newest downloadable build of each open PR', async () => {
    const url = prRunsUrl(1)
    const arts = (id, names) => ({ [`${API}/actions/runs/${id}/artifacts`]: { json: { artifacts: names.map((name) => ({ name, expired: false })) } } })
    const pr = (number) => ({ pull_requests: [{ number }] })
    const { impl } = fakeFetch({
      [url]: {
        json: {
          workflow_runs: [
            run(30, 430, 'docs only push', 0.5, { event: 'pull_request', ...pr(154) }),
            run(29, 429, 'feat: settings is a wide two-pane modal', 1, {
              event: 'pull_request', ...pr(154), head_commit: { message: 'fix: list SETTINGS_PROOF_DIR' },
            }),
            run(28, 428, 'feat: merged already', 2, { event: 'pull_request', pull_requests: [] }),
            run(27, 427, 'Add a dry run to the release workflow', 3, { event: 'pull_request', ...pr(153) }),
            run(26, 426, 'feat: too old', 24 * 8, { event: 'pull_request', ...pr(150) }),
          ],
        },
      },
      ...arts(30, ['A6-app-abc']),
      ...arts(29, ['A6-mac-arm64-unsigned', 'A6-app-abc']),
      ...arts(28, ['A6-mac-arm64-unsigned']),
      ...arts(27, ['A6-mac-arm64-unsigned']),
    })
    const list = await listPrBuilds({ repo: REPO, token: 't', base: '0.1', now: NOW, fetchImpl: impl })
    expect(list).toEqual([
      { pr: 154, runId: 29, version: '0.1.429', title: 'Settings is a wide two-pane modal', createdAt: hoursAgo(1) },
      { pr: 153, runId: 27, version: '0.1.427', title: 'Add a dry run to the release workflow', createdAt: hoursAgo(3) },
    ])
  })

  it('reads past a full page of gate-only PR runs to the builds inside the keep window', async () => {
    const gateOnly = Array.from({ length: 100 }, (_, i) => run(500 + i, 600 + i, 'docs: busy PR', 0.1, {
      event: 'pull_request', pull_requests: [{ number: 160 }],
    }))
    const { impl, calls } = fakeFetch({
      [prRunsUrl(1)]: { json: { workflow_runs: gateOnly } },
      [prRunsUrl(2)]: { json: { workflow_runs: [run(40, 440, 'feat: Mac builds for labelled PRs', 30, { event: 'pull_request', pull_requests: [{ number: 155 }] })] } },
      [`${API}/actions/runs/40/artifacts`]: { json: { artifacts: [{ name: 'A6-mac-arm64-unsigned', expired: false }] } },
    })
    const list = await listPrBuilds({ repo: REPO, token: 't', base: '0.1', now: NOW, fetchImpl: impl })
    expect(list.map((b) => [b.pr, b.runId])).toEqual([[155, 40]])
    expect(calls.filter((c) => c.url.includes('/workflows/')).length).toBe(2)
  })

  function artifactRoutes(zipBytes, sums) {
    return {
      [`${API}/actions/runs/9/artifacts`]: {
        json: { artifacts: [{ name: 'other', expired: false }, { name: 'A6-mac-arm64-unsigned', expired: false, archive_download_url: 'https://dl/artifact', size_in_bytes: 4 }] },
      },
      // Like GitHub: the artifact zip endpoint refuses Accept: application/octet-stream.
      'https://dl/artifact': (init) => (init.headers?.Accept === 'application/vnd.github+json'
        ? { bytes: Buffer.from('outer zip') }
        : { status: 415 }),
      zipBytes,
      sums,
    }
  }

  // Stands in for ditto: "unpacks" the artifact into the build's files.
  const fakeDitto = (zipBytes, sums) => async (cmd, args) => {
    expect(cmd).toBe('/usr/bin/ditto')
    const dest = args[3]
    mkdirSync(dest, { recursive: true })
    writeFileSync(path.join(dest, 'A6-0.1.415-arm64-mac.zip'), zipBytes)
    writeFileSync(path.join(dest, 'A6-0.1.415-arm64.dmg'), 'dmg')
    writeFileSync(path.join(dest, 'SHA256SUMS.txt'), sums)
    return { code: 0, stdout: '', stderr: '' }
  }

  it('downloads a build and returns its Mac zip when the checksum matches', async () => {
    const zipBytes = Buffer.from('the app')
    const sums = `${createHash('sha256').update(zipBytes).digest('hex')}  A6-0.1.415-arm64-mac.zip\n`
    const dir = mkdtempSync(path.join(tmpdir(), 'a6-build-'))
    const { impl } = fakeFetch(artifactRoutes(zipBytes, sums))
    const progress = []
    const { zipPath } = await downloadBuild({ runId: 9, version: '0.1.415' }, {
      repo: REPO, token: 't', dir, run: fakeDitto(zipBytes, sums), fetchImpl: impl, onProgress: (f) => progress.push(f),
    })
    expect(path.basename(zipPath)).toBe('A6-0.1.415-arm64-mac.zip')
    expect(readFileSync(zipPath, 'utf8')).toBe('the app')
    expect(progress.at(-1)).toBe(1)
  })

  it('refuses a build whose checksum does not match, or that GitHub no longer keeps', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'a6-build-'))
    const sums = `${'0'.repeat(64)}  A6-0.1.415-arm64-mac.zip\n`
    const { impl } = fakeFetch(artifactRoutes(Buffer.from('x'), sums))
    await expect(downloadBuild({ runId: 9, version: '0.1.415' }, { repo: REPO, token: 't', dir, run: fakeDitto(Buffer.from('x'), sums), fetchImpl: impl }))
      .rejects.toThrow(/checksum/)
    const expired = fakeFetch({ [`${API}/actions/runs/9/artifacts`]: { json: { artifacts: [{ name: 'A6-mac-arm64-unsigned', expired: true }] } } })
    await expect(downloadBuild({ runId: 9, version: '0.1.415' }, { repo: REPO, token: 't', dir, fetchImpl: expired.impl }))
      .rejects.toThrow(/no longer be downloaded/)
  })

  it('ships a build by starting the release workflow on main with dry run off', async () => {
    const { impl, calls } = fakeFetch({ [`${API}/actions/workflows/release.yml/dispatches`]: { status: 204 } })
    await shipBuild({ runId: 9, version: '0.1.415' }, { repo: REPO, token: 'tok', fetchImpl: impl })
    expect(calls[0].init.method).toBe('POST')
    expect(JSON.parse(calls[0].init.body)).toEqual({ ref: 'main', inputs: { run_id: '9', dry_run: 'false' } })
  })

  it('waits for the release run started after shipping', async () => {
    const url = `${API}/actions/workflows/release.yml/runs?event=workflow_dispatch&per_page=5`
    const old = { created_at: hoursAgo(5), status: 'completed', conclusion: 'failure' }
    let polls = 0
    const { impl } = fakeFetch({
      [url]: () => {
        polls += 1
        const fresh = { created_at: hoursAgo(0), status: polls < 2 ? 'in_progress' : 'completed', conclusion: 'success', html_url: 'https://gh/run/1' }
        return { json: { workflow_runs: [fresh, old] } }
      },
    })
    const result = await waitForRelease({ repo: REPO, token: 't', since: NOW, fetchImpl: impl, sleep: async () => {}, every: 1, timeout: 10 })
    expect(result).toEqual({ conclusion: 'success', url: 'https://gh/run/1' })
    expect(polls).toBe(2)
    const never = fakeFetch({ [url]: { json: { workflow_runs: [old] } } })
    expect((await waitForRelease({ repo: REPO, token: 't', since: NOW, fetchImpl: never.impl, sleep: async () => {}, every: 1, timeout: 3 })).conclusion).toBe('unknown')
  })
})

describe('A6 → Builds menu', () => {
  const builds = [
    { runId: 9, version: '0.1.415', title: 'Notes pane opens the board docs, cards, stickies and text', createdAt: hoursAgo(2), appChanged: true },
    { runId: 8, version: '0.1.414', title: 'Right-click', createdAt: hoursAgo(50), appChanged: true },
  ]
  const act = { tryBuild: (b) => ['try', b.version], ship: (b) => ['ship', b?.version], backToPublic: () => ['back'], refresh: () => ['refresh'] }
  const labels = (items) => items.map((i) => i.label || '—')
  const menu = (state) => buildsMenuTemplate(state, act, NOW, 'UTC')

  it('dates builds as Today, Yesterday, or the day', () => {
    expect(buildDate(hoursAgo(2), NOW, 'UTC')).toBe('Today 4:00 PM')
    expect(buildDate(hoursAgo(20), NOW, 'UTC')).toBe('Yesterday 10:00 PM')
    expect(buildDate(hoursAgo(50), NOW, 'UTC')).toBe('Oct 8, 4:00 PM')
    expect(buildDate(hoursAgo(2), NOW, 'America/Los_Angeles')).toBe('Today 9:00 AM')
  })

  it('puts the public build on its own, ticks the running one, and ships it when it is newer', () => {
    const items = menu({ version: '0.1.415', builds, publicVersion: '0.1.414' })
    expect(labels(items)).toEqual([
      'Public Build — Everyone Has This',
      '0.1.414   Right-click   Oct 8, 4:00 PM',
      '—',
      'Main Builds — Newest First',
      '0.1.415   Notes pane opens the board docs, cards, stickie…   Today 4:00 PM',
      '—',
      'Open PRs — Try Before Merging',
      'Label a PR mac-build to get its build here',
      '—',
      'Ship 0.1.415 to Everyone…',
      'Back to Public Build (0.1.414)',
      '—',
      'Refresh List',
    ])
    expect(items[0].enabled).toBe(false)
    expect(items[3].enabled).toBe(false)
    expect(items.filter((i) => i.checked).map((i) => i.label)).toEqual([items[4].label])
    expect(items[1].click()).toEqual(['try', '0.1.414'])
    expect(items[9].enabled).toBe(true)
    expect(items[9].click()).toEqual(['ship', '0.1.415'])
    expect(items[10].enabled).toBe(true)
  })

  it('lists open PR builds to try, and never ships one', () => {
    const prBuilds = [{ pr: 154, runId: 21, version: '0.1.419', title: 'Settings is a wide two-pane modal', createdAt: hoursAgo(1) }]
    const items = menu({ version: '0.1.415', builds, prBuilds, publicVersion: '0.1.414' })
    const at = labels(items).indexOf('Open PRs — Try Before Merging')
    expect(items[at]).toMatchObject({ enabled: false })
    expect(items[at + 1].label).toBe('0.1.419   #154   Settings is a wide two-pane modal   Today 5:00 PM')
    expect(items[at + 1].click()).toEqual(['try', '0.1.419'])
    const onPr = menu({ version: '0.1.419', builds, prBuilds, publicVersion: '0.1.414' })
    expect(onPr.find((i) => i.checked).label).toMatch(/#154/)
    expect(onPr.find((i) => /Ship|Can't Ship/.test(i.label || ''))).toMatchObject({
      label: "PR #154 Builds Can't Ship — Merge, Then Ship the Main Build", enabled: false,
    })
    expect(onPr.find((i) => /^Back/.test(i.label || '')).enabled).toBe(true)
  })

  it('hides builds whose app did not change, unless A6 is running one or it is public', () => {
    const list = [
      { runId: 13, version: '0.1.418', title: 'Post CI failures to Slack', createdAt: hoursAgo(1), appChanged: false, sameAppAs: '0.1.416' },
      { runId: 12, version: '0.1.417', title: 'Try Depot runners', createdAt: hoursAgo(1.5), appChanged: false, sameAppAs: '0.1.416' },
      { runId: 11, version: '0.1.416', title: 'Notes pane', createdAt: hoursAgo(2), appChanged: true },
      { runId: 10, version: '0.1.415', title: 'Publish only approved builds', createdAt: hoursAgo(3), appChanged: false, sameAppAs: '0.1.414' },
      { runId: 9, version: '0.1.414', title: 'Right-click', createdAt: hoursAgo(4), appChanged: true },
    ]
    expect(labels(menu({ version: '0.1.416', builds: list, publicVersion: '0.1.415' })).slice(0, 7)).toEqual([
      'Public Build — Everyone Has This',
      '0.1.415   Publish only approved builds   Today 3:00 PM   same app as 0.1.414',
      '—',
      'Main Builds — Newest First',
      '0.1.416   Notes pane   Today 4:00 PM',
      '0.1.414   Right-click   Today 2:00 PM',
      '2 builds with no app changes (CI or docs only) hidden',
    ])
    const onHidden = labels(menu({ version: '0.1.417', builds: list, publicVersion: '0.1.415' }))
    expect(onHidden).toContain('0.1.417   Try Depot runners   Today 4:30 PM   same app as 0.1.416')
    expect(onHidden).toContain('1 build with no app changes (CI or docs only) hidden')
  })

  it('shows every build, with a hint, when the key cannot see what changed', () => {
    const unknown = builds.map((b) => ({ ...b, appChanged: null }))
    const items = labels(menu({ version: '0.1.0', builds: unknown, publicVersion: '' }))
    expect(items.slice(0, 4)).toEqual([
      'Main Builds — Newest First',
      '0.1.415   Notes pane opens the board docs, cards, stickie…   Today 4:00 PM',
      '0.1.414   Right-click   Oct 8, 4:00 PM',
      'Builds from before Oct 11 cannot be compared, so all are shown',
    ])
  })

  it('names the public build even when it is too old to list', () => {
    expect(labels(menu({ version: '0.1.415', builds, publicVersion: '0.1.300' })).slice(0, 2)).toEqual([
      'Public Build — Everyone Has 0.1.300',
      '—',
    ])
  })

  it('will not ship the public build again, or a build you are not running', () => {
    const onPublic = buildsMenuTemplate({ version: '0.1.414', builds, publicVersion: '0.1.414' }, act, NOW)
    expect(onPublic.find((i) => /Public$/.test(i.label || ''))).toMatchObject({ label: '0.1.414 Is Already Public', enabled: false })
    expect(onPublic.find((i) => /^Back/.test(i.label || '')).enabled).toBe(false)
    const local = buildsMenuTemplate({ version: '0.1.0', builds, publicVersion: '0.1.414' }, act, NOW)
    expect(local.find((i) => /^Ship/.test(i.label || ''))).toMatchObject({ label: 'Ship This Build to Everyone…', enabled: false })
  })

  it('says when it is loading, empty, or cannot reach GitHub', () => {
    expect(buildsMenuTemplate({ version: '0.1.0', loading: true }, act)[0]).toMatchObject({ label: 'Loading builds…', enabled: false })
    expect(buildsMenuTemplate({ version: '0.1.0' }, act)[0].label).toMatch(/No main builds/)
    expect(buildsMenuTemplate({ version: '0.1.0', error: 'GitHub did not accept the admin key.' }, act)[0]).toMatchObject({ enabled: false })
  })
})
