/**
 * One change of a tool's own, sent to the board as a one-step batch
 * (server/agent-v2/tools/boardStep.js), on the real bridge and a real board.
 *
 * Em hears the same words for a miss as she did when these went as single
 * calls: this file pins those words. It also holds the test stand-ins in
 * test/support/oneStepBridge.js to the shapes the real bridge gives.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { commitBoardStep, createBoardItem, writeItemProps } from '../server/agent-v2/tools/boardStep.js'
import { createCanvasAdapter } from '../src/canvas-engine/adapters/canvasActionsAdapter.js'
import { history } from '../src/canvas-engine/core/history.js'
import { useCanvasStore } from '../src/canvas-engine/core/store.js'
import { __resetActionRegistryForTests, resolvePendingAction } from '../src/runtime/action-registry.js'
import { createClientBridge } from '../src/runtime/client-bridge.js'
import { buildStoreState } from '../src/runtime/store-state.js'
import { collectCanvasContext, executeLocalAction } from '../src/services/museLocalClient.js'
import { boardCreated, boardRefused, boardSilent, boardStyled } from './support/oneStepBridge.js'

const store = () => useCanvasStore.getState()

/** A tool context on the real bridge. `window` answers each action: 'real', 'silent', or a function. */
function toolContext(window = 'real') {
  const editor = createCanvasAdapter(null)
  const turnCopy = buildStoreState(collectCanvasContext(editor))
  const answers = []
  const sse = {
    write(event) {
      if (event?.type !== 'action_request' || window === 'silent') return
      const run = typeof window === 'function' ? window : () => executeLocalAction(editor, event.actionType, event.params || {})
      Promise.resolve(run(event)).then((result) => resolvePendingAction(event.actionId, result))
    },
  }
  const bridge = createClientBridge(sse, () => turnCopy, { actionTimeoutMs: 40, batchTimeoutMs: 40 })
  // Keep what the bridge answered, to compare with the test stand-ins.
  const clientBridge = {
    ...bridge,
    applyCanvasBatch: async (batch) => {
      const answer = await bridge.applyCanvasBatch(batch)
      answers.push(answer)
      return answer
    },
  }
  return { ctx: { clientBridge, getStoreState: () => turnCopy }, turnCopy, answers }
}

const styleStep = (targets, params) => ({ id: 'look', actionType: 'manipulate', params: { operation: 'style', targets, params } })

beforeEach(() => {
  store().reset()
  history.clear()
  store().addShape({ id: 'frame', type: 'frame', x: 0, y: 0, w: 400, h: 300, props: { background: '#ffffff' } })
  store().addShape({ id: 'photo', type: 'image', x: 500, y: 0, w: 200, h: 150, props: { src: 'https://example.com/a.png' } })
  store().addShape({ id: 'note', type: 'note', x: 0, y: 400, w: 240, h: 240, props: { content: 'Call Anna' } })
})

afterEach(() => {
  __resetActionRegistryForTests()
})

describe('createBoardItem', () => {
  it('makes the item, answers with its id, and puts it in the turn copy of the board', async () => {
    const { ctx, turnCopy, answers } = toolContext()
    const made = await createBoardItem(ctx, 'document', { x: 900, y: 40, w: 560, h: 720, title: 'A report', content: '<p>Found.</p>', meta: { a6Kind: 'research-report' } })
    expect(made).toEqual({ id: expect.any(String), type: 'document' })
    expect(store().shapes[made.id]).toMatchObject({ type: 'document', x: 900, y: 40, w: 560, h: 720, meta: { a6Kind: 'research-report' } })
    expect(turnCopy.shapes[made.id]).toMatchObject({ type: 'document', x: 900, y: 40, props: { title: 'A report' } })
    expect(history.stack.map((entry) => entry.label)).toEqual(['Em create shape'])
    // The stand-in for "the board made it" says what the real bridge said.
    const { durationMs: _ms, undo: _undo, transactionId: _tx, ...answer } = answers[0]
    expect(answer).toEqual(boardCreated(made.id))
  })

  it('gives the reason of the board when the board refuses, and makes nothing', async () => {
    const { ctx, turnCopy, answers } = toolContext()
    const before = Object.keys(store().shapes)
    const made = await createBoardItem(ctx, 'image', { x: 0, y: 400, w: 300, h: 300, src: 'data:text/html;base64,AAAA' })
    expect(made.id).toBeUndefined()
    expect(made.error).toBe(answers[0].operationResults[0].error)
    expect(made.error.length).toBeGreaterThan(12)
    expect(Object.keys(store().shapes)).toEqual(before)
    expect(Object.keys(turnCopy.shapes)).toEqual(before)
    expect(history.canUndo()).toBe(false)
    // The stand-in for "the board refused" says what the real bridge said.
    const { durationMs: _ms, undo: _undo, transactionId: _tx, ...answer } = answers[0]
    expect(answer).toEqual(boardRefused(made.error))
  })

  it('says the board timed out when the board never answers', async () => {
    const { ctx, turnCopy, answers } = toolContext('silent')
    const made = await createBoardItem(ctx, 'image', { x: 0, y: 400, w: 300, h: 300, src: 'https://example.com/b.png' })
    expect(made).toEqual({ type: 'image', error: 'timed out waiting for the board' })
    expect(Object.keys(turnCopy.shapes)).toEqual(['frame', 'photo', 'note'])
    expect(answers[0]).toEqual(boardSilent())
  })

  it('says the board did not apply it when the board refuses with no reason', async () => {
    const { ctx } = toolContext(() => boardRefused())
    expect(await createBoardItem(ctx, 'image', { x: 0, y: 0, w: 300, h: 300, src: 'https://example.com/b.png' }))
      .toEqual({ type: 'image', error: 'the board did not apply it' })
  })

  it('passes on the error when the window fails on the whole call', async () => {
    const { ctx } = toolContext(() => ({ success: false, error: 'The board is on a newer revision (rev mismatch).' }))
    const made = await createBoardItem(ctx, 'image', { x: 0, y: 0, w: 300, h: 300, src: 'https://example.com/b.png' })
    expect(made.error).toBe('The board is on a newer revision, so this write was rejected as stale. The board is on a newer revision (rev mismatch).')
  })
})

describe('commitBoardStep', () => {
  it('applies the step as one undo step named by its goal, with no error', async () => {
    const { ctx, turnCopy } = toolContext()
    const done = await commitBoardStep(ctx, styleStep(['frame'], { fill: '#A8DAFF' }), { goal: 'Em style shapes', label: 'Canvas arrangement' })
    expect(done.error).toBeNull()
    expect(done.line).toMatchObject({ success: true, manipulatedIds: ['frame'] })
    expect(store().shapes.frame.props.background).toBe('#A8DAFF')
    expect(turnCopy.shapes.frame.props.background).toBe('#A8DAFF')
    expect(history.stack.map((entry) => entry.label)).toEqual(['Em style shapes'])
  })

  it('gives the reason of the board when the step does not land', async () => {
    const { ctx } = toolContext()
    const done = await commitBoardStep(ctx, styleStep(['photo'], { fill: '#A8DAFF' }), { goal: 'Em style shapes', label: 'Canvas arrangement' })
    expect(done.error).toContain('Not applied')
    expect(done.error).toBe(done.line.error)
    expect(history.canUndo()).toBe(false)
  })

  it('says the board timed out, starting with the label, when the board never answers', async () => {
    const { ctx } = toolContext('silent')
    const done = await commitBoardStep(ctx, styleStep(['frame'], { fill: '#A8DAFF' }), { goal: 'Em style shapes', label: 'Canvas arrangement' })
    expect(done.error).toBe('Canvas arrangement: timed out waiting for the board.')
    expect(done.line).toBeNull()
  })

  it('passes on the error when the window fails on the whole call', async () => {
    const { ctx } = toolContext(() => ({ success: false, error: 'The board refused it.' }))
    const done = await commitBoardStep(ctx, styleStep(['frame'], { fill: '#A8DAFF' }), { label: 'Canvas arrangement' })
    expect(done.error).toBe('The board refused it.')
  })

  it('says the step failed or was not confirmed when the board gives no reason', async () => {
    const failed = toolContext(() => ({ ...boardRefused(), operationResults: [{ actionType: 'manipulate', success: false }] }))
    expect((await commitBoardStep(failed.ctx, styleStep(['frame'], {}), { label: 'Canvas arrangement' })).error)
      .toBe('Canvas arrangement failed on the client.')
    const unconfirmed = toolContext(() => ({ ...boardRefused(), operationResults: [{ actionType: 'manipulate', success: true, confirmed: false }] }))
    expect((await commitBoardStep(unconfirmed.ctx, styleStep(['frame'], {}), { label: 'Canvas arrangement' })).error)
      .toBe('Canvas arrangement was not confirmed by the client.')
  })
})

describe('writeItemProps', () => {
  it('sets the props on the board and in the turn copy, as one undo step', async () => {
    const { ctx, turnCopy, answers } = toolContext()
    const done = await writeItemProps(ctx, 'note', { content: 'Call Anna today', htmlContent: '<p>Call <strong>Anna</strong> today</p>' })
    expect(done).toEqual({ confirmed: true })
    expect(store().shapes.note.props).toMatchObject({ content: 'Call Anna today', htmlContent: '<p>Call <strong>Anna</strong> today</p>' })
    expect(turnCopy.shapes.note.props.htmlContent).toBe('<p>Call <strong>Anna</strong> today</p>')
    expect(history.stack.map((entry) => entry.label)).toEqual(['Em style shapes'])
    history.undo()
    expect(store().shapes.note.props.content).toBe('Call Anna')
    // The stand-in for "the board set the props" says what the real bridge said.
    expect(answers[0]).toMatchObject(boardStyled('note'))
  })

  it('gives the reason of the board when the item cannot take the props', async () => {
    const { ctx } = toolContext()
    const done = await writeItemProps(ctx, 'photo', { fill: '#A8DAFF' })
    expect(done.confirmed).toBe(false)
    expect(done.error).toContain('Not applied')
  })

  it('says the update timed out when the board never answers', async () => {
    const { ctx, turnCopy } = toolContext('silent')
    const done = await writeItemProps(ctx, 'note', { content: 'Call Bea' })
    expect(done).toEqual({ confirmed: false, error: 'Canvas update: timed out waiting for the board.' })
    expect(turnCopy.shapes.note.props.content).toBe('Call Anna')
    expect(store().shapes.note.props.content).toBe('Call Anna')
  })
})
