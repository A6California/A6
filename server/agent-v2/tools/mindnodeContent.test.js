import { describe, expect, it } from 'vitest'
import { handler as readShapeContent } from './readShapeContent.js'
import { handler as editShapeContent } from './editShapeContent.js'
import { propsWriteBridge } from '../../../test/support/oneStepBridge.js'

/**
 * Regression: read_shape_content / edit_shape_content rejected mindnodes with
 * a type error, so Em could neither verify a node's label nor fix it
 * ("Pathstone" → "Pathways") — it misreported the gap as a canvas connection
 * issue. Mindnode labels are plain text in props.content.
 */

const mindnodeState = (label = 'Pathstone Demo — 30-min Showcase') => ({
  shapes: {
    'mindnode-1': {
      id: 'mindnode-1',
      type: 'mindnode',
      x: 0,
      y: 0,
      w: 168,
      h: 44,
      props: { content: label },
      meta: { mindmap: { mapId: 'map-1', parentId: null, order: 0 } },
    },
  },
  selectedIds: [],
})

// The edit goes to the board as a one-step list. `wrote` sees each write as (id, { props }).
const ctxFor = (state) => {
  const bridge = propsWriteBridge()
  return { ctx: { getStoreState: () => state, clientBridge: bridge }, wrote: bridge.wrote }
}

describe('read_shape_content on mindnode', () => {
  it('returns the node label', async () => {
    const { ctx } = ctxFor(mindnodeState())
    const result = await readShapeContent({ shapeId: 'mindnode-1' }, ctx)
    expect(result.error).toBeUndefined()
    expect(result.type).toBe('mindnode')
    expect(result.content).toBe('Pathstone Demo — 30-min Showcase')
  })
})

describe('edit_shape_content on mindnode', () => {
  it('applies a search/replace to the label and pushes plain content', async () => {
    const { ctx, wrote } = ctxFor(mindnodeState())
    const result = await editShapeContent(
      { shapeId: 'mindnode-1', edits: [{ search: 'Pathstone', replace: 'Pathways' }] },
      ctx,
    )
    expect(result.error).toBeUndefined()
    expect(result.editsApplied).toBe(1)
    expect(wrote).toHaveBeenCalledWith('mindnode-1', {
      props: { content: 'Pathways Demo — 30-min Showcase' },
    })
  })

  it('strips HTML tags the model introduces — labels stay plain text', async () => {
    const { ctx, wrote } = ctxFor(mindnodeState())
    await editShapeContent(
      { shapeId: 'mindnode-1', edits: [{ search: 'Pathstone', replace: '<strong>Pathways</strong>' }] },
      ctx,
    )
    const [, patch] = wrote.mock.calls[0]
    expect(patch.props.htmlContent).toBeUndefined()
    expect(patch.props.content).toBe('Pathways Demo — 30-min Showcase')
  })
})
