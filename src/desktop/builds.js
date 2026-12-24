import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { compareVersions, downloadBytes, githubHeaders, parseShaSums, pickMacZip, runFile } from './updates.js'

// A6 → Builds, in the founder's copy of the Mac app. Main builds are the
// desktop-mac runs in the private source repo (package.json "a6.buildsRepo");
// reading them and shipping one needs the admin key (fine-grained, Actions:
// Read and write on that repo). Shipping runs the release workflow, which
// publishes that exact build to the public update repo.

const API = 'https://api.github.com'
const DAY = 24 * 60 * 60 * 1000
export const BUILD_ARTIFACT = 'A6-mac-arm64-unsigned'
// desktop-mac keeps a main artifact this long, then the pack job deletes older main
// copies so only the newest MAIN_KEEP remain (scripts/prune-mac-artifacts.mjs).
export const KEEP_DAYS = 14
export const MAIN_KEEP = 3

/**
 * Why GitHub said no, in plain words. A 403 can be a rate limit, an org rule (for example a
 * fine-grained key that lives longer than the org allows), or a missing permission, and only
 * GitHub's own message tells them apart, so it is kept.
 */
export async function refusal(res) {
  const body = await res.json().catch(() => ({}))
  const said = String(body?.message || '').trim()
  const limited = res.status === 403
    && (res.headers?.get?.('x-ratelimit-remaining') === '0' || /rate limit/i.test(said))
  if (limited) {
    const reset = Number(res.headers?.get?.('x-ratelimit-reset')) * 1000
    const at = reset ? ` after ${new Date(reset).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ' in a few minutes'
    return `GitHub is limiting requests from this key. Use Refresh List${at}.`
  }
  const base = 'The admin key cannot reach A6-local builds. It needs Actions: Read and write on A6-local.'
  return said ? `${base} GitHub said (${res.status}): ${said}` : `${base} GitHub said ${res.status}.`
}

async function github(url, { token, fetchImpl = fetch, method = 'GET', body } = {}) {
  const res = await fetchImpl(url, {
    method,
    headers: { ...githubHeaders(token), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  if (res.status === 401) throw new Error('GitHub did not accept the admin key. Paste a new one in Settings → Builds.')
  if (res.status === 403 || res.status === 404) throw new Error(await refusal(res))
  if (!res.ok) throw new Error(`GitHub answered ${res.status}.`)
  return res.status === 204 ? null : res.json()
}

/** A pasted GitHub token, trimmed; throws when it is clearly not one. */
export function cleanAdminKey(raw) {
  const key = String(raw || '').trim()
  if (!/^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/.test(key)) {
    throw new Error('That does not look like a GitHub token. It starts with github_pat_.')
  }
  return key
}

/** Throws a plain-language error unless `token` can read the repo's desktop-mac runs. */
export async function checkAdminKey({ repo, token, fetchImpl }) {
  await github(`${API}/repos/${repo}/actions/workflows/desktop-mac.yml/runs?per_page=1`, { token, fetchImpl })
}

/**
 * What the build is, in plain words: the commit's first line, or for a merged PR the PR title
 * GitHub puts after "Merge pull request #n …", without the `feat:` prefix or `(#n)` suffix.
 */
export function buildTitle(run) {
  const lines = String(run.head_commit?.message || run.display_title || '').split('\n').map((l) => l.trim()).filter(Boolean)
  const pr = lines[0]?.match(/^Merge pull request (#\d+)/)
  const title = (pr ? lines[1] || `Pull request ${pr[1]}` : lines[0] || '')
    .replace(/^[a-z]+(\([^)]*\))?!?:\s*/i, '')
    .replace(/\s*\(#\d+\)$/, '')
  return title.charAt(0).toUpperCase() + title.slice(1)
}

// The files desktop/electron-builder.yml packs, plus what Vite builds dist/ from.
const APP_FILE = /^(desktop\/(main\.js|preload\.cjs)|src\/|server\/|shared\/|routes\/|public\/|bin\/a6\.js$|index\.html$|vite\.config\.js$|package(-lock)?\.json$)/
const NOT_PACKED = /(\.test\.js$|(^|\/)test\/)/

export function isAppFile(file) {
  return APP_FILE.test(file) && !NOT_PACKED.test(file)
}

/** Does any of these changed paths end up inside A6.app? */
export function changesApp(files = []) {
  return files.some(isAppFile)
}

// desktop-mac uploads an empty-ish artifact named APP_ARTIFACT_PREFIX + fingerprint, so the
// Builds menu can tell two builds hold the same app with only Actions: Read.
export const APP_ARTIFACT_PREFIX = 'A6-app-'

/** Hash of the packed source files, from `git ls-tree -r <commit>` output. */
export function appFingerprint(lsTree) {
  const lines = String(lsTree).split('\n').filter((line) => {
    const tab = line.indexOf('\t')
    return tab > 0 && isAppFile(line.slice(tab + 1))
  })
  return createHash('sha256').update(lines.sort().join('\n')).digest('hex').slice(0, 16)
}

/** Artifacts for one run, or [] when GitHub cannot list them. */
async function runArtifacts({ repo, token, fetchImpl = fetch, runId }) {
  try {
    const res = await fetchImpl(`${API}/repos/${repo}/actions/runs/${runId}/artifacts`, { headers: githubHeaders(token) })
    if (!res.ok) return []
    const data = await res.json()
    return data?.artifacts || []
  } catch {
    return []
  }
}

/** The app fingerprint desktop-mac recorded, or '' for builds made before it did. */
function fingerprintFrom(artifacts) {
  const artifact = artifacts.find((a) => a.name?.startsWith(APP_ARTIFACT_PREFIX))
  return artifact ? artifact.name.slice(APP_ARTIFACT_PREFIX.length) : ''
}

/** True when the unsigned Mac zip is still on the run. */
export function hasLiveMacBuild(artifacts) {
  return artifacts.some((a) => a.name === BUILD_ARTIFACT && !a.expired)
}

/**
 * Fallback for builds without a fingerprint: true / false when GitHub compare says whether the app
 * changed between two commits; null when it cannot tell (no Contents: Read, or too many files).
 */
async function appChangedBetween({ repo, token, fetchImpl = fetch, base, head }) {
  try {
    const res = await fetchImpl(`${API}/repos/${repo}/compare/${base}...${head}?per_page=300`, { headers: githubHeaders(token) })
    if (!res.ok) return null
    const data = await res.json()
    const files = (data?.files || []).map((f) => f.filename)
    if (changesApp(files)) return true
    return files.length >= 300 ? null : false
  } catch {
    return null
  }
}

/**
 * Successful desktop-mac runs on main that can still be downloaded, newest first.
 * desktop-mac stamps each build `<major.minor>.<run number>`; `base` is this app's major.minor.
 * A build can hold only CI or docs changes, so each one also says whether its app differs from the
 * build before it (`appChanged`: true, false, or null when unknown) and, if not, which build
 * it matches (`sameAppAs`). It compares the app fingerprints desktop-mac records, and falls back
 * to GitHub compare for older builds.
 */
export async function listMainBuilds({ repo, token, base, limit = 20, now = Date.now(), fetchImpl }) {
  const data = await github(
    `${API}/repos/${repo}/actions/workflows/desktop-mac.yml/runs?branch=main&status=success&per_page=${Math.min(100, limit * 2 + 1)}`,
    { token, fetchImpl },
  )
  const runs = (data?.workflow_runs || [])
    .filter((run) => run.event !== 'pull_request' && now - Date.parse(run.created_at) < KEEP_DAYS * DAY)
  const rows = await Promise.all(runs.map(async (run) => ({
    run,
    artifacts: await runArtifacts({ repo, token, fetchImpl, runId: run.id }),
  })))
  // A run with no zip was pruned or expired. The menu only offers what can still be downloaded.
  const downloadable = rows.filter((row) => hasLiveMacBuild(row.artifacts)).slice(0, limit + 1)
  const shown = downloadable.slice(0, limit)
  const prints = downloadable.map((row) => fingerprintFrom(row.artifacts))
  const changed = await Promise.all(shown.map((row, i) => {
    const run = row.run
    const older = downloadable[i + 1]?.run
    if (!older) return null
    if (prints[i] && prints[i + 1]) return prints[i] !== prints[i + 1]
    if (!run.head_sha || !older.head_sha) return null
    return appChangedBetween({ repo, token, fetchImpl, base: older.head_sha, head: run.head_sha })
  }))
  const builds = shown.map((row, i) => ({
    runId: row.run.id,
    version: `${base}.${row.run.run_number}`,
    title: buildTitle(row.run),
    createdAt: row.run.created_at,
    appChanged: changed[i],
  }))
  for (let i = builds.length - 1; i >= 0; i -= 1) {
    const older = builds[i + 1]
    if (builds[i].appChanged === false && older) builds[i].sameAppAs = older.sameAppAs || older.version
  }
  return builds
}

// desktop-mac keeps PR and other non-main artifacts this long. No keep-count.
export const PR_KEEP_DAYS = 2

/**
 * The newest downloadable Mac build of each open PR, newest first: { pr, runId, version, title, createdAt }.
 * GitHub fills a run's `pull_requests` only while its PR is open, so merged and closed PRs drop out.
 * A PR run whose gate skipped the Mac pack still reports success, so each one is checked for its artifact.
 * Most PR runs skip the pack, so every page inside the keep window is read, not just the newest runs.
 */
export async function listPrBuilds({ repo, token, base, limit = 8, now = Date.now(), fetchImpl = fetch, maxPages = 5 }) {
  const since = encodeURIComponent(`>=${new Date(now - PR_KEEP_DAYS * DAY).toISOString().slice(0, 19)}Z`)
  const runs = []
  for (let page = 1; page <= maxPages; page += 1) {
    const data = await github(
      `${API}/repos/${repo}/actions/workflows/desktop-mac.yml/runs?event=pull_request&status=success&created=${since}&per_page=100&page=${page}`,
      { token, fetchImpl },
    )
    const batch = data?.workflow_runs || []
    runs.push(...batch)
    if (batch.length < 100) break
  }
  const byPr = new Map()
  for (const run of runs) {
    const pr = run.pull_requests?.[0]?.number
    if (!pr || now - Date.parse(run.created_at) >= PR_KEEP_DAYS * DAY) continue
    if (!byPr.has(pr)) byPr.set(pr, [])
    byPr.get(pr).push(run)
  }
  const found = await Promise.all([...byPr.entries()].slice(0, limit).map(async ([pr, runs]) => {
    for (const run of runs.slice(0, 5)) {
      const res = await fetchImpl(`${API}/repos/${repo}/actions/runs/${run.id}/artifacts`, { headers: githubHeaders(token) }).catch(() => null)
      const artifacts = res?.ok ? (await res.json())?.artifacts || [] : []
      if (artifacts.some((a) => a.name === BUILD_ARTIFACT && !a.expired)) {
        // A PR run's display_title is the PR title; head_commit is only the latest push.
        return { pr, runId: run.id, version: `${base}.${run.run_number}`, title: buildTitle({ display_title: run.display_title }), createdAt: run.created_at }
      }
    }
    return null
  }))
  return found.filter(Boolean)
}

/**
 * Download one build's artifact (main or PR) into `dir`, unpack it, and return the Mac zip
 * inside, refused unless the build's own SHA256SUMS.txt matches it.
 */
export async function downloadBuild(build, { repo, token, dir, run = runFile, fetchImpl = fetch, onProgress }) {
  const data = await github(`${API}/repos/${repo}/actions/runs/${build.runId}/artifacts`, { token, fetchImpl })
  const artifact = (data?.artifacts || []).find((a) => a.name === BUILD_ARTIFACT && !a.expired)
  if (!artifact) {
    throw new Error(build.pr
      ? `A6 ${build.version} (PR #${build.pr}) can no longer be downloaded. GitHub keeps PR builds for ${PR_KEEP_DAYS} days.`
      : `A6 ${build.version} can no longer be downloaded. A main build stays for ${KEEP_DAYS} days, and only the newest ${MAIN_KEEP} stay.`)
  }
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  // The artifact zip endpoint answers 415 to Accept: application/octet-stream; it only takes the JSON type.
  const { bytes } = await downloadBytes(artifact.archive_download_url, {
    token, size: artifact.size_in_bytes, accept: 'application/vnd.github+json', fetchImpl, onProgress,
  })
  const outer = path.join(dir, 'build.zip')
  await writeFile(outer, bytes)
  const files = path.join(dir, 'build')
  const unzip = await run('/usr/bin/ditto', ['-x', '-k', outer, files])
  if (unzip.code !== 0) throw new Error(`Could not unpack the build: ${unzip.stderr.trim() || 'ditto failed'}`)
  const zip = pickMacZip((await readdir(files)).map((name) => ({ name })))
  if (!zip) throw new Error(`A6 ${build.version} has no Mac zip in it.`)
  const zipPath = path.join(files, zip.name)
  const expected = parseShaSums(await readFile(path.join(files, 'SHA256SUMS.txt'), 'utf8').catch(() => ''))[zip.name]
  const actual = createHash('sha256').update(await readFile(zipPath)).digest('hex')
  if (!expected || expected !== actual) throw new Error('The build did not match its checksum. Nothing was changed.')
  return { zipPath }
}

/** Start the release workflow for one main build. Returns when GitHub has queued it.
 *  dry_run is false so this publishes. Run workflow on GitHub defaults to a dry run. */
export async function shipBuild(build, { repo, token, fetchImpl }) {
  await github(`${API}/repos/${repo}/actions/workflows/release.yml/dispatches`, {
    token,
    fetchImpl,
    method: 'POST',
    body: { ref: 'main', inputs: { run_id: String(build.runId), dry_run: 'false' } },
  })
}

/** Wait for the release run started at `since` (ms) to finish: { conclusion, url }. */
export async function waitForRelease({
  repo, token, since, fetchImpl, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), every = 10_000, timeout = 20 * 60_000,
}) {
  const fallback = `https://github.com/${repo}/actions/workflows/release.yml`
  for (let waited = 0; waited < timeout; waited += every) {
    await sleep(every)
    const data = await github(`${API}/repos/${repo}/actions/workflows/release.yml/runs?event=workflow_dispatch&per_page=5`, { token, fetchImpl })
    // A minute of slack for the Mac clock against GitHub's.
    const run = (data?.workflow_runs || []).find((r) => Date.parse(r.created_at) >= since - 60_000)
    if (run?.status === 'completed') return { conclusion: run.conclusion, url: run.html_url || fallback }
  }
  return { conclusion: 'unknown', url: fallback }
}

/** "Today 2:56 PM", "Yesterday 9:10 AM", "Oct 8, 2:01 PM" in the Mac's time zone. */
export function buildDate(iso, now = Date.now(), timeZone = undefined) {
  const day = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms)
  const ms = Date.parse(iso)
  const time = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(ms)
  if (day(ms) === day(now)) return `Today ${time}`
  if (day(ms) === day(now - DAY)) return `Yesterday ${time}`
  return `${new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(ms)}, ${time}`
}

function short(text, max = 48) {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
}

/** Split text into lines of at most `max` characters, at spaces, so a menu shows all of it. */
export function wrap(text, max = 70, lines = 4) {
  const out = []
  let line = ''
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > max) {
      out.push(line)
      line = word
    } else line = line ? `${line} ${word}` : word
  }
  if (line) out.push(line)
  if (out.length > lines) out.splice(lines - 1, out.length, short(out.slice(lines - 1).join(' '), max))
  return out.map((l) => short(l, max))
}

export const MENU_BUILDS = 10

/**
 * The A6 → Builds submenu. `state`: { version, builds, prBuilds, publicVersion, loading, error }.
 * `act`: { tryBuild(build), ship(build), backToPublic(), refresh() }.
 * The public build gets its own section. Builds whose app matches the build before them
 * are hidden (unless A6 is running one), since switching to one changes nothing.
 * Open PRs lists green PR builds to try before merging; only a main build can ship.
 */
export function buildsMenuTemplate(
  { version, builds = [], prBuilds = [], publicVersion = '', loading = false, error = '' }, act, now = Date.now(), timeZone = undefined,
) {
  const running = builds.find((b) => b.version === version)
  const runningPr = prBuilds.find((b) => b.version === version)
  const newerThanPublic = !publicVersion || compareVersions(version, publicVersion) > 0
  const row = (build) => ({
    label: [
      build.version,
      build.pr ? `#${build.pr}` : '',
      short(build.title),
      buildDate(build.createdAt, now, timeZone),
      build.appChanged === false && build.sameAppAs ? `same app as ${build.sameAppAs}` : '',
    ].filter(Boolean).join('   '),
    type: 'checkbox',
    checked: build.version === version,
    click: () => act.tryBuild(build),
  })
  const items = []
  if (error) for (const line of wrap(error, 70)) items.push({ label: line, enabled: false })
  else if (loading && !builds.length) items.push({ label: 'Loading builds…', enabled: false })
  else if (!builds.length) items.push({ label: `No main builds from the last ${KEEP_DAYS} days`, enabled: false })
  if (builds.length && publicVersion) {
    const pub = builds.find((b) => b.version === publicVersion)
    items.push({ label: pub ? 'Public Build — Everyone Has This' : `Public Build — Everyone Has ${publicVersion}`, enabled: false })
    if (pub) items.push(row(pub))
    items.push({ type: 'separator' })
  }
  if (builds.length) {
    const others = builds.filter((b) => b.version !== publicVersion)
    const visible = others.filter((b) => b.appChanged !== false || b.version === version).slice(0, MENU_BUILDS)
    const shownUpTo = visible.length ? others.indexOf(visible.at(-1)) : others.length
    const hidden = others.filter((b, i) => i < shownUpTo && b.appChanged === false && b.version !== version).length
    items.push({ label: 'Main Builds — Newest First', enabled: false })
    for (const build of visible) items.push(row(build))
    if (hidden) {
      items.push({ label: `${hidden} ${hidden === 1 ? 'build' : 'builds'} with no app changes (CI or docs only) hidden`, enabled: false })
    } else if (builds.length > 1 && builds.every((b) => b.appChanged == null)) {
      items.push({ label: 'Builds from before Oct 11 cannot be compared, so all are shown', enabled: false })
    }
  }
  if (!error && (builds.length || prBuilds.length)) {
    items.push({ type: 'separator' }, { label: 'Open PRs — Try Before Merging', enabled: false })
    for (const build of prBuilds) items.push(row(build))
    if (!prBuilds.length) items.push({ label: 'Label a PR mac-build to get its build here', enabled: false })
  }
  items.push({ type: 'separator' })
  if (runningPr) {
    items.push({ label: `PR #${runningPr.pr} Builds Can't Ship — Merge, Then Ship the Main Build`, enabled: false })
  } else if (running && !newerThanPublic) {
    items.push({ label: `${version} Is Already Public`, enabled: false })
  } else {
    items.push({
      label: running ? `Ship ${version} to Everyone…` : 'Ship This Build to Everyone…',
      enabled: Boolean(running),
      toolTip: running ? '' : 'Switch to a main build first, then ship the one you tried.',
      click: () => act.ship(running),
    })
  }
  items.push({
    label: publicVersion ? `Back to Public Build (${publicVersion})` : 'Back to Public Build',
    enabled: Boolean(publicVersion) && version !== publicVersion,
    click: () => act.backToPublic(),
  })
  items.push({ type: 'separator' }, { label: 'Refresh List', click: () => act.refresh() })
  return items
}
