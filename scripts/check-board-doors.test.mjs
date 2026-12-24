import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { carryRenames, isDoorFile, judge, measure, signsIn } from './check-board-doors.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ENGINE = 'src/canvas-engine/'
const STORE = `${ENGINE}core/store.js`
const MENU = `${ENGINE}rendering/contextMenuActions.js`
const GESTURES = `${ENGINE}tools/useInteraction.js`
const RULES = `${ENGINE}core/boardRules.js`

const signs = (file, source) => signsIn(file, source).map((found) => found.sign)

test('the person\'s door is the window\'s code outside the board core', () => {
  for (const file of [STORE, MENU, GESTURES, `${ENGINE}mindmap/graph.js`, `${ENGINE}utils/pasteShapeCopies.js`, 'src/services/notesPane.js', 'src/utils/x.js']) {
    assert.equal(isDoorFile(file), true, file)
  }
  for (const file of [RULES, `${ENGINE}core/boardEngine.js`, `${ENGINE}core/history.js`, `${ENGINE}bench/seed.js`, `${ENGINE}export/pngExporter.js`, 'server/agent-v2/loop.js', 'src/runtime/http.js']) {
    assert.equal(isDoorFile(file), false, file)
  }
})

// ── Rule code ───────────────────────────────────────────────────────────────

test('a menu action that moves a frame\'s contents by hand is seen, however it finds them', () => {
  const byHelper = `
    import { getContainerDescendants } from '../core/groups.js'
    export function nudgeFrame(store, id) {
      for (const child of getContainerDescendants(store.shapes, id)) store.updateShape(child.id, { x: child.x + 10 })
    }`
  const byParent = `
    export function nudgeFrame(store, id) {
      const inside = Object.values(store.shapes).filter((s) => s.parentId === id)
      store.updateShapes(inside.map((s) => ({ id: s.id, x: s.x + 10 })))
    }`
  assert.deepEqual(signs(MENU, byHelper), ['contents', 'write updateShape'])
  assert.deepEqual(signs(MENU, byParent), ['contents', 'write updateShapes'])
  // In a gesture file the writes are normal, but working out who is inside is still a rule.
  assert.deepEqual(signs(GESTURES, byHelper), ['contents'])
  assert.deepEqual(signs(GESTURES, byParent), ['contents'])
})

test('a store action that works out new shapes itself is seen', () => {
  assert.deepEqual(signs(STORE, `
    const make = (set) => ({
      tidyRow(ids) {
        set((state) => {
          const next = { ...state.shapes }
          ids.forEach((id, i) => { next[id] = { ...next[id], x: i * 200 } })
          return { shapes: next }
        })
      },
    })`), ['by hand'])
  assert.deepEqual(signs(STORE, 'const make = (set, get) => ({ clear() { const next = { shapes: {} }; set(next) } })'), ['by hand'])
})

test('a rule written inside applyBoardRule instead of the board core is seen', () => {
  assert.deepEqual(signs(MENU, `
    export function stack(store, ids) {
      store.applyBoardRule('Stack', (board) => ({ shapes: Object.fromEntries(ids.map((id, i) => [id, { ...board.shapes[id], y: i * 90 }])) }))
    }`), ['by hand'])
})

test('setting a parent, a place in the stack or a lock is seen', () => {
  assert.deepEqual(signs(GESTURES, 'function drop(store, id, frameId) { store.updateShape(id, { parentId: frameId }) }'), ['parent'])
  assert.deepEqual(signs(GESTURES, 'function lift(shape, top) { shape.zIndex = top + 1 }'), ['stacking'])
  assert.deepEqual(signs(GESTURES, 'function pin(store, id) { store.updateShape(id, { locked: true }) }'), ['lock'])
})

/** A core rule long enough to count, as a source text. */
const ruleText = (name) => `
  export function ${name}(state, ids) {
    const next = { ...state.shapes }
    for (const id of ids) {
      const shape = next[id]
      if (!shape || shape.type === 'group') continue
      next[id] = { ...shape, x: Math.round(shape.x / 10) * 10, y: Math.round(shape.y / 10) * 10 }
    }
    return next
  }`

test('a board core function copied under another name, with other spacing, is seen', () => {
  const files = { [RULES]: ruleText('snapped'), [GESTURES]: ruleText('toGrid').replaceAll('  ', ' ') }
  assert.deepEqual(measure(Object.keys(files), (file) => files[file]).map((found) => found.key), [`${GESTURES}: toGrid: copy snapped`])
})

// ── Honest code ─────────────────────────────────────────────────────────────

test('calling a board core rule is not a sign', () => {
  assert.deepEqual(signs(STORE, `
    import { shapesBroughtToFront, applyPageDelete } from './boardRules.js'
    const make = (set, get) => ({
      bringToFront(ids) { set((state) => ({ shapes: shapesBroughtToFront(state, ids) })) },
      deletePage(id) { const out = applyPageDelete(get(), id); set({ pages: out.pages, shapes: out.shapes }) },
      maybe(ids, on) { set((state) => { if (!on) return state; return { shapes: shapesBroughtToFront(state, ids) } }) },
    })`), [])
  assert.deepEqual(signs(MENU, `
    import { alignedBoard } from '../core/boardEngine.js'
    export const align = (store, ids, side) => store.applyBoardRule('Align', (board) => alignedBoard(board, ids, side))`), [])
})

test('a gesture on the item in hand is not a sign', () => {
  assert.deepEqual(signs(GESTURES, `
    function onMove(store, d, e) {
      const shape = store.shapes[d.id]
      if (!shape || shape.locked) return
      const step = e.shiftKey ? 15 : 1
      store.updateShape(d.id, { rotation: Math.round(d.angle / step) * step })
      store.updateShapes([{ id: d.id, x: d.x + e.movementX, y: d.y + e.movementY, props: { ...shape.props, bend: 0 } }])
    }`), [])
})

test('look-alikes are not signs', () => {
  assert.deepEqual(signs(GESTURES, 'const top = (shape) => shape.parentId === null || shape.parentId == undefined'), [])
  assert.deepEqual(signs(`${ENGINE}rendering/Bar.jsx`, 'const Bar = () => <div style={{ zIndex: 5 }} />'), [])
  assert.deepEqual(signs(GESTURES, 'function lift(el) { el.style.zIndex = 5 }'), [])
  assert.deepEqual(signs('src/services/panel.js', 'usePanelStore.setState({ open: true }); usePanelStore.setState(saved)'), [])
  assert.deepEqual(signs(STORE, 'const make = (set) => ({ setTool(tool) { set({ tool }) } })'), [])
  // A mind-map node's parentId is its parent idea, not a frame.
  assert.deepEqual(signs(`${ENGINE}mindmap/layout.js`, 'const kids = (nodes, id) => nodes.filter((n) => n.parentId === id)'), [])
})

// ── The list ────────────────────────────────────────────────────────────────

const place = (key, line = 1) => {
  const [file, fn, sign] = key.split(': ')
  return { file, fn, sign, line, key }
}
const OLD = `${MENU}: deleteSelectedShapes: write deleteShapes`
const NEW = `${MENU}: tidy: write updateShape`

test('a second sign of the same kind in one function has its own line', () => {
  const source = 'export function rotate(store, a, b) { store.updateShape(a, {}); store.updateShape(b, {}) }'
  assert.deepEqual(measure([MENU], () => source).map((found) => found.key), [`${MENU}: rotate: write updateShape`, `${MENU}: rotate: write updateShape #2`])
})

test('a new place fails, also when the same PR removes another', () => {
  const result = judge({ now: [place(NEW, 12)], allowed: [OLD] })
  assert.equal(result.ok, false)
  assert.deepEqual(result.added, [NEW])
  assert.deepEqual(result.removed, [OLD])
  assert.match(result.how, /contextMenuActions\.js:12 tidy — writes shapes one by one in an action \(updateShape\)/)
  assert.match(result.how, /boardRules\.js/)
  assert.match(result.how, /both doors/)
  assert.match(result.how, /Doors: worse — <why>/)
})

test('the same places pass, and fewer pass', () => {
  assert.equal(judge({ now: [place(OLD)], allowed: [OLD], recorded: [OLD] }).ok, true)
  const fewer = judge({ now: [], allowed: [OLD], recorded: [OLD] })
  assert.equal(fewer.ok, true)
  assert.match(fewer.notice, /behind the code by 1 line /)
})

test('a line in the PR body lets one through, if it gives a reason', () => {
  const now = [place(NEW)]
  assert.equal(judge({ now, body: 'Doors: worse — the import path has no rule yet' }).ok, true)
  assert.equal(judge({ now, body: 'Doors: worse' }).ok, false)
  assert.equal(judge({ now, body: 'Doors: worse — <why>' }).ok, false)
})

test('a function moved to another file and a renamed file keep their lines; a copy does not', () => {
  const moved = OLD.replace(MENU, `${ENGINE}rendering/menuDelete.js`)
  assert.equal(judge({ now: [place(moved)], allowed: [OLD] }).ok, true)
  assert.equal(judge({ now: [place(OLD), place(moved)], allowed: [OLD] }).ok, false)
  assert.deepEqual(carryRenames([OLD], { [MENU]: `${ENGINE}rendering/menuDelete.js` }), [moved])
})

// ── Today's code ────────────────────────────────────────────────────────────

test('today\'s core rules, copied into the gestures, would be seen', () => {
  const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8')
  const rules = read(RULES)
  const gestures = read(GESTURES)
  const start = rules.indexOf('export function parentsAfterDrop')
  assert.ok(start >= 0, 'parentsAfterDrop is in boardRules.js; if it moved, point this test at another rule')
  const body = rules.slice(start, rules.indexOf('\n}\n', start) + 3).replace('export function parentsAfterDrop', 'function whereItLands')
  const keys = (source) => measure([RULES, GESTURES], (file) => (file === RULES ? rules : source)).map((found) => found.key)
  const before = keys(gestures)
  const added = keys(`${gestures}\n${body}`).filter((key) => !before.includes(key))
  assert.ok(added.includes(`${GESTURES}: whereItLands: copy parentsAfterDrop`), added.join('\n'))
})
