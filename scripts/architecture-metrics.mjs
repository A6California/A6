/**
 * Architecture numbers for the health report (informational, nothing here gates CI).
 *
 * Code health counts tangled functions. These numbers describe the shape of the
 * whole product instead: do imports follow the layers, is there one way to do
 * each core job, and how much old vocabulary is left. Only the first one is
 * enforced, by scripts/check-layers.mjs. The others are here to be watched and
 * questioned: a number going down is not always better code, so read what is
 * behind it before acting on it.
 *
 * Every function takes plain data ({ file: source text } and the import graph),
 * so the same numbers can be measured on any commit and tested with no disk.
 */
import { LEGACY_ASSISTANT_NAME } from '../shared/assistantName.js'
import { BOARD_CORE, countByPair, wrongWayImports } from './check-layers.mjs'

/** Em's old name, still in identifiers, file names and routes (test/legacy-name-guard.test.js holds the line on new uses). */
const OLD_ASSISTANT_NAME = LEGACY_ASSISTANT_NAME.toLowerCase()

/** Where the browser bundle and the Node processes start. */
export const BROWSER_ENTRIES = Object.freeze(['src/main.jsx'])
export const NODE_ENTRIES = Object.freeze(['bin/a6.js', 'desktop/main.js', 'desktop/preload.cjs'])

/** Every file reachable from `roots` by following imports. */
export function reachable(graph = {}, roots = []) {
  const seen = new Set()
  const queue = roots.filter((file) => file in graph)
  while (queue.length) {
    const file = queue.pop()
    if (seen.has(file)) continue
    seen.add(file)
    for (const next of graph[file] || []) if (!seen.has(next)) queue.push(next)
  }
  return seen
}

/** Groups of files that import each other in a loop (Tarjan), largest first. */
export function importLoops(graph = {}) {
  const index = new Map()
  const low = new Map()
  const onStack = new Set()
  const stack = []
  const loops = []
  let counter = 0

  const visit = (start) => {
    const work = [[start, 0]]
    index.set(start, counter); low.set(start, counter); counter++
    stack.push(start); onStack.add(start)
    while (work.length) {
      const frame = work[work.length - 1]
      const [node, at] = frame
      const targets = graph[node] || []
      if (at < targets.length) {
        frame[1]++
        const next = targets[at]
        if (!(next in graph)) continue
        if (!index.has(next)) {
          index.set(next, counter); low.set(next, counter); counter++
          stack.push(next); onStack.add(next)
          work.push([next, 0])
        } else if (onStack.has(next)) {
          low.set(node, Math.min(low.get(node), index.get(next)))
        }
        continue
      }
      work.pop()
      if (work.length) {
        const parent = work[work.length - 1][0]
        low.set(parent, Math.min(low.get(parent), low.get(node)))
      }
      if (low.get(node) === index.get(node)) popLoop(node)
    }
  }

  const popLoop = (root) => {
    const group = []
    let file
    do {
      file = stack.pop()
      onStack.delete(file)
      group.push(file)
    } while (file !== root)
    if (group.length > 1) loops.push(group.sort())
  }

  for (const file of Object.keys(graph)) if (!index.has(file)) visit(file)
  return loops.sort((a, b) => b.length - a.length)
}

const countMatches = (text, pattern) => (text.match(pattern) || []).length

function tally(sources, pattern) {
  let uses = 0
  let files = 0
  for (const text of Object.values(sources)) {
    const n = countMatches(text, pattern)
    uses += n
    if (n) files++
  }
  return { uses, files }
}

/**
 * How Em's side commits a change to the board. One call, `applyCanvasBatch`,
 * carries a whole list of steps as one undo; the other bridge calls each commit
 * on their own. `direct` is how many of those side doors are left.
 */
const BATCH_CALL = /\.applyCanvasBatch\(/g
const DIRECT_CALL = /\bclientBridge\??\.(createShape|updateShape|deleteShapes|arrangeShapes|mindmapAction)\(/g

/** A file that names a model endpoint itself, where a shared gateway would do it. */
const MODEL_ENDPOINT = /chat\/completions|\/v1\/responses|openrouter\.ai\/api/

/** A branch on which kind of shape this is. Many are right where they are; the count shows the spread. */
const SHAPE_TYPE_CHECK = /\btype\s*[!=]==\s*'(frame|arrow|primitive|note|image|mindnode|document|text-document|line|draw|text|computed|group|portal)'/g

/** All the numbers: `sources` is { file: text } for the product code, `graph` its import graph. */
export function measureArchitecture({ sources = {}, graph = {} } = {}) {
  const wrongWay = wrongWayImports(graph)
  const loops = importLoops(graph)
  const browser = reachable(graph, BROWSER_ENTRIES)
  const node = reachable(graph, NODE_ENTRIES)
  const bothSides = [...browser].filter((file) => node.has(file))
  const files = Object.keys(graph)
  const unreached = files.filter((file) => !browser.has(file) && !node.has(file))
  const fileNames = (word) => files.filter((file) => file.toLowerCase().includes(word)).length
  return {
    files: files.length,
    wrong_way_imports: wrongWay.length,
    wrong_way_by_pair: countByPair(wrongWay),
    board_core: { files: BOARD_CORE.size, reached_past: wrongWay.filter((i) => i.toLayer === 'board' && (i.fromLayer === 'em' || i.fromLayer === 'runtime' || i.fromLayer === 'places')).length },
    import_loops: loops.length,
    files_in_import_loops: loops.reduce((sum, group) => sum + group.length, 0),
    both_sides: bothSides.length,
    both_sides_outside_shared: bothSides.filter((file) => !file.startsWith('shared/')).length,
    board_batch_callers: tally(sources, BATCH_CALL).files,
    board_direct_commits: tally(sources, DIRECT_CALL).uses,
    model_endpoint_files: Object.values(sources).filter((text) => MODEL_ENDPOINT.test(text)).length,
    shape_type_checks: tally(sources, SHAPE_TYPE_CHECK),
    old_names: {
      assistant: { ...tally(sources, new RegExp(OLD_ASSISTANT_NAME, 'gi')), file_names: fileNames(OLD_ASSISTANT_NAME) },
      tldraw: { ...tally(sources, /tldraw/gi), file_names: fileNames('tldraw') },
    },
    unreached_files: unreached.length,
  }
}

/** The report's rows: [measure, now, what it means]. */
export function architectureRows(a) {
  const pairs = Object.entries(a.wrong_way_by_pair).sort(([, x], [, y]) => y - x).slice(0, 3).map(([pair, n]) => `${pair} ${n}`).join(', ')
  return [
    ['Wrong-way imports between layers', `${a.wrong_way_imports}${pairs ? ` (${pairs})` : ''}`, 'Checked on every PR: `npm run check:layers` fails one that adds another'],
    ['Board core', `${a.board_core.files} files; ${a.board_core.reached_past} imports from Em and the runtime reach past it`, 'Watch: the board rules Em may use, kept free of the window'],
    ['Import loops between files', `${a.import_loops} (${a.files_in_import_loops} files)`, 'Watch'],
    ['Files that run in both the window and the runtime', `${a.both_sides}, ${a.both_sides_outside_shared} outside \`shared/\``, 'Watch: shared code with no shared home'],
    ['Board commits outside the batch', `${a.board_direct_commits} direct calls; ${a.board_batch_callers} files commit through \`applyCanvasBatch\``, 'Watch: one way to commit a change'],
    ['Files that name a model endpoint', String(a.model_endpoint_files), 'Watch: one gateway for model calls'],
    ['Shape type checks', `${a.shape_type_checks.uses} in ${a.shape_type_checks.files} files`, 'Track only: the goal is one owner per rule, not a low count'],
    ['Old names in product code', `Em's old name ${a.old_names.assistant.uses} uses, ${a.old_names.assistant.file_names} file names; tldraw ${a.old_names.tldraw.uses} uses`, 'Migration debt'],
    ['Product files the app never loads', String(a.unreached_files), 'Look before removing: some are test support or run by scripts'],
  ]
}
