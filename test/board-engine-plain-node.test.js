/**
 * The board engine has to load in plain Node, where nothing fills in a
 * missing file ending the way the bundler and vitest do: the runtime and the
 * command line use it to change a board that is not open in a window.
 */
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const urlOf = (file) => JSON.stringify(pathToFileURL(resolve(file)).href)
const inPlainNode = (script) => execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' })

describe('the board engine in plain Node', () => {
  it('loads, and applies a list of steps to a board with no window', () => {
    const out = inPlainNode(`
      const { applyBoardBatch } = await import(${urlOf('src/canvas-engine/core/boardEngine.js')})
      const board = { shapes: {}, currentPageId: 'page-1', selectedIds: new Set(), activeGroupId: null }
      const { board: after, receipt } = applyBoardBatch(board, { operations: [
        { id: 'a', actionType: 'create', params: { type: 'note', config: { id: 'a', x: 0, y: 0, content: 'One' } } },
        { id: 'b', actionType: 'create', params: { type: 'note', config: { id: 'b', x: 400, y: 0, content: 'Two' } } },
        { id: 'join', actionType: 'create', params: { type: 'arrow', config: { id: 'join', startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'b' } } } },
      ] })
      process.stdout.write(JSON.stringify({ success: receipt.success, types: Object.values(after.shapes).map((shape) => shape.type) }))
    `)
    expect(JSON.parse(out)).toEqual({ success: true, types: ['note', 'note', 'arrow'] })
  })

  it('applies mind map steps to a board with no window: layout, tree lines, links and locks', () => {
    const out = inPlainNode(`
      const { applyBoardBatch } = await import(${urlOf('src/canvas-engine/core/boardEngine.js')})
      const step = (id, action, params) => ({ id, actionType: 'mindmap', params: { action, ...params } })
      let board = { shapes: {}, currentPageId: 'page-1', selectedIds: new Set(), activeGroupId: null }
      const lines = []
      const send = (...operations) => {
        const applied = applyBoardBatch(board, { operations })
        board = applied.board
        lines.push(...applied.receipt.operationResults)
        return applied.receipt.operationResults.at(-1)
      }
      const made = send(step('map', 'create_map', { label: 'Plan', labels: ['Budget', 'People', 'Dates'], x: 100, y: 100 })).mindmap
      const [budget, people, dates] = made.ids
      send(step('link', 'link', { links: [{ fromId: budget, toId: dates, label: 'sets' }] }))
      send(step('flow', 'set_direction', { mapId: made.mapId, direction: 'flow' }))
      board = { ...board, shapes: { ...board.shapes, [people]: { ...board.shapes[people], locked: true } } }
      const held = send(step('held', 'rename_node', { nodeId: people, label: 'Team' }))
      send(step('move', 'move_map', { mapId: made.mapId, dx: 40, dy: 0 }))
      const shapes = Object.values(board.shapes)
      const nodes = shapes.filter((shape) => shape.type === 'mindnode')
      const place = (id) => ({ x: board.shapes[id].x, y: board.shapes[id].y })
      process.stdout.write(JSON.stringify({
        landed: lines.map((line) => [line.id, line.success]),
        nodes: nodes.length,
        arrows: shapes.filter((shape) => shape.type === 'arrow').length,
        heldBecause: held.locked,
        stillNamed: board.shapes[people].props.content,
        childrenRightOfTheRoot: [budget, people, dates].every((id) => place(id).x > place(made.rootId).x),
        noTwoOnOneSpot: new Set(nodes.map((node) => node.x + ':' + node.y)).size === nodes.length,
      }))
    `)
    const seen = JSON.parse(out)
    expect(seen.landed).toEqual([['map', true], ['link', true], ['flow', true], ['held', false], ['move', true]])
    expect(seen).toMatchObject({ nodes: 4, stillNamed: 'People', childrenRightOfTheRoot: true, noTwoOnOneSpot: true })
    expect(seen.heldBecause).toHaveLength(1)
    // In Flow each line from the root to a child is an arrow too: three of them, and the one link asked for.
    expect(seen.arrows).toBe(4)
  })

  it('lets the capture command load without a bundler', () => {
    const out = inPlainNode(`
      const capture = await import(${urlOf('src/commands/capture.js')})
      process.stdout.write(typeof capture.stageReferenceTray)
    `)
    expect(out).toBe('function')
  })
})
