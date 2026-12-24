import { describe, it, expect, beforeEach } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { createMap, createNode, getMapNodes, childrenOf, labelOf } from './graph.js'
import { exportD2, importD2, parseD2, d2KeyTable, exportOutline } from './d2.js'
import { computeLayout } from './layout.js'

const shapes = () => useCanvasStore.getState().shapes

beforeEach(() => {
  useCanvasStore.getState().reset()
})

/** Deterministic PRNG (mulberry32) so the property test is reproducible. */
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Build a random tree of `count` nodes; returns { mapId, rootId }. */
function buildRandomTree(seed, count) {
  const rand = rng(seed)
  const { mapId, rootId } = createMap({ label: `Root ${seed}` })
  const ids = [rootId]
  for (let i = 1; i < count; i++) {
    const parent = ids[Math.floor(rand() * ids.length)]
    const id = createNode({ mapId, parentId: parent, label: `node ${i} (${Math.floor(rand() * 1000)})` })
    ids.push(id)
  }
  return { mapId, rootId }
}

describe('exportD2', () => {
  it('emits nested, indented D2 with stable ordinal keys', () => {
    const { mapId, rootId } = createMap({ label: 'Central' })
    const a = createNode({ mapId, parentId: rootId, label: 'Strategy' })
    createNode({ mapId, parentId: a, label: 'Positioning' })
    createNode({ mapId, parentId: rootId, label: 'Risks' })
    const d2 = exportD2(shapes(), mapId)
    expect(d2).toContain('n0: "Central" {')
    expect(d2).toContain('  n1: "Strategy" {')
    expect(d2).toContain('    n2: "Positioning"')
    expect(d2).toContain('  n3: "Risks"')
  })

  it('escapes quotes and backslashes in labels', () => {
    const { mapId, rootId } = createMap({ label: 'he said "hi"\\done' })
    const d2 = exportD2(shapes(), mapId)
    const parsed = parseD2(d2)
    expect(parsed[0].label).toBe('he said "hi"\\done')
    expect(rootId).toBeTruthy()
  })

  it('can export a subtree via rootId', () => {
    const { mapId, rootId } = createMap({ label: 'Root' })
    const a = createNode({ mapId, parentId: rootId, label: 'A' })
    createNode({ mapId, parentId: a, label: 'A1' })
    createNode({ mapId, parentId: rootId, label: 'B' })
    const d2 = exportD2(shapes(), mapId, { rootId: a })
    expect(d2).toContain('"A" {')
    expect(d2).toContain('"A1"')
    expect(d2).not.toContain('"B"')
  })
})

describe('parseD2 tolerance', () => {
  it('ignores comments, blank lines, and unrecognized lines', () => {
    const text = `# header\n\nn0: "Root" {\n  x -> y\n  n1: "Child"\n}\n`
    const parsed = parseD2(text)
    expect(parsed).toHaveLength(1)
    expect(parsed[0].label).toBe('Root')
    expect(parsed[0].children.map(c => c.label)).toEqual(['Child'])
  })
})

describe('exportOutline', () => {
  it('renders an indented bullet outline of the map', () => {
    const { mapId, rootId } = createMap({ label: 'Central' })
    const a = createNode({ mapId, parentId: rootId, label: 'Strategy' })
    createNode({ mapId, parentId: a, label: 'Positioning' })
    createNode({ mapId, parentId: rootId, label: 'Risks' })
    expect(exportOutline(shapes(), mapId)).toBe(
      ['- Central', '  - Strategy', '    - Positioning', '  - Risks'].join('\n')
    )
  })
})

describe('d2KeyTable', () => {
  it('aligns keys with exportD2 and carries ids + metadata', () => {
    const { mapId, rootId } = createMap({ label: 'Central' })
    const a = createNode({ mapId, parentId: rootId, label: 'Em idea', author: 'muse' })
    const table = d2KeyTable(shapes(), mapId)
    expect(table[0]).toMatchObject({ key: 'n0', id: rootId, label: 'Central', parentKey: null })
    const emRow = table.find(r => r.id === a)
    expect(emRow).toMatchObject({ key: 'n1', author: 'muse', parentKey: 'n0' })
  })
})

describe('round-trip guarantee (property test)', () => {
  it('export → import → export is byte-identical across random trees', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const count = 3 + (seed % 30) // 3..32 nodes
      useCanvasStore.getState().reset()
      const { mapId } = buildRandomTree(seed, count)
      const d2a = exportD2(shapes(), mapId)

      // Re-import into a fresh store and export again.
      useCanvasStore.getState().reset()
      const imported = importD2(d2a)
      expect(imported).not.toBeNull()
      const d2b = exportD2(shapes(), imported.mapId)

      expect(d2b).toBe(d2a)
      // Node count preserved.
      expect(getMapNodes(shapes(), imported.mapId)).toHaveLength(count)
    }
  })

  it('preserves sibling order exactly', () => {
    const { mapId, rootId } = createMap({ label: 'R' })
    const order = ['alpha', 'bravo', 'charlie', 'delta', 'echo']
    order.forEach(l => createNode({ mapId, parentId: rootId, label: l }))
    const d2 = exportD2(shapes(), mapId)

    useCanvasStore.getState().reset()
    const { mapId: newMapId, rootId: newRoot } = importD2(d2)
    const kids = childrenOf(shapes(), newMapId, newRoot).map(labelOf)
    expect(kids).toEqual(order)
  })

  it('runs layout after import so nodes are not left at spawn positions (Bugbot)', () => {
    const d2 = `# A6 mind-map
n0: "Root" {
  n1: "A"
  n2: "B"
}
`
    useCanvasStore.getState().reset()
    const { mapId, rootId } = importD2(d2)
    const pos = Object.fromEntries(computeLayout(shapes(), mapId).map(p => [p.id, p]))
    expect(shapes()[rootId].x).toBe(pos[rootId].x)
    expect(shapes()[rootId].y).toBe(pos[rootId].y)
  })
})
