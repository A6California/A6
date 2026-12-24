import { describe, it, expect, beforeEach } from 'vitest'
import { useCanvasStore } from './store.js'
import { history, deleteShapesCommand, updateShapesCommand } from './history.js'
import { createCanvasAdapter } from '../adapters/canvasActionsAdapter.js'
import { serializeSelectionAsSvg } from '../export/svgSerializer.js'
import { expandFrameSelection } from '../export/exportUtils.js'
import { boxIds, buildGlanceSvg } from '../export/glanceRenderer.js'

const s = () => useCanvasStore.getState()
const sel = () => [...s().selectedIds].sort()

function note(id, x, y, extra = {}) {
  s().addShape({ id, type: 'note', x, y, w: 100, h: 50, props: { content: id }, ...extra })
}

describe('store groups', () => {
  beforeEach(() => {
    s().reset()
    history.clear()
  })

  // Writing in the notes pane, an arrow's label and a picture's final address
  // land with no undo step of their own. Undoing a group or an ungroup must keep them.
  describe('undo of group and ungroup keeps what happened to the items afterwards', () => {
    const write = (id, content) => s().updateShape(id, { props: { ...s().shapes[id].props, content } })

    it('group, write in an item, undo: out of the group again, with the writing; redo keeps it too', () => {
      note('a', 0, 0)
      note('b', 200, 100)
      const groupId = s().groupShapes(['a', 'b'])
      write('a', 'an hour of writing')
      history.undo()
      expect(s().shapes[groupId]).toBeUndefined()
      expect(s().shapes.a).toMatchObject({ parentId: null, props: { content: 'an hour of writing' } })
      history.redo()
      expect(s().shapes.a).toMatchObject({ parentId: groupId, props: { content: 'an hour of writing' } })
    })

    it('ungroup, write in an item, undo: back in the group, with the writing; redo keeps it too', () => {
      note('a', 0, 0)
      note('b', 200, 100)
      const groupId = s().groupShapes(['a', 'b'])
      s().ungroupShapes([groupId])
      write('b', 'a new thought')
      history.undo()
      expect(s().shapes.b).toMatchObject({ parentId: groupId, props: { content: 'a new thought' } })
      history.redo()
      expect(s().shapes[groupId]).toBeUndefined()
      expect(s().shapes.b).toMatchObject({ parentId: null, props: { content: 'a new thought' } })
    })

    it('with nothing in between, undo and redo of both are exact', () => {
      note('a', 0, 0)
      note('b', 200, 100)
      const start = structuredClone(s().shapes)
      const groupId = s().groupShapes(['a', 'b'])
      const grouped = structuredClone(s().shapes)
      s().ungroupShapes([groupId])
      const apart = structuredClone(s().shapes)
      history.undo()
      expect(s().shapes).toEqual(grouped)
      history.undo()
      expect(s().shapes).toEqual(start)
      history.redo()
      expect(s().shapes).toEqual(grouped)
      history.redo()
      expect(s().shapes).toEqual(apart)
    })
  })

  describe('groupShapes', () => {
    it('creates a tight group behind its members, selects it and is one undo step', () => {
      note('a', 0, 0)
      note('b', 200, 100)
      const groupId = s().groupShapes(['a', 'b'])
      const g = s().shapes[groupId]
      expect(g).toMatchObject({ type: 'group', parentId: null, x: 0, y: 0, w: 300, h: 150, rotation: 0, locked: false })
      expect(groupId.startsWith('group-')).toBe(true)
      expect(s().shapes.a.parentId).toBe(groupId)
      expect(s().shapes.b.parentId).toBe(groupId)
      expect(g.zIndex).toBeLessThan(Math.min(s().shapes.a.zIndex, s().shapes.b.zIndex))
      expect(sel()).toEqual([groupId])

      history.undo()
      expect(s().shapes[groupId]).toBeUndefined()
      expect(s().shapes.a.parentId).toBeNull()
      history.redo()
      expect(s().shapes[groupId]).toBeDefined()
      expect(s().shapes.a.parentId).toBe(groupId)
    })

    it('takes a caller id and label', () => {
      note('a', 0, 0)
      note('b', 200, 0)
      expect(s().groupShapes(['a', 'b'], { id: 'group-x', label: 'Pair' })).toBe('group-x')
      expect(s().shapes['group-x'].props).toEqual({ label: 'Pair' })
    })

    it('refuses fewer than two items', () => {
      note('a', 0, 0)
      expect(s().groupShapes(['a'])).toBeNull()
      expect(s().groupShapes(['a', 'ghost'])).toBeNull()
      expect(s().groupShapes([])).toBeNull()
      expect(history.canUndo()).toBe(false)
    })

    it('refuses to wrap every member of a group again', () => {
      note('a', 0, 0)
      note('b', 200, 0)
      const g = s().groupShapes(['a', 'b'])
      expect(s().groupShapes(['a', 'b'])).toBeNull()
      expect(Object.values(s().shapes).filter(x => x.type === 'group').map(x => x.id)).toEqual([g])
    })

    it('keeps a shared frame parent, and nests inside a shared group', () => {
      s().addShape({ id: 'F', type: 'frame', x: 0, y: 0, w: 1000, h: 1000 })
      note('a', 10, 10, { parentId: 'F' })
      note('b', 300, 10, { parentId: 'F' })
      note('c', 600, 10, { parentId: 'F' })
      const outer = s().groupShapes(['a', 'b', 'c'])
      expect(s().shapes[outer].parentId).toBe('F')
      expect(s().activeGroupId).toBeNull()

      const inner = s().groupShapes(['a', 'b'])
      expect(s().shapes[inner].parentId).toBe(outer)
      expect(s().activeGroupId).toBe(outer)
      expect(s().shapes[outer]).toBeDefined()
    })

    it('groups a whole mind map from one node and brings internal arrows', () => {
      const mind = (id, x) => s().addShape({ id, type: 'mindnode', x, y: 0, w: 80, h: 30, meta: { mindmap: { mapId: 'm1' } } })
      mind('n1', 0)
      mind('n2', 200)
      note('a', 0, 300)
      note('b', 400, 300)
      s().addShape({ id: 'arr', type: 'arrow', x: 0, y: 0, w: 1, h: 1, props: { startBinding: { shapeId: 'a' }, endBinding: { shapeId: 'b' } } })
      const g = s().groupShapes(['n1', 'a', 'b'])
      expect(['n1', 'n2', 'a', 'b', 'arr'].map(id => s().shapes[id].parentId)).toEqual([g, g, g, g, g])
    })

    it('leaves shapes on other pages alone', () => {
      note('a', 0, 0)
      note('far', 0, 0, { pageId: 'page-2' })
      expect(s().groupShapes(['a', 'far'])).toBeNull()
    })
  })

  describe('ungroupShapes', () => {
    it('promotes children, removes the group, selects them, one undo step', () => {
      s().addShape({ id: 'F', type: 'frame', x: 0, y: 0, w: 1000, h: 1000 })
      note('a', 10, 10, { parentId: 'F' })
      note('b', 300, 10, { parentId: 'F' })
      const g = s().groupShapes(['a', 'b'])
      const promoted = s().ungroupShapes([g])
      expect(promoted.sort()).toEqual(['a', 'b'])
      expect(s().shapes[g]).toBeUndefined()
      expect(s().shapes.a.parentId).toBe('F')
      expect(sel()).toEqual(['a', 'b'])

      history.undo()
      expect(s().shapes[g]).toBeDefined()
      expect(s().shapes.a.parentId).toBe(g)
    })

    it('resolves a member to its outermost group, or the active group child', () => {
      note('a', 0, 0)
      note('b', 200, 0)
      note('c', 400, 0)
      const inner = s().groupShapes(['a', 'b'])
      const outer = s().groupShapes([inner, 'c'])
      expect(s().ungroupShapes(['a']).sort()).toEqual(['c', inner].sort())
      expect(s().shapes[outer]).toBeUndefined()
      expect(s().shapes[inner].parentId).toBeNull()

      s().setActiveGroupId(inner)
      expect(s().ungroupShapes(['a']).sort()).toEqual(['a', 'b'])
      expect(s().activeGroupId).toBeNull()
    })

    it('returns [] for shapes in no group', () => {
      note('a', 0, 0)
      expect(s().ungroupShapes(['a', 'ghost'])).toEqual([])
    })
  })

  describe('lifecycle', () => {
    let g
    beforeEach(() => {
      note('a', 0, 0)
      note('b', 200, 0)
      note('c', 400, 0)
      g = s().groupShapes(['a', 'b', 'c'])
    })

    it('refits the group when a member moves or resizes', () => {
      s().updateShape('c', { x: 900, y: 500 })
      expect(s().shapes[g]).toMatchObject({ x: 0, y: 0, w: 1000, h: 550 })
      s().updateShapes([{ id: 'c', w: 10 }])
      expect(s().shapes[g].w).toBe(910)
    })

    it('moving the group alone carries its members (Em / nudge), undoably', () => {
      history.execute(updateShapesCommand(s(), [{ id: g, x: 50, y: 20 }]))
      expect(s().shapes.a).toMatchObject({ x: 50, y: 20 })
      expect(s().shapes.c).toMatchObject({ x: 450, y: 20 })
      expect(s().shapes[g]).toMatchObject({ x: 50, y: 20, w: 500, h: 50 })
      history.undo()
      expect(s().shapes.a).toMatchObject({ x: 0, y: 0 })
      expect(s().shapes[g]).toMatchObject({ x: 0, y: 0 })
    })

    it('moving the group with its members does not double-move them', () => {
      s().updateShapes([{ id: g, x: 10, y: 0 }, { id: 'a', x: 10, y: 0 }, { id: 'b', x: 210, y: 0 }, { id: 'c', x: 410, y: 0 }])
      expect(s().shapes.c.x).toBe(410)
      expect(s().shapes[g].x).toBe(10)
    })

    it('getFrameDescendants walks groups too', () => {
      expect(s().getFrameDescendants(g).map(x => x.id).sort()).toEqual(['a', 'b', 'c'])
      expect(s().getContainerDescendants(g).map(x => x.id).sort()).toEqual(['a', 'b', 'c'])
    })

    it('deleting a member refits; deleting down to one dissolves, and undo restores', () => {
      history.execute(deleteShapesCommand(s(), ['c']))
      expect(s().shapes[g]).toMatchObject({ w: 300 })
      history.execute(deleteShapesCommand(s(), ['b']))
      expect(s().shapes[g]).toBeUndefined()
      expect(s().shapes.a.parentId).toBeNull()

      history.undo()
      expect(s().shapes[g]).toBeDefined()
      expect(s().shapes.a.parentId).toBe(g)
      expect(s().shapes.b.parentId).toBe(g)
      history.undo()
      expect(s().shapes.c.parentId).toBe(g)
      expect(s().shapes[g].w).toBe(500)
    })

    it('reparenting out of a group dissolves it when one is left, undoably', () => {
      s().deleteShape('c')
      history.execute(updateShapesCommand(s(), [{ id: 'b', parentId: null }]))
      expect(s().shapes[g]).toBeUndefined()
      expect(s().shapes.a.parentId).toBeNull()
      history.undo()
      expect(s().shapes[g]).toBeDefined()
      expect(s().shapes.a.parentId).toBe(g)
      expect(s().shapes.b.parentId).toBe(g)
    })

    it('setParent out of a group dissolves it too', () => {
      s().setParent('c', null)
      expect(s().shapes[g]).toBeDefined()
      s().setParent('b', null)
      expect(s().shapes[g]).toBeUndefined()
    })

    it('deleting the group deletes its members; undo brings them all back', () => {
      s().setSelection([g])
      history.execute(deleteShapesCommand(s(), [g]))
      expect(s().shapes.a).toBeUndefined()
      expect(s().shapes[g]).toBeUndefined()
      expect(sel()).toEqual([])
      history.undo()
      expect(s().shapes[g]).toBeDefined()
      expect(['a', 'b', 'c'].map(id => s().shapes[id]?.parentId)).toEqual([g, g, g])
    })

    it('clears the active group when it goes away, on reset and on page change', () => {
      s().setActiveGroupId(g)
      expect(s().activeGroupId).toBe(g)
      s().setActiveGroupId('a')
      expect(s().activeGroupId).toBeNull()

      s().setActiveGroupId(g)
      s().deleteShapes(['b', 'c'])
      expect(s().activeGroupId).toBeNull()

      note('d', 0, 0)
      note('e', 0, 0)
      const g2 = s().groupShapes(['d', 'e'])
      s().setActiveGroupId(g2)
      const page = s().addPage('Two')
      s().setCurrentPage(page)
      expect(s().activeGroupId).toBeNull()
      s().setActiveGroupId(g2)
      s().reset()
      expect(s().activeGroupId).toBeNull()
    })

    it('a group added empty is not dissolved; members joining refit it (Em batch)', () => {
      s().addShape({ id: 'group-em', type: 'group', x: 0, y: 0, w: 1, h: 1 })
      expect(s().shapes['group-em']).toBeDefined()
      note('x', 1000, 1000)
      note('y', 1300, 1100)
      s().updateShape('x', { parentId: 'group-em' })
      expect(s().shapes['group-em']).toMatchObject({ x: 1000, y: 1000, w: 100, h: 50 })
      s().updateShape('y', { parentId: 'group-em' })
      expect(s().shapes['group-em']).toMatchObject({ x: 1000, y: 1000, w: 400, h: 150 })
    })

    it('bringToFront carries members with the group, in order', () => {
      note('top', 0, 0)
      s().bringToFront([g])
      const z = id => s().shapes[id].zIndex
      expect(z(g)).toBeGreaterThan(z('top'))
      expect(z('a')).toBeGreaterThan(z(g))
      expect(z('b')).toBeGreaterThan(z('a'))
      expect(z('c')).toBeGreaterThan(z('b'))
    })
  })

  describe('adapter', () => {
    it('creates a group from Em, groups and ungroups through the store', () => {
      const adapter = createCanvasAdapter()
      const gid = adapter.createShape({ id: 'group-em', type: 'group', x: 5, y: 6, parentId: null, props: { w: 10, h: 20, label: 'Team' } })
      expect(gid).toBe('group-em')
      expect(s().shapes[gid]).toMatchObject({ type: 'group', x: 5, y: 6, w: 10, h: 20, props: { label: 'Team' } })
      expect(adapter.getShape(gid)).toMatchObject({ id: gid, type: 'group', parentId: null })

      note('a', 0, 0)
      note('b', 200, 0)
      const g = adapter.groupShapes(['a', 'b'], { label: 'AB' })
      expect(s().shapes[g].props.label).toBe('AB')
      expect(adapter.ungroupShapes([g]).sort()).toEqual(['a', 'b'])
    })

    it('restoreShapeSnapshot brings back a group the delete dissolved', () => {
      const adapter = createCanvasAdapter()
      note('a', 0, 0)
      note('b', 200, 0)
      const g = s().groupShapes(['a', 'b'])
      const snap = adapter.getShapeSnapshot('b')
      adapter.deleteShape('b')
      expect(s().shapes[g]).toBeUndefined()
      adapter.restoreShapeSnapshot(snap)
      expect(s().shapes[g]).toBeDefined()
      expect(s().shapes.a.parentId).toBe(g)
      expect(s().shapes.b.parentId).toBe(g)
    })
  })

  describe('export', () => {
    function seed() {
      s().addShape({ id: 'F', type: 'frame', x: 0, y: 0, w: 1000, h: 600, props: { label: 'F', background: '#ABCDEF' } })
      note('a', 10, 10, { parentId: 'F' })
      note('b', 300, 10, { parentId: 'F' })
      note('c', 0, 800)
      note('d', 300, 800)
      const inFrame = s().groupShapes(['a', 'b'], { id: 'group-in' })
      const loose = s().groupShapes(['c', 'd'], { id: 'group-loose' })
      return { inFrame, loose }
    }

    it('expands a group selection to its members', () => {
      const { inFrame, loose } = seed()
      expect(expandFrameSelection([loose], s().shapes).sort()).toEqual(['c', 'd', loose].sort())
      expect(expandFrameSelection(['F'], s().shapes).sort()).toEqual(['F', 'a', 'b', inFrame].sort())
    })

    it('draws no box or clip for a group; members draw once, in place', () => {
      const { loose } = seed()
      const svg = serializeSelectionAsSvg(['F', loose])
      expect(svg).not.toContain('group-in')
      expect(svg).not.toContain('group-loose')
      expect(svg.match(/frame-clip-/g)).toHaveLength(2) // the frame's own clip: def + use
      // a and b render inside the frame's clip group, after its background.
      const clipAt = svg.indexOf('clip-path="url(#frame-clip-F)"')
      const aAt = svg.indexOf('>a<')
      expect(aAt).toBeGreaterThan(clipAt)
      expect(svg.split('>a<')).toHaveLength(2)
      expect(svg.split('>c<')).toHaveLength(2)
    })

    it('a glance never draws or captures a group', () => {
      const { loose } = seed()
      const plan = { shapeIds: Object.keys(s().shapes), crop: { x: 0, y: 0, w: 1000, h: 1000 }, width: 500, height: 500, scale: 0.5 }
      expect(boxIds(plan, s().shapes)).not.toContain(loose)
      const svg = buildGlanceSvg(plan, s().shapes)
      expect(svg).not.toContain('group-loose')
    })
  })
})
