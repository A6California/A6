/**
 * canvas_bash, local: a simulated bash over the vault's text (A6-594).
 *
 * Not a real shell. just-bash interprets bash in this process over an
 * in-memory filesystem built from the vault: every board, daily and weekly
 * note, and saved Em conversation as a text file. It starts no programs,
 * has no network or python, and sees no host file or environment. js-exec
 * runs JavaScript in just-bash's QuickJS sandbox (64 MB, 10 s) over the same folder.
 * Phase 2: within one Em turn, edits to the open board's file are kept;
 * a6-diff shows them, and canvas_bash_apply puts them on the board as one
 * batch (one undo step, through the same asking rule as Em's other edits). Edits to any
 * other file are gone after the command.
 */
import { shownLines } from '../utils/shownText.js'
import { readFile, stat } from 'node:fs/promises'
import { Bash, defineCommand } from 'just-bash'
import { productCanvasId, productHref } from '../storage/store.js'
import { readPlaybook, readWorkspaceIndex } from '../vault/dream-artifacts.js'
import { listDreamNoteKeys, readDreamNote } from '../vault/dream-notes.js'
import { listBoardSources } from '../vault/source-cache.js'
import { boardFiles, shapeText } from './workspace-search.js'
import { threadFiles, readMessages } from './conversation-read.js'
import { describePlan, planBoardEdits } from './canvas-bash-edit.js'
import { boardDisplayTitle } from './board-title.js'
import { CHANGES_FILE, createWorkDir, finishWorkRun, jsonTree, stagedChanges } from './canvas-bash-script.js'

export const ROOT = '/canvases'
export const MAX_COMMAND_CHARS = 64_000
const MAX_FILE_BYTES = 10 * 1024 * 1024
const MAX_TOTAL_BYTES = 60 * 1024 * 1024
const MAX_TIME_MS = 10_000
// What Em gets back. A broad grep can match far more; Em narrows and runs again.
export const MAX_RESULT_CHARS = 16_000
const MAX_PIPE_BYTES = 128 * 1024 * 1024

export const canvasBashApplySchema = {
  type: 'function',
  function: {
    name: 'canvas_bash_apply',
    description: 'Put the text edits you made with canvas_bash to the open board\'s file onto the board: one batch, one undo step. It changes the words of existing notes, text and documents only; each line it cannot place comes back with the reason and the canvas tool to use instead. The person may be asked to approve 8 or more changes first. Run a6-diff in canvas_bash first to see what will change.',
    parameters: { type: 'object', properties: {} },
  },
}

export const canvasBashSchema = {
  type: 'function',
  function: {
    name: 'canvas_bash',
    description: `Run a bash command over the text of every A6 board, daily and weekly note, and saved Em conversation. Simulated, not a real shell: no network, nothing outside ${ROOT}, 10 s per command.
Layout (no need to read a README): ${ROOT}/<board>.md (home, daily-YYYY-MM-DD, project-<name>), ${ROOT}/notes/<YYYY-MM-DD|YYYY-Www>.md, ${ROOT}/memory/index.md (workspace map when built), ${ROOT}/conversations/<board>.md, ${ROOT}/sources/<slug>.md (web pages read on this board via read_page). Board lines are [<shape id> <type>] <one paragraph>; labels and captions are [<shape id> <type>, label]. Conversation lines are [<time> <role>] <message>. Each result names the open board's file (openBoardFile).
Search in as few calls as you can, since every call costs a round: first one broad grep -rilE 'word|synonym|related' . to list the files that match, then one call that reads the best few (grep -n -m 8 'word' file1 file2, or head). Join steps in one call with ; or &&. Prefer grep (fast) to rg (slow here). Also find, cat, head, tail, wc, sort, uniq, awk, sed, cut, jq and pipes. For logic that sed and awk make awkward, write a script with a heredoc and run it with js-exec (JavaScript, require('fs'), no network, 64 MB, 10 s).
To change text on the open board: edit its file with sed -i or js-exec, keeping each line's [tag], check with a6-diff, then call canvas_bash_apply. Edits to any other file are gone after the command. Images and attached PDFs are not included, so no match is not proof that nothing exists.`,
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: `A bash command or short script, run in ${ROOT}.` },
      },
      required: ['command'],
    },
  },
}

/** Rich text → the lines Em reads: one per paragraph, list item, heading or code line (src/utils/shownText.js). */
export function textLines(value) {
  return shownLines(value)
}

/** The shape's body as lines (the part canvas_bash_apply can change). */
export function bodyLines(shape) {
  const props = shape?.props || {}
  const rich = props.htmlContent || props.content || props.text
  return typeof rich === 'string' ? textLines(rich) : []
}

/** Labels, titles, captions and visual summaries: shapeText already joins and dedupes them. */
function labelLine(shape) {
  const props = shape?.props || {}
  return shapeText({ ...shape, props: { ...props, htmlContent: undefined, content: undefined, text: undefined } })
}

/** One board as text: a header, then `[<shape id> <type>] <line>` per line of text. */
export function renderBoard({ surfaceId, kind, title, href, shapes, current }) {
  const list = Array.isArray(shapes) ? shapes : Object.values(shapes || {})
  const out = [`# ${title}`, `board: ${surfaceId}  kind: ${kind}${href ? `  open: ${href}` : ''}${current ? '  (the board open now)' : ''}`, '']
  let images = 0
  for (const shape of list) {
    if (shape?.type === 'image') images += 1
    for (const line of bodyLines(shape)) out.push(`[${shape.id} ${shape.type}] ${line}`)
    const label = labelLine(shape)
    if (label) out.push(`[${shape.id} ${shape.type}, label] ${label}`)
  }
  if (images) out.push('', `(${images} image${images === 1 ? '' : 's'} not included as text)`)
  return `${out.join('\n')}\n`
}

function renderConversation(surfaceId, messages) {
  const out = [`# Conversation on ${surfaceId}`, '']
  for (const m of messages) out.push(`[${m.at || 'undated'} ${m.role}] ${m.content.replace(/\s+/g, ' ').trim()}`)
  return `${out.join('\n')}\n`
}

function readme(surfaceId) {
  return `# What is here

${ROOT}/<board>.md            one file per board: home, daily-YYYY-MM-DD, project-<name>
${ROOT}/notes/<key>.md        A6's daily (YYYY-MM-DD) and weekly (YYYY-Www) notes
${ROOT}/memory/index.md       compiled workspace map (boards, topics, open threads) when built
${ROOT}/conversations/<board>.md  what was said with Em on that board
${ROOT}/sources/<slug>.md        full text of web pages read on this board via read_page

Board lines: [<shape id> <type>] <one paragraph of that shape's text>
Label lines: [<shape id> <type>, label] <its label, title or caption>
Conversation lines: [<time> <role>] <message>
Search in two steps: grep -rilE 'word|synonym' . lists matching files, then grep -n -m 8 'word' on the best few.
Prefer grep (fast) to rg (slow here).

The board open now is ${ROOT}/${surfaceId}.md.
JavaScript: cat > fix.js <<'EOF' ... EOF, then js-exec fix.js (require('fs') reads and
writes these files; no network). Python is not available.

To change its text: edit that file (sed -i, awk, js-exec, a heredoc), keep each line's [tag],
check with a6-diff, then call canvas_bash_apply. Changing, removing and (in plain
notes) adding lines work. New shapes, deletions, labels and formatted paragraphs
go through the canvas tools; a6-diff says which lines it cannot place.
Edits to any other file are thrown away after the command.

Images and attached PDFs are not text, so they are not here.
`
}

async function mountDreamArtifacts(files, vaultRoot) {
  const [index, playbook] = await Promise.all([
    readWorkspaceIndex(vaultRoot).catch(() => null),
    readPlaybook(vaultRoot).catch(() => null),
  ])
  if (index?.body) files[`${ROOT}/memory/index.md`] = `${index.body.trim()}\n`
  if (playbook?.body) files[`${ROOT}/memory/em-playbook.md`] = `${playbook.body.trim()}\n`
}

async function mountBoardSources(files, vaultRoot, surfaceId) {
  const sources = await listBoardSources(vaultRoot, surfaceId).catch(() => [])
  for (const source of sources) {
    files[source.bashPath] = source.raw
  }
}

/**
 * The virtual tree. Files are listed up front and read lazily, so a command
 * that touches one board reads one board. A shared byte budget stops a
 * huge vault from filling memory; a skipped file says so in its text.
 */
export async function vaultTree({ vaultRoot, surfaceId, currentBoard }) {
  let budget = MAX_TOTAL_BYTES
  const skipped = (what) => `# ${what}\n(Not loaded: this vault holds more text than one command reads. Search a narrower set of files.)\n`
  const take = async (file) => {
    const size = (await stat(file)).size
    if (size > MAX_FILE_BYTES || size > budget) return null
    budget -= size
    return readFile(file, 'utf8')
  }
  const files = { [`${ROOT}/README.md`]: readme(surfaceId) }

  for (const board of await boardFiles(vaultRoot)) {
    const id = productCanvasId(board.kind, board.id)
    if (id === surfaceId && currentBoard != null) continue
    files[`${ROOT}/${id}.md`] = async () => {
      try {
        const text = await take(board.file)
        if (text == null) return skipped(id)
        const doc = JSON.parse(text)
        return renderBoard({
          surfaceId: id, kind: board.kind, title: boardDisplayTitle(board.kind, doc.title, board.kind === 'daily' ? board.id : 'Untitled'),
          href: productHref(board.kind, board.id), shapes: doc.shapes, current: id === surfaceId,
        })
      } catch {
        return `# ${boardDisplayTitle(board.kind, '', id)}\n(This board could not be read.)\n`
      }
    }
  }

  // The open board comes from the live board, not the last save: it is the one Em edits.
  if (currentBoard != null) files[`${ROOT}/${surfaceId}.md`] = currentBoard

  const keys = await listDreamNoteKeys(vaultRoot).catch(() => ({ days: [], weeks: [] }))
  for (const key of [...keys.days, ...keys.weeks]) {
    files[`${ROOT}/notes/${key}.md`] = async () => {
      const note = await readDreamNote(vaultRoot, key).catch(() => null)
      return `# ${key.includes('-W') ? 'Weekly' : 'Daily'} note ${key}\n\n${String(note?.body || '').trim()}\n`
    }
  }

  await mountDreamArtifacts(files, vaultRoot)
  await mountBoardSources(files, vaultRoot, surfaceId)

  for (const thread of await threadFiles(vaultRoot)) {
    files[`${ROOT}/conversations/${thread.surfaceId}.md`] = async () => {
      if (thread.size > budget) return skipped(`Conversation on ${thread.surfaceId}`)
      budget -= Math.min(thread.size, MAX_FILE_BYTES)
      try {
        const { messages } = await readMessages(thread.file, thread.size)
        return renderConversation(thread.surfaceId, messages)
      } catch {
        return `# Conversation on ${thread.surfaceId}\n(Could not be read.)\n`
      }
    }
  }
  return files
}

function clip(text) {
  const value = String(text || '')
  if (value.length <= MAX_RESULT_CHARS) return { text: value, cut: false }
  return { text: value.slice(0, MAX_RESULT_CHARS), cut: true }
}

/** A plain reason and next step for a command that failed, so Em fixes it instead of guessing. */
export function failureHint(result) {
  const err = String(result?.stderr || '')
  const code = result?.exitCode
  if (/output size exceeded/i.test(err)) return { reason: 'too much output', hint: 'The search matched too much. List files first with grep -l, or use a narrower pattern.' }
  if (/timeout|time limit|exceeded \d+ms|deadline/i.test(err) || code === 124) return { reason: 'took over 10 s', hint: 'The command ran past 10 s. Search with grep -l first, then read a few files.' }
  if (/invalid regular expression|unmatched|unterminated|parse error/i.test(err)) return { reason: 'bad pattern', hint: 'The pattern did not parse. Escape ( [ { and |, or use grep -F for literal text.' }
  if (code === 127 || /command not found|not available/i.test(err)) return { reason: 'no such command', hint: 'That command is not available here. Use grep, find, sed, awk, jq or js-exec.' }
  if (/No such file or directory/i.test(err)) return { reason: 'no such file', hint: 'That file is not there. ls /canvases or grep -rl to find the right one.' }
  return { reason: 'failed', hint: 'Read stderr and try a simpler command.' }
}

function shellResult(script, result, openBoardFile) {
  const stdout = clip(result.stdout)
  const stderr = clip(result.stderr)
  const failed = result.exitCode > 1 || (result.exitCode === 1 && result.stderr && !result.stdout)
  const failure = failed ? failureHint(result) : null
  return {
    command: script,
    exitCode: result.exitCode,
    stdout: stdout.text,
    ...(stderr.text ? { stderr: stderr.text } : {}),
    ...(failure ? { failed: failure.reason, hint: failure.hint } : {}),
    ...(stdout.cut ? { truncated: `Output was cut at ${MAX_RESULT_CHARS} characters. Narrow the search (grep -l, head, a tighter pattern) and run again.` } : {}),
    ...(result.exitCode === 1 && !result.stdout && !result.stderr ? { note: 'No match. Try other words or spellings; images and PDFs are not searched.' } : {}),
    ...(openBoardFile ? { openBoardFile } : {}),
  }
}

function checkCommand(command) {
  const script = String(command || '').trim()
  if (!script) return { error: 'command is empty' }
  if (script.length > MAX_COMMAND_CHARS) return { error: `command is longer than ${MAX_COMMAND_CHARS} characters` }
  return { script: asJsExec(script) }
}

const COMMAND_START = String.raw`(^|[;&|(]\s*|\n[ \t]*)`
const NODE_INLINE = new RegExp(`${COMMAND_START}(?:node|js-exec)\\s+-[ec]\\s`, 'g')
const NODE_FILE = new RegExp(`${COMMAND_START}node\\s+(?=[\\w./-]+\\.[cm]?js\\b)`, 'g')

/**
 * The habit of typing `node` costs a failed round each time, so it runs as
 * js-exec here. Inline code runs as a module (-m), where import and require
 * both work; without it an import is a syntax error.
 */
export function asJsExec(script) {
  return script.replace(NODE_INLINE, '$1js-exec -m -c ').replace(NODE_FILE, '$1js-exec ')
}

/** The shell with the production limits; exported so tests run the same settings. */
export function newShell(files, customCommands = []) {
  return new Bash({
    files,
    cwd: ROOT,
    env: { HOME: ROOT },
    executionLimitProfile: 'hardened',
    // The output cap counts every stage of a pipe, so `grep … | head` failed once grep matched
    // over 10 MB. What Em sees is still cut to MAX_RESULT_CHARS below.
    executionLimits: { maxExecutionTimeMs: MAX_TIME_MS, maxOutputSize: MAX_PIPE_BYTES },
    customCommands,
    // js-exec: JavaScript in a QuickJS sandbox (WASM), 64 MB and the same 10 s cap.
    // It sees only this folder; fetch has no network. Python stays off.
    javascript: true,
  })
}

/** One command over the vault, nothing kept: for callers with no open board. */
export async function runCanvasBash({ vaultRoot, surfaceId, command, signal }) {
  const { script, error } = checkCommand(command)
  if (error) return { error }
  const bash = newShell(await vaultTree({ vaultRoot, surfaceId }))
  return shellResult(script, await bash.exec(script, { signal, replaceEnv: true, env: { HOME: ROOT } }))
}

/** The open board as a file, from the board Em sees now (the window's copy, not the last save). */
export function renderLiveBoard({ surfaceId, shapes, title }) {
  return renderBoard({ surfaceId, kind: surfaceId.split('-')[0], title: title || surfaceId, href: null, shapes, current: true })
}

/**
 * One Em turn's canvas_bash. Edits to the open board's file are kept between
 * commands until they are applied or the turn ends; `plan()` turns them into
 * canvas edits and `apply()` sends them to the window as one batch.
 */
export function createCanvasBashSession({ vaultRoot, surfaceId, getStoreState, title, scriptPower = false }) {
  const path = `${ROOT}/${surfaceId}.md`
  let pending = null // { base, text }: the file as first read, and as edited
  const liveShapes = () => getStoreState?.()?.shapes || {}
  // Empowered script power (canvas-bash-script.js): _json/ (open.json is the open board), _work/, _work/changes.json.
  const work = scriptPower ? createWorkDir() : null
  const liveText = () => renderLiveBoard({ surfaceId, shapes: liveShapes(), title })
  const planFor = (base, text) => planBoardEdits({ base, text, live: liveText(), shapes: liveShapes() })

  const diffCommand = (base) => defineCommand('a6-diff', async (_args, ctx) => {
    const text = await ctx.fs.readFile(path).catch(() => null)
    if (text == null || text === base) return { stdout: 'No changes to the open board yet.\n', stderr: '', exitCode: 0 }
    const plan = planFor(base, text)
    const head = `${plan.changes.length} shape${plan.changes.length === 1 ? '' : 's'} will change`
      + `${plan.refused.length ? `, ${plan.refused.length} line${plan.refused.length === 1 ? '' : 's'} cannot be placed (!)` : ''}. canvas_bash_apply puts it on the board.\n`
    return { stdout: `${head}${describePlan(plan, { maxLines: 120 })}\n`, stderr: '', exitCode: 0 }
  })

  return {
    async run({ command, signal }) {
      const { script, error } = checkCommand(command)
      if (error) return { error }
      const base = pending?.base ?? liveText()
      const given = pending?.text ?? base
      const tree = await vaultTree({ vaultRoot, surfaceId, currentBoard: given })
      if (work) Object.assign(tree, await jsonTree({ vaultRoot, surfaceId, liveShapes, title }), work.files())
      const bash = newShell(tree, [diffCommand(base)])
      const result = shellResult(script, await bash.exec(script, { signal, replaceEnv: true, env: { HOME: ROOT, OPEN_BOARD_FILE: path } }), path)
      if (work) await finishWorkRun(work, bash.fs, result)
      const after = await bash.fs.readFile(path).catch(() => null)
      if (after != null && after !== given) pending = after === base ? null : { base, text: after }
      if (pending) {
        const plan = planFor(pending.base, pending.text)
        result.pendingEdits = `${plan.changes.length} shape${plan.changes.length === 1 ? '' : 's'} changed in ${surfaceId}.md, not on the board yet`
          + `${plan.refused.length ? `; ${plan.refused.length} line${plan.refused.length === 1 ? '' : 's'} cannot be placed (see a6-diff)` : ''}. Call canvas_bash_apply to put them on the board.`
      }
      return result
    },

    hasPending: () => Boolean(pending),

    /** The change_board call staged in _work/changes.json ({ args } or { error }), or null. */
    staged: () => (work?.has(CHANGES_FILE) ? stagedChanges(work.read(CHANGES_FILE)) : null),

    /** Drops _work/changes.json once it landed, so it is not applied twice. */
    clearStaged: () => work?.remove(CHANGES_FILE),

    /** Text edits to the board's file. */
    plan() {
      if (!pending) return { changes: [], refused: [] }
      return planFor(pending.base, pending.text)
    },

    /** Sends a plan's changes as one batch: one undo step. Clears the pending edits it applied. */
    async apply({ clientBridge, plan }) {
      if (!plan.changes.length) {
        return { applied: 0, note: 'Nothing to apply: no edits to the open board file.', ...(plan.refused.length ? { notApplied: plan.refused.map((r) => r.reason) } : {}) }
      }
      const batch = {
        id: `em-text-${Date.now()}`,
        goal: 'Em text edits',
        operations: plan.changes.map((change) => ({ actionType: 'update', params: { id: change.id, config: change.config } })),
      }
      const result = await clientBridge.applyCanvasBatch(batch)
      const landed = new Set(Array.isArray(result?.updatedIds) ? result.updatedIds.map(String) : [])
      const failed = plan.changes.filter((change) => !landed.has(change.id))
      if (!failed.length) pending = null
      return {
        applied: plan.changes.length - failed.length,
        updatedIds: [...landed],
        changed: plan.changes.filter((change) => landed.has(change.id)).map((change) => ({ id: change.id, type: change.type, removed: change.removed, added: change.added })),
        ...(failed.length ? { failed: failed.map((change) => change.id), error: result?.errors?.[0] || result?.error || 'the board did not confirm every change' } : {}),
        ...(plan.refused.length ? { notApplied: plan.refused.map((r) => r.reason) } : {}),
        undo: 'One undo step reverts all of it.',
        confirmed: failed.length === 0,
      }
    },
  }
}
