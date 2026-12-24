import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createClientBridge } from '../src/runtime/client-bridge.js'
import { __resetActionRegistryForTests, resolvePendingAction } from '../src/runtime/action-registry.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { executeEmCanvasAction } from '../src/services/museCanvasActionExecutor.js'
import { history } from '../src/canvas-engine/core/history.js'

/**
 * The bridge wired to the real board executor and store, the way the open
 * window answers an action_request. A create the bridge sends must be one
 * the board knows, or it comes back as a step that did not land.
 */
function bridgeOnRealBoard() {
  const editor = createCanvasAdapter(null)
  const sent = []
  const state = { shapes: {} }
  const sse = {
    write(event) {
      if (event.type !== 'action_request') return
      sent.push(event.actionType)
      Promise.resolve(executeEmCanvasAction(editor, event.actionType, event.params))
        .then((result) => resolvePendingAction(event.actionId, result, result?.error || null))
        .catch((error) => resolvePendingAction(event.actionId, null, error.message))
    },
  }
  return { bridge: createClientBridge(sse, () => state, { actionTimeoutMs: 500, batchTimeoutMs: 500 }), state, sent }
}

/** One image, sent the way Em's tools send it now: a list with one create step. */
async function createImage(bridge, config) {
  const result = await bridge.applyCanvasBatch({
    goal: 'Em create shape',
    operations: [{ id: 'create-item', actionType: 'create', params: { type: 'image', config } }],
  })
  return { result, id: result.createdIds?.[0], line: result.operationResults?.[0] }
}

describe('local client bridge: images land on the board', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
    history.clear()
  })
  afterEach(() => __resetActionRegistryForTests())

  it('a generated image saved in the vault is placed, sized, and mirrored', async () => {
    const { bridge, state, sent } = bridgeOnRealBoard()
    const src = '/a6-asset/0123456789abcdef.png'
    const { result, id } = await createImage(bridge, { x: 40, y: 60, w: 512, h: 288, src })

    expect(result.error).toBeUndefined()
    expect(result.confirmed).toBe(true)
    const shape = useCanvasStore.getState().shapes[id]
    expect(shape).toMatchObject({ type: 'image', x: 40, y: 60, w: 512, h: 288 })
    expect(shape.props.src).toBe(src)
    // Later tools in the turn can find it.
    expect(state.shapes[id]).toMatchObject({ type: 'image', props: { src } })
    expect(sent).toEqual(['batch'])
    expect(history.canUndo()).toBe(true)
    history.undo()
    expect(useCanvasStore.getState().shapes[id]).toBeUndefined()
  })

  it('an image sent at 300 by 300 is that size on the board and in the turn copy', async () => {
    // The picture tool gives a picture with no size the 300 box before it sends it
    // (server/agent-v2/skills/imagePromptStyle.test.js holds that).
    const { bridge, state } = bridgeOnRealBoard()
    const src = 'https://example.com/bike.png'
    const { result, id } = await createImage(bridge, { x: 10, y: 20, w: 300, h: 300, src })
    expect(result.error).toBeUndefined()
    const shape = useCanvasStore.getState().shapes[id]
    expect(shape).toMatchObject({ w: 300, h: 300 })
    expect(state.shapes[id]).toMatchObject({ w: 300, h: 300, props: { src } })
  })

  it('an image placed inside a frame joins the frame', async () => {
    useCanvasStore.getState().addShape({ id: 'frame-1', type: 'frame', x: 0, y: 0, w: 800, h: 600, props: {} })
    const { bridge } = bridgeOnRealBoard()
    const { result, id } = await createImage(bridge, {
      x: 20, y: 20, w: 200, h: 200, parentId: 'frame-1', src: 'https://example.com/a.png',
    })
    expect(result.error).toBeUndefined()
    expect(useCanvasStore.getState().shapes[id].parentId).toBe('frame-1')
  })

  it('a src the board will not keep is refused with its reason', async () => {
    const { bridge, state } = bridgeOnRealBoard()
    const { result, id, line } = await createImage(bridge, { x: 0, y: 0, w: 100, h: 100, src: 'file:///tmp/x.png' })
    expect(result.confirmed).toBe(false)
    expect(id).toBeUndefined()
    expect(line.error).toMatch(/local file path/)
    expect(Object.keys(state.shapes)).toEqual([])
    expect(Object.values(useCanvasStore.getState().shapes).some((s) => s.type === 'image')).toBe(false)
  })
})
