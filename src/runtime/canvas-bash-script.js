/**
 * canvas_bash script power (empowered default profile, em-profiles.js).
 *
 * Three additions over plain canvas_bash, all inside the same simulated shell
 * (just-bash + QuickJS js-exec, no host files, no network):
 * - /canvases/_json/<board>.json: every board as compact structured JSON (ids, types,
 *   places, colours, frames, arrow ends, text), read-only, built lazily when read, and
 *   /canvases/_json/open.json: the open board, live, at a fixed path.
 * - /canvases/_work/: a per-turn scratchpad kept across canvas_bash calls (capped).
 * - /canvases/_work/changes.json: a staged change_board call ({ goal?, changes: [...] },
 *   the same schema) that canvas_bash_apply sends as one change_board batch with a
 *   visual receipt.
 *
 * Off when scriptPower is false (e.g. A6_EM_PROFILE=skills control arm).
 */
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { readFile, stat } from 'node:fs/promises'
import { kitIntents, readProgram } from '../../shared/svgKitProgram.js'
import { ROOT, LIB_DIR, SVG_KIT_FILE, IMAGES_DIR, safeFileStem } from './canvas-bash-paths.js'
import { imageStudyFiles } from './picture-study.js'
import { productCanvasId } from '../storage/store.js'
import { boardDisplayTitle } from './board-title.js'
import { boardFiles } from './workspace-search.js'
import { shownLines } from '../utils/shownText.js'
import { richCardMarkdownForShape } from '../canvas-engine/utils/richCardMarkdown.js'
import { compactLayoutConfig, compactLayoutItem } from '../../server/agent-v2/tools/changeBoardLayout.js'

export const WORK_DIR = `${ROOT}/_work`
export const JSON_DIR = `${ROOT}/_json`
export const CHANGES_FILE = `${WORK_DIR}/changes.json`
/** The open board's JSON at a fixed name, so Em never has to find its surface id first. */
export const OPEN_JSON = `${JSON_DIR}/open.json`
/** The open board's diagram and SVG sources, one read-only file each, so open.json stays small. */
export const COMPUTED_DIR = `${ROOT}/_computed`
export const WORK_MAX_FILES = 20
export const WORK_MAX_BYTES = 2 * 1024 * 1024
const MAX_BOARD_BYTES = 10 * 1024 * 1024
const TEXT_KEYS = ['htmlContent', 'content', 'text']
const LABEL_KEYS = ['label', 'title', 'caption', 'name']

const round = (value) => (Number.isFinite(value) ? Math.round(value) : undefined)

function bindingId(binding) {
  if (!binding) return undefined
  if (typeof binding === 'string') return binding
  return binding.shapeId || binding.id || binding.boundShapeId || undefined
}

function textOf(shape, props) {
  const md = richCardMarkdownForShape(shape)
  if (md) return md
  const rich = TEXT_KEYS.map((key) => props[key]).find((value) => typeof value === 'string' && value.trim())
  return rich ? shownLines(rich).join('\n') : undefined
}

function labelOf(props) {
  const value = LABEL_KEYS.map((key) => props[key]).find((item) => typeof item === 'string' && item.trim())
  return value ? value.trim() : undefined
}

function arrowEnds(type, props) {
  if (type !== 'arrow') return {}
  return {
    from: bindingId(props.startBinding) ?? bindingId(props.from),
    to: bindingId(props.endBinding) ?? bindingId(props.to),
  }
}

/** Where a computed item's source is mounted: <id>.svg for an SVG graphic, <id>.mmd for a Mermaid diagram. */
export function computedSourceFile(shape) {
  const ext = shape?.props?.renderer === 'svg' ? 'svg' : 'mmd'
  return `${COMPUTED_DIR}/${safeFileStem(shape.id)}.${ext}`
}

/** Em's own libraries, read-only: the SVG construction kit. */
export { LIB_DIR, SVG_KIT_FILE, IMAGES_DIR, safeFileStem }
// The pictures on the board, studied for redrawing, are a module of their own.
export { boardImagePixels, imageStudyFiles, setStudyPart, studyPartOf } from './picture-study.js'

export const POLYBOOL_FILE = `${LIB_DIR}/polybool.mjs`

export const CURVE_FIT_FILE = `${LIB_DIR}/curvefit.mjs`
/** shared/curveFit.js as text: the kit's curve fitting, a module of its own. */
export const curveFitSource = () => readFileSync(new URL('../../shared/curveFit.js', import.meta.url), 'utf8')

let svgKitText = null
/** shared/svgKit.js as text, importing its polygon library from the sandbox: the sandbox runs it as an ES module. */
export function svgKitSource() {
  svgKitText ??= readFileSync(new URL('../../shared/svgKit.js', import.meta.url), 'utf8')
    .replace("from 'polybooljs'", `from '${POLYBOOL_FILE}'`)
    .replace("from './curveFit.js'", `from '${CURVE_FIT_FILE}'`)
  return svgKitText
}

let polyBoolText = null
/** polybooljs (MIT) as an ES module: its browser build hangs itself on `window`. */
export function polyBoolSource() {
  polyBoolText ??= `const window = {};\n${readFileSync(createRequire(import.meta.url).resolve('polybooljs/dist/polybool.min.js'), 'utf8')}\nexport default window.PolyBool;\n`
  return polyBoolText
}

const FONT_SOURCE_DIR = new URL('../../shared/svgKitFonts/', import.meta.url)

/** /canvases/_lib/fonts/<face>.json: the typeface outlines lettering() draws from, each read when first used. */
export function kitFontFiles() {
  const files = {}
  for (const name of readdirSync(FONT_SOURCE_DIR)) {
    if (name.endsWith('.json')) files[`${LIB_DIR}/fonts/${name}`] = () => readFileSync(new URL(name, FONT_SOURCE_DIR), 'utf8')
  }
  return files
}

const GUIDE_SOURCE_DIR = new URL('../../server/agent-v2/skills/svg-graphics/guides/', import.meta.url)

/** /canvases/_lib/guides/<name>.md: the SVG skill's reference pages, each read only when Em opens it. */
export function kitGuideFiles() {
  const files = {}
  for (const name of readdirSync(GUIDE_SOURCE_DIR)) {
    if (name.endsWith('.md')) files[`${LIB_DIR}/guides/${name}`] = () => readFileSync(new URL(name, GUIDE_SOURCE_DIR), 'utf8')
  }
  return files
}

/** Where a kit-drawn SVG graphic's program is mounted: run it to redraw that graphic. */
export function kitProgramFile(shape) {
  return `${COMPUTED_DIR}/${safeFileStem(shape.id)}.kit.mjs`
}

const HAND_EDIT_NOTE = `// The person edited this graphic's markup by hand after this program drew it.
// Running the program as it is would replace their edits. Read the .svg beside
// this file first and carry their changes into the program.
`

/** The program as Em runs it: told which graphic it redraws, and warned when the person has edited the markup since. */
function kitProgramText(shape, saved, earlier = []) {
  return `globalThis.__A6_KIT_TARGET = ${JSON.stringify(shape.id)};\n${saved.editedByHand ? HAND_EDIT_NOTE : ''}${undoNote(shape, earlier)}${intentNote(shape.props.source)}${saved.program}`
}

const KIT_HISTORY_MAX = 5
const KIT_HISTORY_GRAPHICS = 50 // past that, the graphic seen longest ago forgets its history
const kitHistory = new Map()

/**
 * The programs this graphic had before its current one, newest first. Each
 * time a graphic is seen with a new program, the one it had is kept, so
 * "undo that" is one run of the earlier program, not a rebuild from memory.
 * Kept while the app runs; the person's own undo on the board is separate.
 */
function earlierPrograms(shape, program) {
  const key = shape.id
  const entry = kitHistory.get(key)
  if (!entry) {
    kitHistory.set(key, { current: program, earlier: [] })
    if (kitHistory.size > KIT_HISTORY_GRAPHICS) kitHistory.delete(kitHistory.keys().next().value)
    return []
  }
  // Seen again: it is the newest, so it is the last to be forgotten.
  kitHistory.delete(key)
  kitHistory.set(key, entry)
  if (entry.current !== program) {
    // Going back to an earlier version is not a new version of its own: take it out of the past.
    entry.earlier = [entry.current, ...entry.earlier.filter(old => old !== program && old !== entry.current)].slice(0, KIT_HISTORY_MAX)
    entry.current = program
  }
  return entry.earlier
}

/** For tests: forget every graphic's earlier programs. */
export function forgetKitHistory() {
  kitHistory.clear()
}

/** Where an earlier version of a graphic's program is mounted: 1 is the one before now. */
export function kitEarlierFile(shape, n) {
  return `${COMPUTED_DIR}/${safeFileStem(shape.id)}.kit.earlier-${n}.mjs`
}

function undoNote(shape, earlier) {
  if (!earlier.length) return ''
  return `// To undo: this graphic's earlier programs are beside this file, ${kitEarlierFile(shape, 1)} (the one before now)${earlier.length > 1 ? ` to earlier-${earlier.length}` : ''}. Run one to go back to it whole, or diff it against this file to take back one part.\n`
}

function earlierProgramText(shape, program, n) {
  return `globalThis.__A6_KIT_TARGET = ${JSON.stringify(shape.id)};\n// An earlier version of this graphic's program (${n} before now). Running it puts the graphic back as it was then.\n${program}`
}

/** The graphic's intended design as a comment above its program: what an edit must keep true. */
function intentNote(markup) {
  const intents = kitIntents(markup)
  if (!intents.length) return ''
  const oneLine = text => text.replace(/\s+/g, ' ')
  return `// Intended design. Keep these true when you edit; change a line only when the person asks for that change.\n${intents.map(({ part, intent }) => `//   ${part || 'the whole'}: ${oneLine(intent)}`).join('\n')}\n`
}

const hasComputedSource = (shape) => shape?.type === 'computed' && typeof shape.props?.source === 'string' && shape.props.source !== ''

/** Type-specific fields: a shape's geo and icon, a computed item's renderer and source file. */
function kindFields(shape, props) {
  if (shape.type === 'primitive') return { geo: props.geo, icon: props.icon }
  if (shape.type !== 'computed') return {}
  return { renderer: props.renderer || 'mermaid', sourceFile: hasComputedSource(shape) ? computedSourceFile(shape) : undefined }
}

/** One shape as the compact item Em reads: no undefined keys, so the JSON stays small. */
export function compactShape(shape) {
  const s = shape || {}
  const props = s.props || {}
  const item = {
    id: String(s.id ?? ''),
    type: String(s.type ?? ''),
    x: round(s.x), y: round(s.y), w: round(s.w), h: round(s.h),
    color: props.color ?? props.fill ?? (s.type === 'frame' ? props.background : undefined) ?? undefined,
    parentId: s.parentId || undefined,
    ...(s.type === 'frame' ? { layout: compactLayoutConfig(props.layout) } : {}),
    layoutItem: compactLayoutItem(props.layoutItem),
    ...kindFields(s, props),
    ...arrowEnds(s.type, props),
    text: textOf(s, props),
    label: labelOf(props),
  }
  return Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined && value !== ''))
}

/** A board as `{ surfaceId, title, shapes: [...] }`, pretty enough to grep, compact enough to read. */
export function boardJson({ surfaceId, title, shapes }) {
  const list = Array.isArray(shapes) ? shapes : Object.values(shapes || {})
  return `${JSON.stringify({ surfaceId, title, shapes: list.map(compactShape) }, null, 1)}\n`
}

async function savedBoardJson(board, id) {
  try {
    if ((await stat(board.file)).size > MAX_BOARD_BYTES) return `${JSON.stringify({ surfaceId: id, error: 'board too large to load' })}\n`
    const doc = JSON.parse(await readFile(board.file, 'utf8'))
    const title = boardDisplayTitle(board.kind, doc.title, board.kind === 'daily' ? board.id : 'Untitled')
    return boardJson({ surfaceId: id, title, shapes: doc.shapes })
  } catch {
    return `${JSON.stringify({ surfaceId: id, error: 'could not be read' })}\n`
  }
}

/** /canvases/_json/<board>.json for every board, read lazily; the open board from the live store, also as open.json. */
export async function jsonTree({ vaultRoot, surfaceId, liveShapes, title }) {
  const files = {}
  for (const board of await boardFiles(vaultRoot)) {
    const id = productCanvasId(board.kind, board.id)
    if (id !== surfaceId) files[`${JSON_DIR}/${id}.json`] = () => savedBoardJson(board, id)
  }
  const live = () => boardJson({ surfaceId, title: title || surfaceId, shapes: liveShapes() })
  files[`${JSON_DIR}/${surfaceId}.json`] = live
  files[OPEN_JSON] = live
  Object.assign(files, computedSourceFiles(liveShapes()))
  Object.assign(files, imageStudyFiles(liveShapes(), vaultRoot))
  files[SVG_KIT_FILE] = svgKitSource
  files[POLYBOOL_FILE] = polyBoolSource
  files[CURVE_FIT_FILE] = curveFitSource
  Object.assign(files, kitFontFiles())
  Object.assign(files, kitGuideFiles())
  return files
}

const KIT_RUN_FILE = `${WORK_DIR}/draw.mjs`

/**
 * Run a kit program in the sandbox and return the graphic it stages, with the
 * program saved inside. This is how a person's change to one of a graphic's
 * named values is redrawn: the same sandbox, limits and libraries as Em's own
 * runs, so a program kept in a board file never runs anywhere else.
 * @returns {Promise<{ svg: string } | { error: string }>}
 */
export async function runKitProgram({ program, shapes = [], vaultRoot = null }) {
  if (typeof program !== 'string' || !program.trim()) return { error: 'no program to run' }
  if (program.length > 200_000) return { error: 'the program is too long to run' }
  const { newShell } = await import('./canvas-bash.js')
  const files = {
    [SVG_KIT_FILE]: svgKitSource,
    [POLYBOOL_FILE]: polyBoolSource,
    [CURVE_FIT_FILE]: curveFitSource,
    ...kitFontFiles(),
    ...kitGuideFiles(),
    ...imageStudyFiles(shapes, vaultRoot),
    ...computedSourceFiles(shapes),
    [KIT_RUN_FILE]: program,
  }
  const result = await newShell(files).exec(`js-exec ${KIT_RUN_FILE} >/dev/null && cat ${CHANGES_FILE}`)
  if (result.exitCode) {
    const said = String(result.stderr || '').trim()
    return { error: !said || said.includes(CHANGES_FILE) ? 'the program staged no graphic' : said.slice(0, 400) }
  }
  try {
    const change = JSON.parse(result.stdout).changes?.[0]
    return typeof change?.source === 'string' ? { svg: change.source, updates: change.op === 'update' ? change.id : null } : { error: 'the program staged no graphic' }
  } catch {
    return { error: 'the program staged no graphic' }
  }
}

/** /canvases/_computed/<id>.svg (or .mmd) for each diagram or SVG graphic on the open board: its source as written. */
export function computedSourceFiles(shapes) {
  const files = {}
  const list = Array.isArray(shapes) ? shapes : Object.values(shapes || {})
  for (const shape of list) {
    if (!hasComputedSource(shape)) continue
    files[computedSourceFile(shape)] = shape.props.source
    const saved = shape.props.renderer === 'svg' ? readProgram(shape.props.source) : null
    if (!saved) continue
    const earlier = earlierPrograms(shape, saved.program)
    files[kitProgramFile(shape)] = kitProgramText(shape, saved, earlier)
    earlier.forEach((program, i) => { files[kitEarlierFile(shape, i + 1)] = earlierProgramText(shape, program, i + 1) })
  }
  return files
}

/** The turn's scratchpad: files under /canvases/_work/ kept from one canvas_bash call to the next. */
export function createWorkDir() {
  let files = new Map()
  return {
    files: () => Object.fromEntries(files),
    has: (path) => files.has(path),
    read: (path) => files.get(path),
    remove: (path) => files.delete(path),
    /** Keep what the shell left under _work/, up to the caps. Returns a note when something was dropped. */
    async keepFrom(fs) {
      const next = new Map()
      let bytes = 0
      let dropped = 0
      const paths = fs.getAllPaths().filter((path) => path.startsWith(`${WORK_DIR}/`)).sort()
      for (const path of paths) {
        const info = await fs.stat(path).catch(() => null)
        if (!info?.isFile) continue
        const text = await fs.readFile(path).catch(() => null)
        if (text == null) continue
        const size = Buffer.byteLength(text)
        if (next.size >= WORK_MAX_FILES || bytes + size > WORK_MAX_BYTES) { dropped += 1; continue }
        next.set(path, text)
        bytes += size
      }
      files = next
      return dropped ? `${dropped} file${dropped === 1 ? '' : 's'} in _work/ not kept (limit ${WORK_MAX_FILES} files, ${WORK_MAX_BYTES / 1024 / 1024} MB).` : ''
    },
  }
}

/** Saves _work/ files after a shell call and decorates the tool result with openBoardJson / staged notes. */
export async function finishWorkRun(work, fs, result) {
  result.openBoardJson = OPEN_JSON
  const dropped = await work.keepFrom(fs)
  if (dropped) result.workNote = dropped
  if (work.has(CHANGES_FILE)) result.staged = 'A change_board call is staged in _work/changes.json. Call canvas_bash_apply to put it on the board.'
}

/**
 * The staged change_board call in _work/changes.json: `{ args }` when it is a valid
 * `{ goal?, changes: [...] }`, `{ error }` when it is there but wrong, null when absent.
 */
export function stagedChanges(text) {
  if (text == null) return null
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return { error: `_work/changes.json is not valid JSON (${String(error.message).slice(0, 120)})` }
  }
  const value = Array.isArray(parsed) ? { changes: parsed } : parsed
  if (!value || typeof value !== 'object' || !Array.isArray(value.changes) || !value.changes.length) {
    return { error: '_work/changes.json needs { "goal": "…", "changes": [ … ] } with at least one change, in the change_board schema' }
  }
  // Dropped in silence, it would put another board's changes on the open one.
  if (value.board) return { error: '_work/changes.json changes the open board only: leave "board" out, or call change_board with "board" for another board' }
  return { args: { ...(typeof value.goal === 'string' ? { goal: value.goal } : {}), changes: value.changes } }
}

async function runStagedChanges({ toolCall, staged, canvasBash, executeCoreTool, land }) {
  const call = { ...toolCall, name: 'change_board', arguments: staged.args }
  // Words-only batches get the picture too: a script edit is the kind Em cannot see otherwise. A show-only batch does not.
  const edited = staged.args.changes.some((change) => change?.op !== 'show')
  const result = await land(call, () => executeCoreTool(call), { picture: edited })
  if (result && !result.error && result.confirmed !== false) canvasBash.clearStaged()
  return result
}

async function runPendingTextEdits({ toolCall, canvasBash, executeCoreTool, guardedBridge, land }) {
  const plan = canvasBash.plan()
  const call = { ...toolCall, arguments: { shapeIds: plan.changes.map((change) => change.id) } }
  return land(call, () => executeCoreTool(call, () => canvasBash.apply({ clientBridge: guardedBridge, plan })), {
    picture: (applied) => Boolean(applied?.applied),
    touched: (applied) => applied.updatedIds || [],
  })
}

/**
 * canvas_bash_apply on empowered: sends _work/changes.json as one change_board batch
 * (same approval, one undo, visual receipt), then any .md text edits, also with a receipt.
 */
export async function applyScriptedBash(ctx) {
  const staged = ctx.canvasBash.staged()
  if (staged?.error) return { error: staged.error, confirmed: false }
  let changesJson = null
  if (staged?.args) {
    changesJson = await runStagedChanges({ ...ctx, staged })
    if (!ctx.canvasBash.hasPending()) return changesJson
  }
  const applied = await runPendingTextEdits(ctx)
  return changesJson ? { ...applied, changesJson } : applied
}

export const canvasBashScriptSchema = {
  type: 'function',
  function: {
    name: 'canvas_bash',
    description: `Run a bash command over the text of every A6 board, daily and weekly note, and saved Em conversation. Simulated, not a real shell: no network, nothing outside ${ROOT}, 10 s per command.
Layout: ${ROOT}/<board>.md (home, daily-YYYY-MM-DD, project-<name>), ${ROOT}/notes/<YYYY-MM-DD|YYYY-Www>.md, ${ROOT}/conversations/<board>.md. Board lines are [<shape id> <type>] <one paragraph>. $OPEN_BOARD_FILE and each result's openBoardFile name the open board's .md file.
Structured boards: ${OPEN_JSON} is always the open board (live), as { surfaceId, title, shapes: [{ id, type, x, y, w, h, color, parentId, from, to, text, label }] }; arrows carry from/to ids. Other boards are ${JSON_DIR}/<board>.json in the same shape. Read-only.
Diagrams and SVG graphics: each one's source is ${COMPUTED_DIR}/<id>.svg (or .mmd), named by its sourceFile; transform it in js-exec and stage { "op": "update", "id", "source" } (or create type "svg" with source) in ${CHANGES_FILE}. To draw an SVG graphic, write a .mjs program on the construction kit ${SVG_KIT_FILE} (exact points, mirrors, smooth curves, named parts; its stage() writes ${CHANGES_FILE}). A kit-drawn graphic's program is ${COMPUTED_DIR}/<id>.kit.mjs: change a value in it and run it to redraw that graphic. To redraw a picture on the board as an SVG graphic, read ${IMAGES_DIR}/<image id>.measure.txt (its colours and each region's box, centre, circle or outline, in picture pixels) and load ${IMAGES_DIR}/<image id>.trace.json in the kit with traced() (every region as a ready shape); for a line drawing, ${IMAGES_DIR}/<image id>.lines.json with lines() gives every stroke's centre line as its own path, to redraw clean at one width and take apart by box.
Scratchpad: files you write under ${WORK_DIR}/ stay for the rest of this turn (${WORK_MAX_FILES} files, 2 MB), so save extracted data or a helper script once and reuse it.
JavaScript: cat > ${WORK_DIR}/x.js <<'EOF' … EOF; js-exec ${WORK_DIR}/x.js (require('fs'), no network, 64 MB, 10 s).
Large or exact batches: for math or filters over 5 or more items, or any rule applied to many items (colours, prefixes, totals), read ${OPEN_JSON} in js-exec, compute every value there, and write one change_board call to ${CHANGES_FILE} ({ "goal": "…", "changes": [ … ] }, the same ops and fields as change_board: update with id and text or color, create, connect, show…). Then call canvas_bash_apply: it applies as one undo step and answers with a picture of what changed. For 1 to 3 simple edits, call change_board directly.
For word edits in place you can instead edit $OPEN_BOARD_FILE with sed -i, check a6-diff, then canvas_bash_apply.
Search in as few calls as you can: grep -rilE 'word|synonym' . lists files, then read the best few. Join steps with ; or &&. Images and attached PDFs are not included.`,
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: `A bash command or short script, run in ${ROOT}.` },
      },
      required: ['command'],
    },
  },
}

export const canvasBashApplyScriptSchema = {
  type: 'function',
  function: {
    name: 'canvas_bash_apply',
    description: `Put what you staged with canvas_bash on the board: ${CHANGES_FILE} (one change_board call, any size) when it is there, and the text edits you made to the open board's .md file. One batch each, one undo step; the answer carries a picture of what changed. Removing 3 or more of the person's items asks them first.`,
    parameters: { type: 'object', properties: {} },
  },
}
