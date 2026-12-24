#!/usr/bin/env node
/**
 * Two doors, one set of rules: rule code may not grow back in the person's door.
 *
 * The board changes through two doors. Em's is the board engine
 * (src/canvas-engine/core/boardEngine.js). The person's is the store, the
 * gestures, the keys and the menus. Both stay, but every board rule (what moves
 * with a frame, what a delete takes, how stacking is renumbered, what a drop
 * joins) lives once, in the board core (scripts/board-core.json), and both doors
 * call it.
 *
 * A script cannot tell a rule from a gesture in general. It can see the few
 * things a rule about the board's structure has to do. This check reads the
 * window's code outside the board core and lists each place that:
 *
 *   contents   works out what a frame or group holds, or who shares a parent
 *   parent     sets a shape's parentId
 *   stacking   sets a shape's zIndex
 *   lock       sets a shape's locked
 *   by hand    gives the store shapes that no board core function made
 *   write      writes shapes one by one where a whole rule belongs: in a menu,
 *              a key, a mind-map action or a store action
 *   copy       repeats the body of a board core function
 *
 * The places that exist today are listed one by one in
 * scripts/board-doors-baseline.json. A new one fails, even when the same PR
 * removes another. Removing one always passes. A function moved to another file
 * under the same name, and a renamed file, keep their entries.
 *
 * A gesture that only works on the item in hand (its x, y, w, h, rotation or
 * props, live during a drag) is not a rule and is not listed.
 *
 * What it does not see: sizes and positions of several items worked out in a
 * gesture, a rule changed inside a place already on the list, what a style
 * change means for a type of item, and where a lock is respected. Only a test
 * that runs both doors on the same board can show those agree.
 *
 * A PR that really must add one says so in its body, `Doors: worse — <why>`,
 * and adds the line to the list with `npm run check:doors -- --update`.
 *
 *   npm run check:doors                     check the working copy against the list
 *   npm run check:doors -- --update         rewrite the list from the code
 *   node scripts/check-board-doors.mjs --base <sha> [--head <sha>] [--body-file <file>]
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Linter } from 'eslint'
import { BOARD_CORE, git, layerOf, parseRenames, productFiles, readArg, readBody, resolveImport } from './check-layers.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const BASELINE_FILE = 'scripts/board-doors-baseline.json'

const STORE_FILE = 'src/canvas-engine/core/store.js'

/** The bench only fills test boards, and the exporters only read. */
const NOT_A_DOOR = /^src\/canvas-engine\/(bench|export)\//

/** The window's code outside the board core. */
export const isDoorFile = (file) => !BOARD_CORE.has(file) && !NOT_A_DOOR.test(file)
  && (file.startsWith('src/utils/') || ['board', 'app'].includes(layerOf(file)))

/** Where one action is one change, so it should be one rule: menus, keys, mind-map actions, store actions. */
const isActionFile = (file) => file === STORE_FILE || /^src\/canvas-engine\/(mindmap\/|rendering\/[^/]*(menu|keymap))/i.test(file)

/** In the mind-map code `parentId` is a node's parent idea, not the frame or group around a shape. */
const isMindMapFile = (file) => file.startsWith('src/canvas-engine/mindmap/')

const CONTENTS_CALLS = new Set(['getContainerDescendants', 'getDirectChildren', 'buildChildIndex', 'withFrameDescendants', 'getFrameChildren', 'getFrameDescendants'])
const STORE_WRITES = new Set(['addShape', 'restoreShapes', 'updateShape', 'updateShapes', 'deleteShape', 'deleteShapes', 'setParent', 'addShapeCommand', 'updateShapesCommand', 'deleteShapesCommand'])
/** Board core functions that only carry a change out. What the change is was decided by the caller. */
const CORE_WRITES = new Set(['applyShapePatches', 'applyShapeRestores', 'applyShapeDeletes'])
const STRUCTURE = { parentId: 'parent', zIndex: 'stacking', locked: 'lock' }

const MEANS = {
  contents: 'works out what a frame or group holds',
  parent: 'sets a shape\'s parent',
  stacking: 'sets a shape\'s place in the stack',
  lock: 'sets a shape\'s lock',
  'by hand': 'gives the store shapes that no board core function made',
  write: 'writes shapes one by one in an action',
  copy: 'repeats a board core function',
}

// ── Reading the code ────────────────────────────────────────────────────────

const linter = new Linter()
const LANGUAGE = { ecmaVersion: 'latest', sourceType: 'module', parserOptions: { ecmaFeatures: { jsx: true } } }

function parse(file, source) {
  const broken = linter.verify(source, { languageOptions: LANGUAGE }).find((m) => m.fatal)
  if (broken) throw new Error(`check-board-doors: cannot read ${file}: ${broken.message}`)
  return linter.getSourceCode()
}

/** `a` for `a`, `x.a` and `x?.a`; '' for anything else. */
function nameOf(node) {
  if (node?.type === 'ChainExpression') return nameOf(node.expression)
  if (node?.type === 'MemberExpression') return node.computed ? '' : node.property.name
  return node?.type === 'Identifier' ? node.name : ''
}

const isFunction = (node) => /Function/.test(node?.type || '')

/** The two halves of an undo command say nothing about whose they are. */
const UNDO_HALVES = new Set(['apply', 'revert'])

/** The nearest named function around a node. */
function functionAround(node) {
  for (let at = node; at; at = at.parent) {
    if (!isFunction(at)) continue
    const owner = at.parent?.type === 'CallExpression' ? at.parent.parent : at.parent
    const name = at.id?.name || (owner?.type === 'VariableDeclarator' && owner.id.name) || (owner?.type === 'Property' && nameOf(owner.key))
    if (name && !UNDO_HALVES.has(name)) return name
  }
  return '(top of file)'
}

/** Local names imported from the board core: { local: imported }. */
function coreImports(file, ast) {
  const names = {}
  for (const node of ast.body) {
    if (node.type !== 'ImportDeclaration' || !resolveImport(file, node.source.value, BOARD_CORE)) continue
    for (const s of node.specifiers) names[s.local.name] = s.imported?.name || s.local.name
  }
  return names
}

/** Where a name was defined: ESLint's `{ type: 'Variable' | 'Parameter' | ..., node }`, or undefined. */
function definitionOf(code, node) {
  for (let scope = code.getScope(node); scope; scope = scope.upper) {
    const found = scope.set.get(node.name)
    if (found) return found.defs[0]
  }
  return undefined
}

/** The value a plain `const name = value` gave a name, or null. */
function initOf(code, node) {
  const defined = definitionOf(code, node)
  return defined?.type === 'Variable' && defined.node.id.type === 'Identifier' ? defined.node.init : null
}

/** Whether a value is what a board core function returned, or a field of it. */
function madeByCore(code, core, node) {
  if (node?.type === 'CallExpression') return node.callee.type === 'Identifier' && node.callee.name in core
  if (node?.type === 'MemberExpression') return madeByCore(code, core, node.object)
  if (node?.type === 'Identifier') return node.name in core || madeByCore(code, core, initOf(code, node))
  return false
}

/** What a `set` argument or a rule gives back: the object itself, or each value the function returns. */
function valuesGiven(code, arg) {
  if (!arg) return []
  if (arg.type === 'ConditionalExpression') return [arg.consequent, arg.alternate].flatMap((side) => valuesGiven(code, side))
  if (!isFunction(arg)) return [arg]
  if (arg.body.type !== 'BlockStatement') return valuesGiven(code, arg.body)
  const values = []
  walk(code, arg.body, (node) => { if (node.type === 'ReturnStatement') values.push(...valuesGiven(code, node.argument)) }, isFunction)
  return values
}

function walk(code, node, visit, skip = () => false) {
  visit(node)
  for (const key of code.visitorKeys[node.type] || []) {
    for (const child of [node[key]].flat()) if (child && !skip(child)) walk(code, child, visit, skip)
  }
}

/** A state change that carries shapes the board core did not make. */
function shapesByHand(code, core, given) {
  const isName = given.type === 'Identifier'
  // `return state`: nothing changed.
  if (isName && definitionOf(code, given)?.type === 'Parameter') return false
  const value = (isName && initOf(code, given)) || given
  if (value.type !== 'ObjectExpression') return !madeByCore(code, core, value)
  const shapes = value.properties.find((p) => p.type === 'Property' && nameOf(p.key) === 'shapes')
  return Boolean(shapes) && !madeByCore(code, core, shapes.value)
}

// ── The signs ───────────────────────────────────────────────────────────────

function callSign(file, code, core, node) {
  const name = nameOf(node.callee)
  const real = node.callee.type === 'Identifier' ? core[name] || name : name
  if (CONTENTS_CALLS.has(real)) return 'contents'
  if (CORE_WRITES.has(real) || (STORE_WRITES.has(real) && isActionFile(file))) return `write ${real}`
  const rule = name === 'applyBoardRule' ? node.arguments[1] : null
  const change = rule || (name === 'setState' || (file === STORE_FILE && name === 'set') ? node.arguments[0] : null)
  // Another store's setState may be given anything; only an object that names `shapes` is ours.
  const ours = (value) => name !== 'setState' || value.type === 'ObjectExpression'
  return valuesGiven(code, change).some((value) => ours(value) && shapesByHand(code, core, value)) ? 'by hand' : ''
}

/** `s.parentId === frameId`: picks out who is in a frame. A check for no parent, or on a mind-map node, is not that. */
function comparesParents(code, node) {
  if (!/^[!=]==?$/.test(node.operator)) return false
  const sides = [node.left, node.right]
  if (sides.some((side) => side.type === 'Literal' || side.name === 'undefined')) return false
  return sides.some((side) => nameOf(side) === 'parentId' && side.type !== 'Identifier' && !/\bmm\(|\bmeta\b|mindmap/.test(code.getText(side)))
}

/** Set in a style, or in a mind-map node's own record, it is not about the shape. */
function isAboutShape(node) {
  for (let at = node.parent; at && !isFunction(at); at = at.parent) {
    if (at.type === 'JSXAttribute' || (at.type === 'Property' && ['style', 'mindmap'].includes(nameOf(at.key)))) return false
  }
  return true
}

function structureSign(file, node) {
  if (isMindMapFile(file)) return ''
  if (node.type === 'Property') return node.parent.type === 'ObjectExpression' && !node.computed && isAboutShape(node) ? STRUCTURE[nameOf(node.key)] : ''
  return node.left.type === 'MemberExpression' && nameOf(node.left.object) !== 'style' ? STRUCTURE[nameOf(node.left)] : ''
}

function signOf(file, code, core, node) {
  if (node.type === 'CallExpression') return callSign(file, code, core, node)
  if (node.type === 'BinaryExpression') return !isMindMapFile(file) && comparesParents(code, node) ? 'contents' : ''
  if (node.type === 'Property' || node.type === 'AssignmentExpression') return structureSign(file, node)
  return ''
}

/** A copy shorter than this many words and marks is a small helper, not a rule. */
const COPY_MIN_TOKENS = 40

/** The bodies of a file's top-level functions: [{ name, line, body }]. */
function functionBodies(code) {
  return code.ast.body
    .map((node) => node.declaration || node)
    .filter((node) => node.type === 'FunctionDeclaration')
    .map((node) => ({ name: node.id?.name || 'default', line: node.loc.start.line, tokens: code.getTokens(node.body) }))
    .filter(({ tokens }) => tokens.length >= COPY_MIN_TOKENS)
    .map(({ name, line, tokens }) => ({ name, line, body: tokens.map((t) => t.value).join(' ') }))
}

/** Every rule sign in one file, in order: [{ file, fn, sign, line }]. `coreBodies` is { body: name }. */
export function signsIn(file, source, coreBodies = {}) {
  const code = parse(file, source)
  const core = coreImports(file, code.ast)
  const found = []
  walk(code, code.ast, (node) => {
    const sign = signOf(file, code, core, node)
    if (sign) found.push({ file, fn: functionAround(node), sign, line: node.loc.start.line })
  })
  for (const { name, line, body } of functionBodies(code)) {
    if (Object.hasOwn(coreBodies, body)) found.push({ file, fn: name, sign: `copy ${coreBodies[body]}`, line })
  }
  return found
}

/** The signs in many files, each with its key: `<file>: <function>: <sign>`, and `#2` for a second one in the same function. */
export function measure(files, read) {
  const coreBodies = {}
  for (const file of files.filter((f) => BOARD_CORE.has(f))) {
    for (const { name, body } of functionBodies(parse(file, read(file)))) coreBodies[body] = name
  }
  const seen = {}
  return files.filter(isDoorFile).flatMap((file) => signsIn(file, read(file), coreBodies)).map((found) => {
    const key = `${found.file}: ${found.fn}: ${found.sign}`
    seen[key] = (seen[key] || 0) + 1
    return { ...found, key: seen[key] === 1 ? key : `${key} #${seen[key]}` }
  })
}

// ── Judging a pull request ──────────────────────────────────────────────────

// "Doors: worse" plus a reason of a few words, on its own line.
const DECLARED = /^\s*Doors:\s*worse\s*[—–:-]\s*\S.{8,}$/im

const fileOf = (key) => key.slice(0, key.indexOf(': '))
const restOf = (key) => key.slice(key.indexOf(': '))

/** Baseline keys under the names the files have now: `renames` is { oldPath: newPath }. */
export const carryRenames = (keys = [], renames = {}) => keys.map((key) => (renames[fileOf(key)] || fileOf(key)) + restOf(key))

/** New keys left after taking out functions that only moved: the same function and sign, gone from another file. */
function withoutMoved(added, removed) {
  const gone = removed.map(restOf)
  return added.filter((found) => {
    const at = gone.indexOf(restOf(found.key))
    if (at < 0) return true
    gone.splice(at, 1)
    return false
  })
}

const describe = ({ file, line, fn, sign }) => `${file}:${line} ${fn} — ${MEANS[sign] || MEANS[sign.split(' ')[0]]}${MEANS[sign] ? '' : ` (${sign.split(' ')[1]})`}`

const HOW_TO_FIX = `A board rule lives once, in the board core, so that a change by the person and the same change by Em do the same thing.
Put the rule in a board core file (src/canvas-engine/core/boardRules.js: board in, next board out). Call it from both doors: store.applyBoardRule(label, rule) for the person, which also makes the undo step, and a step in core/boardEngine.js for Em. Then add a test that runs both on the same board.
If a rule for this exists in the board core already, call that one. If this truly has to be here, run npm run check:doors -- --update and add a line to the PR body: "Doors: worse — <why>".`

/**
 * What the check says: { ok, added, removed, how, notice }.
 *
 *   now       the signs in the code (from measure)
 *   allowed   the list on the base commit, renames carried over (keys)
 *   recorded  the list on disk (keys)
 */
export function judge({ now = [], allowed = [], recorded = [], body = '' } = {}) {
  const keys = new Set(now.map((found) => found.key))
  const removed = allowed.filter((key) => !keys.has(key))
  const added = withoutMoved(now.filter((found) => !allowed.includes(found.key)), removed)
  const behind = now.filter((found) => !recorded.includes(found.key)).length + recorded.filter((key) => !keys.has(key)).length
  const notice = behind
    ? `${BASELINE_FILE} is behind the code by ${behind} line${behind === 1 ? '' : 's'} (not a failure by itself). To refresh it: npm run check:doors -- --update, and commit the file.`
    : ''
  const result = (ok, how) => ({ ok, added: added.map((found) => found.key), removed, how, notice })
  const lines = added.map(describe)

  if (added.length && !DECLARED.test(String(body || ''))) {
    return result(false, `${added.length} new place${added.length === 1 ? '' : 's'} outside the board core that look${added.length === 1 ? 's' : ''} like a board rule:\n  ${lines.join('\n  ')}\n${HOW_TO_FIX}`)
  }
  if (added.length) return result(true, `worse, declared in the PR body: ${lines.join('; ')}`)
  if (removed.length) return result(true, `no new rule code outside the board core, ${now.length} on the list, was ${allowed.length}`)
  return result(true, `no new rule code outside the board core, ${now.length} on the list`)
}

// ── Measuring the repo ──────────────────────────────────────────────────────

const parseBaseline = (text) => JSON.parse(text).places || []

function baselineOnDisk() {
  const file = path.join(ROOT, BASELINE_FILE)
  return fs.existsSync(file) ? parseBaseline(fs.readFileSync(file, 'utf8')) : []
}

/** The list as it was on a commit, or null when that commit has none (the PR that adds this check). */
function baselineAt(rev) {
  try {
    return parseBaseline(execFileSync('git', ['show', `${rev}:${BASELINE_FILE}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))
  } catch { return null }
}

/** The list on the commit a PR starts from, under today's file names. */
function allowedFrom(base, head) {
  const parents = git(['rev-list', '--parents', '-n', '1', head]).trim().split(/\s+/).slice(1)
  const left = parents.length >= 2 ? parents[0] : git(['merge-base', base, head]).trim()
  const onBase = baselineAt(left)
  return onBase && carryRenames(onBase, parseRenames(git(['diff', '--name-status', '-M', left, head, '--'])))
}

function writeBaseline(now) {
  const lines = now.map((found) => found.key).sort().map((key) => `    ${JSON.stringify(key)}`)
  fs.writeFileSync(path.join(ROOT, BASELINE_FILE), `{\n  "places": [\n${lines.join(',\n')}\n  ]\n}\n`)
}

function printSummary(now) {
  const counts = {}
  for (const { sign } of now) {
    const kind = MEANS[sign] ? sign : sign.split(' ')[0]
    counts[kind] = (counts[kind] || 0) + 1
  }
  for (const [kind, count] of Object.entries(counts).sort(([, a], [, b]) => b - a)) console.log(`  ${String(count).padStart(4)}  ${kind.padEnd(9)} ${MEANS[kind]}`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const now = measure(productFiles().filter((file) => fs.existsSync(path.join(ROOT, file))), (file) => fs.readFileSync(path.join(ROOT, file), 'utf8'))
  if (process.argv.includes('--update')) {
    writeBaseline(now)
    console.log(`check-board-doors: wrote ${BASELINE_FILE}`)
  }
  const base = readArg('--base')
  const recorded = baselineOnDisk()
  const result = judge({ now, allowed: (base && allowedFrom(base, readArg('--head') || 'HEAD')) || recorded, recorded, body: readBody() })
  console.log(`check-board-doors: ${result.ok ? 'ok' : 'FAIL'} — ${result.how}`)
  if (result.notice && base) {
    console.log(`check-board-doors: note — ${result.notice}`)
    if (process.env.GITHUB_ACTIONS) console.log(`::notice title=check-board-doors::${result.notice}`)
  }
  if (result.ok && !base) printSummary(now)
  process.exit(result.ok ? 0 : 1)
}
