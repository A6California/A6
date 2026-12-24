import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defaultVaultPath } from './lib/paths.js'
import { openBrowser } from './lib/open-browser.js'
import { assertSupportedNode } from './lib/node-version.js'
import { initVault } from './commands/init.js'
import { seedWelcomeBoard } from './vault/welcome-board.js'
import { doctor } from './commands/doctor.js'
import { runDreamCli } from './commands/dream.js'
import { memoryDraft, memoryExport, memoryLs, memoryRm, memoryShow } from './commands/memory.js'
import { captureToVault, formatCaptureReport } from './commands/capture.js'
import { listSchedules, removeSchedule, setScheduleEnabled } from './vault/schedules.js'
import { startServer } from './runtime/serve.js'
import { installProcessCapture } from './lib/error-journal.js'
import { fetchBetaBoards, boardsFromListing, formatPlan, planCloudSync, readLocalBoards, readSyncState } from './sync/cloud-sync.js'
import { resolveListenConflict } from './lib/listen-conflict.js'
import { dictationModelsDir, downloadModels, modelsReady, removeModels, totalBytes } from './runtime/dictation/models.js'

const HELP_TEXT = `a6 — local-first canvas and Em
Requires Node 22 or newer.

  a6 init [folder]          Create a vault (default ~/Documents/A6)
  a6 serve [--vault dir]    Bind 127.0.0.1:7340 and open Home
  a6 doctor [--vault dir] [--rebuild|--reindex|--gc]
  a6 capture <url...> [--vault dir] [--board id] [--title text]
                            Save each page as vault assets. --board places the folds in a
                            staging tray. The id is the file under canvases/projects/.
                            An unknown id is refused and the real ids are listed.
                            If A6 is already open on this vault, the folds go to that window.
  a6 memory ls [--kind days|weeks|facts…] | show <YYYY-MM-DD|YYYY-Www> | rm <id> | export   (pass --vault dir)
  a6 memory draft <YYYY-Www>   Re-dream a past week to a side folder to compare with the note on disk
  a6 dream audit [--days N] | status | run | index | playbook [--dry-run|--revert] | hygiene [--apply] | reflect   ([--json] [--vault dir])
  a6 schedules ls | off <id> | on <id> | rm <id>   (pass --vault dir)
  a6 dictation status | download | rm   The on-device speech model for notes dictation

The canvas works without a model key. Keys stay in OS app-data, never in the vault.
Set A6_NO_BROWSER=1 to keep the tab from opening.
Set A6_PORT=7341 if 7340 is already in use.
`

function vaultFrom(args, cwd, env) {
  const flag = takeFlag(args, '--vault')
  if (flag) return resolve(cwd, flag)
  if (env.A6_VAULT) return resolve(env.A6_VAULT)
  const positional = args.find((a) => !a.startsWith('-'))
  if (positional && !['init', 'serve', 'doctor', 'dream', 'memory', 'schedules', 'sync'].includes(positional)) {
    return resolve(cwd, positional)
  }
  return resolve(cwd, defaultVaultPath(env.HOME))
}

function explicitVaultFrom(args, cwd, env) {
  const flag = takeFlag(args, '--vault')
  if (flag) return resolve(cwd, flag)
  if (env.A6_VAULT) return resolve(env.A6_VAULT)
  return resolve(cwd, defaultVaultPath(env.HOME))
}

function takeFlag(args, name) {
  const i = args.indexOf(name)
  if (i === -1) return null
  const value = args[i + 1]
  args.splice(i, 2)
  return value
}

function parseRemoteFile(text, name) {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${name} is not valid JSON. Save the a6_list_boards output as is.`)
  }
}

function hasFlag(args, name) {
  return args.includes(name)
}

function runHelpCli(_args, { write }) {
  write(HELP_TEXT)
  return 0
}

async function runInitCli(args, { io, ctx, write }) {
  const folder = args[0] ? resolve(io.cwd, args[0]) : vaultFrom([], io.cwd, io.env)
  const result = await initVault(folder, ctx)
  if (result.created) await seedWelcomeBoard(result.vaultRoot, ctx)
  write(`Initialized vault at ${result.vaultRoot}`)
  write(`App-data index at ${result.appData}`)
  write(`Next: a6 serve --vault ${result.vaultRoot}`)
  return 0
}

async function runServeCli(args, { io, ctx, write }) {
  const folder = vaultFrom(args, io.cwd, io.env)
  const made = await initVault(folder, ctx)
  if (made.created) await seedWelcomeBoard(made.vaultRoot, ctx)
  if (!ctx.env.A6_SERVE_EXIT) installProcessCapture({ vaultRoot: folder, ctx, source: 'runtime' })
  // A serve that exits right away (tests, scripts) runs no background jobs
  // and does not load Em's code ahead of time (serve.js warmEmCode).
  const { host, port } = await startServer(folder, ctx.env.A6_SERVE_EXIT ? { ...ctx, jobRunner: false } : { ...ctx, warmEm: true })
  const home = `http://${host}:${port}/`
  write(`A6 listening on ${home}`)
  write(`Vault ${folder}`)
  write('Canvas works without a model key. Open Em in the corner to add one.')
  if (openBrowser(home, ctx.env)) write('Opened the browser.')
  if (!ctx.env.A6_SERVE_EXIT) {
    await new Promise(() => {})
  }
  return 0
}

async function runDoctorCli(args, { io, ctx, write }) {
  const folder = vaultFrom(args, io.cwd, io.env)
  const report = await doctor(folder, {
    rebuild: hasFlag(args, '--rebuild'),
    reindex: hasFlag(args, '--reindex'),
    gc: hasFlag(args, '--gc'),
  }, ctx)
  write(JSON.stringify(report, null, 2))
  return report.errors.length ? 1 : 0
}

async function runCaptureCli(args, { io, ctx, write, err }) {
  const board = takeFlag(args, '--board')
  const title = takeFlag(args, '--title')
  const folder = explicitVaultFrom(args, io.cwd, io.env)
  const urls = args.filter((a) => !a.startsWith('-'))
  if (!urls.length) {
    err('a6 capture <url...> [--vault dir] [--board id] [--title text]')
    return 1
  }
  let result
  try {
    result = await captureToVault(folder, urls, { board, title, ctx })
  } catch (error) {
    if (error.report) write(error.report)
    throw error
  }
  write(formatCaptureReport(result))
  return result.pages.some((page) => page.status === 'captured') ? 0 : 1
}

async function runMemoryLs(folder, args, { ctx, write }) {
  const kind = takeFlag(args, '--kind')
  write(JSON.stringify(await memoryLs(folder, kind || undefined, ctx), null, 2))
  return 0
}

async function runMemoryShow(folder, args, { io, err }) {
  const key = args.find((a) => !a.startsWith('-'))
  const text = key ? await memoryShow(folder, key) : null
  if (!text) {
    err(key ? `No daily or weekly note for ${key}.` : 'a6 memory show <YYYY-MM-DD|YYYY-Www>')
    return 1
  }
  io.stdout.write(text.endsWith('\n') ? text : `${text}\n`)
  return 0
}

async function runMemoryRm(folder, args, { ctx, write, err }) {
  const id = args.find((a) => !a.startsWith('-'))
  if (!id) {
    err('a6 memory rm <id>')
    return 1
  }
  const n = await memoryRm(folder, id, ctx)
  write(`removed ${n}`)
  return n ? 0 : 1
}

async function runMemoryDraft(folder, week, { ctx, write, err }) {
  if (!week) {
    err('a6 memory draft <YYYY-Www>   e.g. a6 memory draft 2026-W39')
    return 1
  }
  write(`Re-dreaming ${week} (one model call per day, then one for the week). Your notes are not changed.`)
  const { result, dir } = await memoryDraft(folder, week, ctx)
  if (result.status === 'skipped') {
    err(result.reason === 'no-key' ? 'Add a model key in A6 Settings first.' : `Skipped (${result.reason}).`)
    return 1
  }
  for (const day of result.days) write(`  ${day.day}  ${day.status}`)
  if (!result.body) {
    err(`No weekly draft (${result.reason || result.status}).`)
    return 1
  }
  write('')
  write('=== New draft ===')
  write(result.body)
  write('')
  write('=== On disk now ===')
  write(result.current || '(no weekly note yet)')
  write('')
  write(`Drafts saved in ${dir}`)
  return 0
}

async function runMemoryExport(folder, _args, { write }) {
  write(JSON.stringify(await memoryExport(folder), null, 2))
  return 0
}

const MEMORY_SUBCOMMANDS = new Map([
  ['ls', runMemoryLs],
  ['show', runMemoryShow],
  ['rm', runMemoryRm],
  ['export', runMemoryExport],
])

async function runMemoryCli(args, run) {
  const sub = args.shift()
  // A week key is never the vault folder.
  const weekIndex = sub === 'draft' ? args.findIndex((a) => /^\d{4}-W\d{2}$/.test(a)) : -1
  const draftWeek = weekIndex >= 0 ? args.splice(weekIndex, 1)[0] : null
  const folder = vaultFrom(args, run.io.cwd, run.io.env)
  if (sub === 'draft') return runMemoryDraft(folder, draftWeek, run)
  const handler = MEMORY_SUBCOMMANDS.get(sub)
  if (handler) return handler(folder, args, run)
  run.err('a6 memory ls|show|rm|export|draft')
  return 1
}

async function runSchedulesLs(folder, write) {
  const rows = await listSchedules(folder)
  if (!rows.length) write('No schedules. Ask Em to set one up; they are saved in .a6/schedules.json.')
  for (const row of rows) write(`${row.id}  ${row.enabled ? 'on ' : 'off'}  ${row.when}`)
  if (rows.length) write('Schedules run only while A6 is open; a missed one runs once when A6 next opens that day.')
  return 0
}

async function runScheduleMutation(sub, folder, id, { write, err }) {
  if (!id) {
    err(`a6 schedules ${sub} <id>`)
    return 1
  }
  const found = sub === 'rm'
    ? await removeSchedule(folder, id)
    : await setScheduleEnabled(folder, id, sub === 'on')
  if (!found) {
    err(`No schedule ${id}. See a6 schedules ls`)
    return 1
  }
  write(sub === 'rm' ? `removed ${id}` : `${id} is ${sub}`)
  return 0
}

async function runSchedulesCli(args, { io, write, err }) {
  const sub = args.shift()
  // The id comes first, so it is never mistaken for a vault folder.
  const idIndex = args.findIndex((a, i) => !a.startsWith('-') && args[i - 1] !== '--vault')
  const id = sub !== 'ls' && idIndex >= 0 ? args.splice(idIndex, 1)[0] : null
  const folder = vaultFrom(args, io.cwd, io.env)
  if (sub === 'ls') return runSchedulesLs(folder, write)
  if (sub === 'off' || sub === 'on' || sub === 'rm') return runScheduleMutation(sub, folder, id, { write, err })
  err('a6 schedules ls|off <id>|on <id>|rm <id>')
  return 1
}

function runDreamCommand(args, { io, ctx }) {
  return runDreamCli(args, io, ctx)
}

async function runDictationCli(args, { ctx, write, err }) {
  const sub = args.shift() || 'status'
  const dir = dictationModelsDir(ctx.env)
  if (sub === 'status') {
    write(modelsReady(dir) ? `Speech model ready in ${dir}` : `Speech model not downloaded (about ${Math.round(totalBytes() / 1e6)} MB). Run: a6 dictation download`)
    return 0
  }
  if (sub === 'download') {
    write(`Downloading the speech model (about ${Math.round(totalBytes() / 1e6)} MB) from Hugging Face into ${dir}`)
    let shown = -1
    await downloadModels({
      dir,
      onProgress: ({ receivedBytes, totalBytes: all }) => {
        const pct = Math.floor((receivedBytes / all) * 10) * 10
        if (pct !== shown) { shown = pct; write(`  ${pct}%`) }
      },
    })
    write('Speech model ready. Every file matched its sha256.')
    return 0
  }
  if (sub === 'rm') {
    await removeModels({ dir })
    write(`Removed the speech model from ${dir}`)
    return 0
  }
  err('a6 dictation status|download|rm')
  return 1
}

async function runSyncCli(args, { io, ctx, write, err }) {
  const remoteFile = takeFlag(args, '--remote')
  const dryRun = hasFlag(args, '--dry-run')
  if (dryRun) args.splice(args.indexOf('--dry-run'), 1)
  if (!dryRun) {
    err('Only a6 sync --dry-run exists for now. Pushing to Beta waits on the Beta side.')
    return 1
  }
  const folder = vaultFrom(args, io.cwd, io.env)
  const remote = remoteFile
    ? boardsFromListing(parseRemoteFile(await readFile(resolve(io.cwd, remoteFile), 'utf8'), remoteFile))
    : await fetchBetaBoards({ url: io.env.A6_BETA_MCP_URL, token: io.env.A6_BETA_TOKEN })
  const local = await readLocalBoards(folder, ctx)
  const state = await readSyncState(folder, io.env)
  write(formatPlan(planCloudSync({ local, remote, state })))
  return 0
}

async function handleCliError(error, { ctx, write, err }) {
  if (error.code !== 'EADDRINUSE') {
    err(error.message || String(error))
    return 1
  }
  const port = ctx.env.A6_PORT || '7340'
  const host = ctx.env.A6_HOST || '127.0.0.1'
  const conflict = await resolveListenConflict({ host, port })
  if (conflict.kind === 'already-running') {
    write(conflict.message)
    if (openBrowser(conflict.home, ctx.env)) write('Opened the browser.')
    return 0
  }
  err(conflict.message)
  return 1
}

const CLI_COMMANDS = new Map([
  ['help', runHelpCli],
  ['--help', runHelpCli],
  ['-h', runHelpCli],
  ['init', runInitCli],
  ['serve', runServeCli],
  ['doctor', runDoctorCli],
  ['capture', runCaptureCli],
  ['memory', runMemoryCli],
  ['schedules', runSchedulesCli],
  ['dream', runDreamCommand],
  ['dictation', runDictationCli],
  ['sync', runSyncCli],
])

export async function runCli(argv, io) {
  const args = [...argv]
  const cmd = args.shift() || 'help'
  const ctx = { env: io.env, cwd: io.cwd }
  const write = (s) => io.stdout.write(`${s}\n`)
  const err = (s) => io.stderr.write(`${s}\n`)
  const run = { io, ctx, write, err }

  try {
    assertSupportedNode(ctx.env.A6_NODE_VERSION || process.versions.node)
    const handler = CLI_COMMANDS.get(cmd)
    if (!handler) {
      err(`Unknown command: ${cmd}`)
      return 1
    }
    return await handler(args, run)
  } catch (error) {
    return handleCliError(error, run)
  }
}
