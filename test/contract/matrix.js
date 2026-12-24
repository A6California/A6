/**
 * A6-585 phase 0: the contract matrix. Every shape type x every look word,
 * sent through change_board, the tool Em changes the board with, on a fresh board, and graded by
 * what the board did, not by what the receipt said.
 *
 * See grade() for the four outcomes.
 */

import { useCanvasStore } from '../../src/canvas-engine/core/store.js'

export const MATRIX_WORDS = {
  fill: '#E86B5F',
  color: '#E86B5F',
  background: '#E86B5F',
  textColor: '#2B6CB0',
  stroke: '#2B6CB0',
  opacity: 0.5,
  fontSize: 31,
  fontWeight: 700,
  textAlign: 'center',
  shadow: false,
  dash: 'dashed',
}

/** One of each type in scope, seeded the way A6 itself makes them. */
export function seedMatrixBoard() {
  const store = useCanvasStore.getState()
  store.reset()
  store.addShape({ id: 'page', type: 'frame', x: 0, y: 0, w: 800, h: 600, props: { label: 'Page', background: '#ffffff', layout: { mode: 'stack', direction: 'row', gap: 24, padding: 24 } } })
  store.addShape({ id: 'layout-box', type: 'frame', parentId: 'page', x: 24, y: 24, w: 200, h: 120, props: { label: '', background: 'transparent', layout: { mode: 'stack', gap: 8, padding: 0 }, layoutItem: {} } })
  store.addShape({ id: 'frame', type: 'frame', x: 1000, y: 0, w: 400, h: 300, props: { label: 'Frame', background: '#ffffff' } })
  store.addShape({ id: 'note', type: 'note', x: 0, y: 800, w: 200, h: 200, props: { variant: 'sticky', content: 'Note', color: '#F5CA49' } })
  store.addShape({ id: 'card', type: 'note', x: 250, y: 800, w: 280, h: 160, props: { variant: 'card', content: 'Card', color: '#FFFFFF' } })
  store.addShape({ id: 'text', type: 'text', x: 600, y: 800, w: 200, h: 40, props: { content: 'Text', color: '#1A1917', fontSize: 19 } })
  store.addShape({ id: 'primitive', type: 'primitive', x: 900, y: 800, w: 160, h: 100, props: { geo: 'rectangle', fill: '#eeeeee', stroke: '#333333', label: 'Box' } })
  store.addShape({ id: 'image', type: 'image', x: 1200, y: 800, w: 200, h: 200, props: { src: 'data:image/png;base64,iVBORw0KGgo=' } })
  store.addShape({ id: 'document', type: 'document', x: 0, y: 1100, w: 400, h: 300, props: { title: 'Doc', content: '<p>Body</p>' } })
  store.addShape({ id: 'arrow', type: 'arrow', x: 0, y: 1500, w: 200, h: 0, props: { start: { x: 0, y: 1500 }, end: { x: 200, y: 1500 }, color: '#333333' } })
  store.addShape({ id: 'line', type: 'line', x: 0, y: 1600, w: 200, h: 0, props: { points: [{ x: 0, y: 0 }, { x: 200, y: 0 }], color: '#333333', dash: 'solid' } })
}

export const MATRIX_TARGETS = ['layout-box', 'frame', 'note', 'card', 'text', 'primitive', 'image', 'document', 'arrow', 'line']

/**
 * What each renderer actually draws, read from src/canvas-engine/shapes/*.jsx
 * (7 Nov 2026). word -> the prop that word should land on, or null when the
 * type draws nothing for it. This is the answer key, kept apart on purpose
 * from the engine's own table (canvas-engine/shapes/shapeLook.js): the
 * matrix checks the engine against the renderers, not against itself.
 */
const FRAME = { fill: 'background', color: 'background', background: 'background' }
export const DRAWN = {
  'layout-box': FRAME,
  frame: FRAME,
  note: { fill: 'color', color: 'color', background: 'color', fontSize: 'fontSize', textAlign: 'textAlign', shadow: 'shadow' },
  card: { fill: 'color', color: 'color', background: 'color', fontSize: 'fontSize', textAlign: 'textAlign', shadow: 'shadow' },
  text: { fill: 'color', color: 'color', background: 'color', textColor: 'color', fontSize: 'fontSize', fontWeight: 'fontWeight', textAlign: 'textAlign' },
  primitive: { fill: 'fill', color: 'fill', background: 'fill', stroke: 'stroke', opacity: 'opacity', dash: 'dash', textColor: 'labelColor', fontSize: 'labelFontSize', fontWeight: 'labelFontWeight' },
  image: {},
  document: { fill: 'background', color: 'background', background: 'background', shadow: 'shadow' },
  arrow: { color: 'color', stroke: 'color', dash: 'dash', textColor: 'labelColor', fontSize: 'labelFontSize' },
  line: { color: 'color', stroke: 'color', dash: 'dash' },
}

/**
 * Grade one call by what the board did against the answer key.
 *
 *   applied           said done, and the drawn prop changed
 *   refused           said not done, and the type draws nothing for it (right)
 *   missed            said not done, but the type could draw it (vocabulary gap)
 *   stored_not_drawn  said done, but nothing the person sees changed (a lie)
 */
export function grade(entry, target, word) {
  const r = entry.result || {}
  const said = !r.error && r.confirmed !== false && r.success !== false && r.status !== 'error'
  const drawnProp = DRAWN[target]?.[word] || null
  const changed = entry.diff.changed[target] || []
  if (!said) return drawnProp ? 'missed' : 'refused'
  if (drawnProp && changed.includes(`props.${drawnProp}`)) return 'applied'
  return 'stored_not_drawn'
}

export const LIE_GRADES = new Set(['stored_not_drawn'])

/**
 * Run the whole matrix. Returns { target: { word: grade } }.
 * route "id" names the item with `id`; route "ids" sends the same edit with a
 * one-item `ids` list (A6-585 phase 2: a list grades the same as one item).
 */
export async function runMatrix(harness, { route = 'id' } = {}) {
  const out = {}
  for (const target of MATRIX_TARGETS) {
    out[target] = {}
    for (const [word, value] of Object.entries(MATRIX_WORDS)) {
      seedMatrixBoard()
      const named = route === 'ids' ? { ids: [target] } : { id: target }
      const entry = await harness.call('change_board', { changes: [{ op: 'update', ...named, [word]: value }] })
      out[target][word] = grade(entry, target, word)
    }
  }
  return out
}

export function countGrades(matrix) {
  const counts = { applied: 0, refused: 0, missed: 0, stored_not_drawn: 0 }
  for (const row of Object.values(matrix)) for (const g of Object.values(row)) counts[g] += 1
  return counts
}
