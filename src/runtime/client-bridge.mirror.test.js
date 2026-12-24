import { afterEach, describe, expect, it } from 'vitest'
import { createClientBridge } from './client-bridge.js'
import { __resetActionRegistryForTests, resolvePendingAction } from './action-registry.js'
import { handler as changeBoard } from '../../server/agent-v2/tools/changeBoard.js'
import { createCanvasAdapter } from '../canvas-engine/adapters/canvasActionsAdapter.js'
import { useCanvasStore } from '../canvas-engine/core/store.js'
import { history } from '../canvas-engine/core/history.js'
import { executeEmCanvasAction } from '../services/museCanvasActionExecutor.js'
import { bridgeOnBoard, seedBoard } from '../../test/support/bridgeOnBoard.js'

afterEach(() => __resetActionRegistryForTests())

// A6-585: Em's copy of the board follows what the board took, never the
// request, so a later observe_canvas cannot "see" a dropped change.

/** The bridge on a real board that holds these items, and Em's copy of them. */
function onBoard(shapes) {
  seedBoard(Object.values(shapes))
  const { bridge, copy } = bridgeOnBoard()
  return { b: bridge, copy }
}

function frame() {
  return { box: { id: 'box', type: 'frame', x: 0, y: 0, w: 200, h: 100, props: { background: 'transparent' } } }
}

/** One look change on the box, sent as every tool sends it: a list with one style step. */
const styleBox = (b, params) => b.applyCanvasBatch({
  goal: 'Em style shapes',
  operations: [{ id: 'item-props', actionType: 'manipulate', params: { operation: 'style', targets: ['box'], params } }],
})

describe('Em board copy after one look change', () => {
  it('keeps the board value when the board ignored the change', async () => {
    const { b, copy } = onBoard(frame())
    const result = await styleBox(b, { fontSize: 24 })
    expect(result.confirmed).toBe(false)
    expect(result.operationResults[0].ignored).toHaveLength(1)
    expect(copy.shapes.box.props.background).toBe('transparent')
    expect(copy.shapes.box.props.fontSize).toBeUndefined()
  })

  it('takes the drawn value from the board when the change landed', async () => {
    const { b, copy } = onBoard(frame())
    const result = await styleBox(b, { fill: '#E86B5F' })
    expect(result.confirmed).toBe(true)
    expect(copy.shapes.box.props.background).toBe('#E86B5F')
    // The request's word is not left behind in a prop nothing draws.
    expect(copy.shapes.box.props.fill).toBeUndefined()
  })

  it('leaves the copy alone when the board never answered', async () => {
    const shapes = frame()
    const sse = { write() {} }
    const b = createClientBridge(sse, () => ({ shapes }), { actionTimeoutMs: 20, batchTimeoutMs: 20 })
    const result = await styleBox(b, { background: '#E86B5F' })
    expect(result.confirmed).toBe(false)
    expect(shapes.box.props.background).toBe('transparent')
  })
})

describe('Em board copy after a batch', () => {
  it('takes styled shapes from the board instead of keeping the request', async () => {
    const { b, copy } = onBoard(frame())
    const style = (params) => ({ actionType: 'manipulate', params: { operation: 'style', targets: ['box'], params } })
    // A frame draws its fill as its background, and draws no font size.
    await b.applyCanvasBatch({ operations: [style({ fill: '#E86B5F' }), style({ fontSize: 24 })] })
    expect(copy.shapes.box.props).toEqual({ background: '#E86B5F' })
  })
})

describe('Em board copy after a change_board arrow restyle', () => {
  it('keeps the routing, ends, label and dash the batch set', async () => {
    const { b, copy } = onBoard({ arr: { id: 'arr', type: 'arrow', x: 0, y: 0, w: 1, h: 1, props: { routing: 'curved', label: '' } } })
    await b.applyCanvasBatch({ id: 'tx', operations: [{ id: 'op1', actionType: 'update', params: { id: 'arr', config: { routing: 'elbow', bend: 0, arrowheadStart: 'dot', label: 'yes', dash: 'dashed' } } }] })
    expect(copy.shapes.arr.props).toMatchObject({ routing: 'elbow', bend: 0, arrowheadStart: 'dot', label: 'yes', dash: 'dashed' })
  })

  it('holds startBinding and endBinding across batch arrow create and anchor update', async () => {
    const { b, copy } = onBoard({
      n1: { id: 'n1', type: 'note', x: 0, y: 0, w: 200, h: 200, props: { content: 'From' } },
      t1: { id: 't1', type: 'text', x: 400, y: 0, w: 200, h: 200, props: { content: 'To' } },
    })
    await b.applyCanvasBatch({
      id: 'tx-create',
      operations: [{
        id: 'op1',
        actionType: 'create',
        params: {
          type: 'arrow',
          config: {
            id: 'arr-new',
            startBinding: { shapeId: 'n1', anchor: { side: 'w', t: 0.5, gap: 14 } },
            endBinding: { shapeId: 't1', anchor: { rx: 0.6, ry: 0.4 } },
          },
        },
      }],
    })
    expect(copy.shapes['arr-new'].props.startBinding).toEqual({ shapeId: 'n1', anchor: { side: 'w', t: 0.5, gap: 14 } })
    expect(copy.shapes['arr-new'].props.endBinding).toEqual({ shapeId: 't1', anchor: { rx: 0.6, ry: 0.4 } })

    await b.applyCanvasBatch({
      id: 'tx-update',
      operations: [{
        id: 'op2',
        actionType: 'update',
        params: {
          id: 'arr-new',
          config: {
            endBinding: { shapeId: 't1', anchor: { side: 'e', t: 0.55, level: true, gap: 10 } },
          },
        },
      }],
    })
    expect(copy.shapes['arr-new'].props.endBinding).toEqual({ shapeId: 't1', anchor: { side: 'e', t: 0.55, level: true, gap: 10 } })
  })
})

describe('Em board copy preserves rich card HTML on update and clears stale sticky HTML', () => {
  it('keeps <h3> and <table> in the copy when a card receives plain-text updates, and clears sticky HTML on rewrite', async () => {
    const shapes = {
      card: {
        id: 'card',
        type: 'note',
        x: 0,
        y: 0,
        w: 280,
        h: 180,
        props: { variant: 'card', content: 'Wrap', htmlContent: '<h3>Cart Wrap</h3><p>Vinyl wrap.</p>' },
      },
      tbl: {
        id: 'tbl',
        type: 'note',
        x: 320,
        y: 0,
        w: 440,
        h: 220,
        props: {
          variant: 'card',
          content: 'Expenses',
          htmlContent: '<h3>Expenses</h3><table><thead><tr><th>Category</th><th>Subtotal</th></tr></thead><tbody><tr><td>Travel</td><td>$793.00</td></tr></tbody></table>',
        },
      },
      sticky: {
        id: 'sticky',
        type: 'note',
        x: 800,
        y: 0,
        w: 240,
        h: 240,
        props: { variant: 'sticky', content: 'Old', htmlContent: '<p>Old rich sticky</p>' },
      },
    }
    const { b, copy } = onBoard(shapes)
    await b.applyCanvasBatch({
      id: 'tx-card',
      operations: [{ id: 'op0', actionType: 'update', params: { id: 'card', config: { content: 'Cart Wrap\nVinyl wrap.\n\nOwner: Luca' } } }],
    })
    await b.applyCanvasBatch({
      id: 'tx-rich',
      operations: [
        { id: 'op1', actionType: 'update', params: { id: 'tbl', config: { content: 'Expenses\nCategory Subtotal\nTravel $843.00' } } },
        { id: 'op2', actionType: 'update', params: { id: 'sticky', config: { content: 'Fresh plain sticky' } } },
      ],
    })
    expect(copy.shapes.card.props.htmlContent).toBe('<h3>Cart Wrap</h3><p>Vinyl wrap.</p><p>Owner: Luca</p>')
    expect(copy.shapes.tbl.props.htmlContent).toContain('<h3>Expenses</h3><table><thead><tr><th>Category</th><th>Subtotal</th></tr></thead><tbody><tr><td>Travel</td><td>$843.00</td></tr></tbody></table>')
    expect(copy.shapes.sticky.props).toMatchObject({ content: 'Fresh plain sticky', htmlContent: '' })
  })
})

describe('Em board copy of a computed SVG made or changed in a batch', () => {
  const ICON = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/></svg>'
  const NEXT = '<svg viewBox="0 0 24 24"><rect width="24" height="24"/></svg>'

  it('carries the renderer, source and revision the moment change_board creates it', async () => {
    const { b, copy } = onBoard({})
    await b.applyCanvasBatch({
      id: 'tx-svg',
      operations: [
        { id: 'op1', actionType: 'create', params: { type: 'computed', config: { id: 'svg-1', x: 10, y: 20, w: 80, h: 80, renderer: 'svg', rendererVersion: '1', source: ICON } } },
        { id: 'op2', actionType: 'manipulate', params: { operation: 'render', targets: ['svg-1'] } },
      ],
    })
    // Drawn in the same list, so the box is the drawing's own size (its viewBox) and the revision is rendered.
    expect(copy.shapes['svg-1']).toMatchObject({ type: 'computed', w: 24, h: 24 })
    expect(copy.shapes['svg-1'].props).toMatchObject({
      renderer: 'svg', rendererVersion: '1', source: ICON, sourceRevision: 1, renderedRevision: 1, contractVersion: 1,
    })
  })

  it('keeps a Mermaid create a Mermaid diagram with its own source', async () => {
    const { b, copy } = onBoard({})
    await b.applyCanvasBatch({ operations: [{ actionType: 'create', params: { type: 'computed', config: { id: 'mmd-1', renderer: 'mermaid', source: 'flowchart LR\n  A --> B' } } }] })
    expect(copy.shapes['mmd-1'].props).toMatchObject({ renderer: 'mermaid', rendererVersion: '11.6.0', source: 'flowchart LR\n  A --> B', sourceRevision: 1 })
  })

  it('moves source and sourceRevision on a same-turn source update, and leaves them on a repeat', async () => {
    const { b, copy } = onBoard({
      'svg-1': { id: 'svg-1', type: 'computed', x: 0, y: 0, w: 240, h: 240, props: { renderer: 'svg', rendererVersion: '1', source: ICON, sourceRevision: 1, renderedRevision: 1, lastGoodOutput: ICON } },
    })
    await b.applyCanvasBatch({ id: 'tx-up', operations: [{ id: 'op1', actionType: 'update', params: { id: 'svg-1', config: { source: NEXT } } }] })
    expect(copy.shapes['svg-1'].props).toMatchObject({ renderer: 'svg', source: NEXT, sourceRevision: 2, renderedRevision: 1, lastGoodOutput: ICON })
    expect(copy.shapes['svg-1']).toMatchObject({ w: 240, h: 240 })
    await b.applyCanvasBatch({ id: 'tx-up2', operations: [{ id: 'op1', actionType: 'update', params: { id: 'svg-1', config: { source: NEXT } } }] })
    expect(copy.shapes['svg-1'].props.sourceRevision).toBe(2)
  })

  it('leaves a non-computed item with a source word alone', async () => {
    const { b, copy } = onBoard({ n: { id: 'n', type: 'note', x: 0, y: 0, w: 100, h: 100, props: { content: 'hi' } } })
    await b.applyCanvasBatch({ operations: [{ actionType: 'update', params: { id: 'n', config: { source: 'x' } } }] })
    expect(copy.shapes.n.props.sourceRevision).toBeUndefined()
    expect(copy.shapes.n.props.source).toBeUndefined()
  })
})

describe('Em board copy holds search/replace style edits', () => {
  const realBoardBridge = (seedShapes) => {
    useCanvasStore.getState().reset()
    history.clear()
    for (const shape of Object.values(seedShapes)) {
      useCanvasStore.getState().addShape(structuredClone(shape))
    }
    const editor = createCanvasAdapter(null)
    const serverState = { shapes: structuredClone(seedShapes) }
    const sse = {
      write(event) {
        if (event.type !== 'action_request') return
        Promise.resolve(executeEmCanvasAction(editor, event.actionType, event.params))
          .then((result) => resolvePendingAction(event.actionId, result, result?.error || null))
          .catch((error) => resolvePendingAction(event.actionId, null, error.message))
      },
    }
    return {
      clientBridge: createClientBridge(sse, () => serverState, { actionTimeoutMs: 500 }),
      serverState,
    }
  }

  it('applies search/replace onto Em copy and strips search/replace keys from props', async () => {
    const shapes = {
      doc: {
        id: 'doc',
        type: 'document',
        x: 0,
        y: 0,
        w: 440,
        h: 600,
        props: {
          title: 'Horizon Field Kit',
          content: '<h2>4. Pricing &amp; Tiers</h2><ul><li><p>Field Pro: $279 — includes solar panel</p></li></ul>',
        },
      },
      card: {
        id: 'card',
        type: 'note',
        x: 500,
        y: 0,
        w: 280,
        h: 180,
        props: {
          variant: 'card',
          content: 'Status: Draft',
          htmlContent: '<p><strong>Status:</strong> Draft</p>',
        },
      },
    }
    const { clientBridge, serverState } = realBoardBridge(shapes)
    await clientBridge.applyCanvasBatch({
      id: 'tx-sr',
      operations: [
        { id: 'op1', actionType: 'manipulate', params: { operation: 'style', targets: ['doc'], params: { search: 'Field Pro: $279', replace: 'Field Pro: $299' } } },
        { id: 'op2', actionType: 'manipulate', params: { operation: 'style', targets: ['card'], params: { search: 'Draft', replace: 'Ready' } } },
      ],
    })
    const boardDoc = useCanvasStore.getState().shapes.doc
    expect(boardDoc.props.content).toContain('Field Pro: $299')
    expect(boardDoc.props.htmlContent || '').toBe('')
    expect(serverState.shapes.doc.props.content).toContain('Field Pro: $299')
    expect(serverState.shapes.doc.props.content).not.toContain('$279')
    expect(serverState.shapes.doc.props.search).toBeUndefined()
    expect(serverState.shapes.doc.props.replace).toBeUndefined()
    expect(serverState.shapes.doc.props.htmlContent).toBeUndefined()
    expect(serverState.shapes.card.props.htmlContent).toContain('Ready')
    expect(serverState.shapes.card.props.content).toContain('Ready')
    expect(serverState.shapes.card.props.search).toBeUndefined()
  })

  it('draws both search/replace and append on the real board for content-only and legacy htmlContent documents', async () => {
    const body = '<h2>4. Pricing &amp; Tiers</h2><ul><li><p>Field Pro: $279 — includes solar panel</p></li></ul><h2>7. Open Questions</h2><ol><li><p>Warranty?</p></li></ol>'
    for (const seedProps of [
      { title: 'Horizon Field Kit', content: body },
      { title: 'Horizon Field Kit', content: 'plain fallback', htmlContent: body },
    ]) {
      const { clientBridge, serverState } = realBoardBridge({
        doc: { id: 'doc', type: 'document', x: 0, y: 0, w: 440, h: 600, props: seedProps },
      })
      const out = await changeBoard({
        goal: 'Update pricing and add risks',
        changes: [
          {
            op: 'update',
            id: 'doc',
            search: 'Field Pro: $279 — includes solar panel',
            replace: 'Field Pro: $299 — includes solar panel (15% Academic Discount available)',
            append: '## 8. Risks & Mitigations\n- Water ingress testing',
          },
        ],
      }, { getStoreState: () => serverState, clientBridge })

      expect(out.confirmed).toBe(true)
      const boardDoc = useCanvasStore.getState().shapes.doc
      // DocumentShape draws `props.htmlContent || props.content`.
      const drawnBody = boardDoc.props.htmlContent || boardDoc.props.content
      expect(boardDoc.props.htmlContent || '').toBe('')
      for (const actual of [drawnBody, serverState.shapes.doc.props.content]) {
        expect(actual).toContain('Field Pro: $299')
        expect(actual).toContain('15% Academic Discount')
        expect(actual).toContain('Risks')
        expect(actual).toContain('Water ingress testing')
        expect(actual).not.toContain('$279')
      }
    }
  })
})
