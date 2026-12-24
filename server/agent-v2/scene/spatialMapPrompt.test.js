import { describe, expect, it } from 'vitest'
import { buildSpatialSemantics } from './spatialSemantics.js'
import { buildSpatialMapLines, appendSpatialMap } from './spatialMapPrompt.js'

/**
 * Proof-of-value (deterministic): for a board the user laid out as two spatial
 * groups, Em's Tier-0 prompt must (a) be GIVEN the groups as scaffolding and
 * (b) be NUDGED to read them spatially and make its read visible via
 * highlight_group — never told to ask the user to draw arrows. This is the
 * "right tools + nudges" the feature relies on, verified end-to-end from raw
 * shapes → spatialGraph → prompt lines.
 */

// Two clearly separated proximity groups (left cluster of 3, right cluster of 2).
const TWO_GROUP_BOARD = [
  { id: 'l1', type: 'note', x: 200, y: 200, w: 160, h: 120, props: { color: 'yellow' } },
  { id: 'l2', type: 'note', x: 380, y: 220, w: 160, h: 120, props: { color: 'yellow' } },
  { id: 'l3', type: 'note', x: 290, y: 360, w: 160, h: 120, props: { color: 'yellow' } },
  { id: 'r1', type: 'note', x: 1000, y: 240, w: 160, h: 120, props: { color: 'blue' } },
  { id: 'r2', type: 'note', x: 1180, y: 260, w: 160, h: 120, props: { color: 'blue' } },
]

describe('spatial map prompt (proof of value)', () => {
  it('surfaces the user-made groups and nudges a visible, spatial read', () => {
    const spatial = buildSpatialSemantics(TWO_GROUP_BOARD)
    expect(spatial.clusters.length).toBeGreaterThanOrEqual(2)

    const text = buildSpatialMapLines(spatial).join('\n')

    // (a) The groups are given to the model as scaffolding, with member ids.
    expect(text).toMatch(/Clusters \(proximity groups\)/)
    expect(text).toMatch(/members: .*l1/)

    // (b) The nudge tells Em to make its read VISIBLE via highlight_group —
    // i.e. interpret the layout, don't ask the user to draw connections.
    expect(text).toContain('highlight_group')
    expect(text).toMatch(/interpret, don't assert/)

    // It must NOT instruct Em to ask the user to add arrows/connectors to
    // express relationships — the whole point is reading arrangement directly.
    expect(text.toLowerCase()).not.toMatch(/draw (an )?arrow/)
    expect(text.toLowerCase()).not.toMatch(/add (an )?arrow/)
  })

  it('emits nothing when there is no spatial graph (no canvas / single item)', () => {
    expect(buildSpatialMapLines(null)).toEqual([])
    const parts = ['existing']
    appendSpatialMap(parts, null)
    expect(parts).toEqual(['existing'])
  })

  it('appendSpatialMap pushes the same lines onto an existing parts array', () => {
    const spatial = buildSpatialSemantics(TWO_GROUP_BOARD)
    const parts = ['SYSTEM PROMPT HEADER']
    appendSpatialMap(parts, spatial)
    expect(parts[0]).toBe('SYSTEM PROMPT HEADER')
    expect(parts.join('\n')).toContain('### Spatial map')
  })
})
