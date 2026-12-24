/**
 * A mindmap step on a board that no window shows: taking a branch away is
 * refused as a delete is (closed-board-bridge.js), because nobody is there to
 * approve it. The other actions change the board's file.
 */
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { initVault } from '../src/commands/init.js'
import { withClosedBoard } from '../src/runtime/closed-board-bridge.js'
import { createProjectBoard, loadCanvas, saveCanvas } from '../src/storage/store.js'
import { tempCtx } from './helpers.js'

const BOARD = { kind: 'project', id: 'closed-map' }
const NAME = 'project-closed-map'
const mindmap = (action, params) => ({ id: action, actionType: 'mindmap', params: { action, ...params } })
const REMOVE = { id: 'gone', actionType: 'manipulate', params: { operation: 'delete', targets: ['a'] } }

describe('a mindmap step on a closed board', () => {
  let vault
  let ctx
  beforeEach(async () => {
    ({ vault, ctx } = await tempCtx())
    await initVault(vault, ctx)
    await createProjectBoard(vault, { title: 'Closed map' }, ctx)
    const empty = await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)
    const node = (id, parentId) => ({
      id, type: 'mindnode', pageId: empty.document.currentPageId, parentId: null, x: 0, y: 0, w: 168, h: 44, rotation: 0, locked: false, zIndex: 1,
      props: { content: id }, meta: { mindmap: { mapId: 'map', parentId, order: 1000 } },
    })
    await saveCanvas(vault, { ...BOARD, snapshot: { ...empty.document, shapes: { root: node('root', null), a: node('a', 'root') } }, expectedRev: empty.contentRev }, ctx)
  })
  afterEach(() => rm(join(vault, '..'), { recursive: true, force: true }))

  const send = (...operations) => withClosedBoard(vault, NAME, ctx, (board) => board.clientBridge.applyCanvasBatch({ id: 'tx', operations }))
  const saved = async () => (await loadCanvas(vault, BOARD.kind, BOARD.id, ctx)).document.shapes

  it('refuses confirm_delete in the words of a delete, with everything sent with it', async () => {
    const before = await saved()
    const asDelete = await send(REMOVE)
    expect(asDelete.errors.join()).toContain('nothing on it can be deleted')
    expect(await send(mindmap('confirm_delete', { nodeId: 'a' }))).toEqual(asDelete)
    expect(await send(mindmap('rename_node', { nodeId: 'root', label: 'New' }), mindmap('confirm_delete', { nodeId: 'a' }))).toEqual(asDelete)
    expect(await saved()).toEqual(before)
  })

  it('does not take a delete tucked inside a list it accepts', async () => {
    const rename = mindmap('rename_node', { nodeId: 'root', label: 'New' })
    for (const hidden of [REMOVE, mindmap('confirm_delete', { nodeId: 'a' })]) {
      const answer = await withClosedBoard(vault, NAME, ctx, (board) => board.clientBridge.applyCanvasBatch({ id: 'tx', operations: [rename], batch: { id: 'inner', operations: [hidden] } }))
      expect(answer).toMatchObject({ requested: 1, deletedIds: [] })
      expect(Object.keys(await saved()).sort()).toEqual(['a', 'root'])
    }
    expect((await saved()).root.props.content).toBe('New')
  })

  it('takes another action', async () => {
    expect(await send(mindmap('rename_node', { nodeId: 'a', label: 'New' }))).toMatchObject({ confirmed: true, updatedIds: ['a'] })
    expect((await saved()).a.props.content).toBe('New')
  })
})
