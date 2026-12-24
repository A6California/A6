import { describe, it, expect } from 'vitest'
import { buildSpatialSemantics } from './spatialSemantics.js'

/** Minimal scene shape. */
function note(id, x, y, color = null, w = 100, h = 100) {
  return { id, type: 'note', x, y, w, h, props: color ? { color } : {} }
}

const memberSet = cluster => new Set(cluster.memberIds)

/** Two tight groups far apart. */
function twoClusterFixture(scale = 1, offset = 0) {
  const s = (x, y, color) => note(`${x}_${y}`, x * scale + offset, y * scale + offset, color, 100 * scale, 100 * scale)
  return [
    s(0, 0), s(120, 0), s(0, 120),         // cluster A
    s(1000, 0), s(1120, 0),                // cluster B
  ]
}

describe('buildSpatialSemantics — clusters', () => {
  it('groups by proximity into the right clusters', () => {
    const out = buildSpatialSemantics(twoClusterFixture())
    expect(out.clusters).toHaveLength(2)
    const sets = out.clusters.map(memberSet)
    expect(sets[0]).toEqual(new Set(['0_0', '120_0', '0_120']))
    expect(sets[1]).toEqual(new Set(['1000_0', '1120_0']))
  })

  it('is scale-invariant: scaling + translating the layout yields the same partition', () => {
    const base = buildSpatialSemantics(twoClusterFixture(1, 0))
    const scaled = buildSpatialSemantics(twoClusterFixture(2, 500))
    // member ids differ (positions baked into ids), so compare partition shape
    expect(scaled.clusters).toHaveLength(base.clusters.length)
    expect(scaled.clusters.map(c => c.memberCount).sort()).toEqual(
      base.clusters.map(c => c.memberCount).sort()
    )
  })

  it('drops singletons (a lone faraway shape is not a cluster)', () => {
    const shapes = [...twoClusterFixture(), note('lonely', 5000, 5000)]
    const out = buildSpatialSemantics(shapes)
    expect(out.clusters).toHaveLength(2)
    const allMembers = out.clusters.flatMap(c => c.memberIds)
    expect(allMembers).not.toContain('lonely')
  })

  it('returns undefined when there is nothing to read', () => {
    expect(buildSpatialSemantics([])).toBeUndefined()
    expect(buildSpatialSemantics([note('only', 0, 0)])).toBeUndefined()
  })
})

describe('buildSpatialSemantics — alignments', () => {
  it('detects an ordered column of left-aligned shapes', () => {
    const shapes = [
      note('c1', 0, 0), note('c2', 0, 200), note('c3', 0, 400), note('c4', 0, 600),
    ]
    const out = buildSpatialSemantics(shapes)
    const column = out.alignments.find(a => a.axis === 'column')
    expect(column).toBeTruthy()
    expect(column.memberIds).toEqual(['c1', 'c2', 'c3', 'c4'])
    expect(column.regularity).toBe(1) // evenly spaced
  })
})

describe('buildSpatialSemantics — color (cross-cutting, position wins)', () => {
  // Cluster A: all yellow. Cluster B: two blue + one yellow.
  const shapes = [
    note('Y1', 0, 0, 'yellow'), note('Y2', 120, 0, 'yellow'), note('Y3', 0, 120, 'yellow'),
    note('Bl1', 1000, 0, 'blue'), note('Bl2', 1120, 0, 'blue'), note('Y4', 1000, 120, 'yellow'),
  ]

  it('reports color groups that can span clusters', () => {
    const out = buildSpatialSemantics(shapes)
    const yellow = out.colorGroups.find(g => g.color === 'yellow')
    const blue = out.colorGroups.find(g => g.color === 'blue')
    expect(yellow.memberCount).toBe(4)
    expect(yellow.spansClusters).toBe(true)
    expect(blue.memberCount).toBe(2)
    expect(blue.spansClusters).toBe(false)
  })

  it('keeps the off-color shape in its POSITIONAL cluster (position defines the group)', () => {
    const out = buildSpatialSemantics(shapes)
    const clusterWithY4 = out.clusters.find(c => c.memberIds.includes('Y4'))
    // Y4 is yellow but sits in the blue cluster — it must stay there.
    expect(clusterWithY4.memberIds).toEqual(expect.arrayContaining(['Bl1', 'Bl2', 'Y4']))
    expect(clusterWithY4.dominantColor).toBe('blue')
  })

  it('ignores neutral/default colors as relationship signals', () => {
    const neutral = [
      note('n1', 0, 0, 'black'), note('n2', 120, 0, 'black'), note('n3', 0, 120, 'grey'),
    ]
    const out = buildSpatialSemantics(neutral)
    expect(out.colorGroups).toBeUndefined()
  })
})
