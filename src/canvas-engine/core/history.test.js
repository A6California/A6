import { beforeEach, describe, expect, it } from 'vitest'
import { addShapeCommand, history } from './history.js'

function makeStore() {
  return {
    shapes: {},
    addShape(shapeData) {
      const id = shapeData.id || `shape-${Object.keys(this.shapes).length + 1}`
      this.shapes[id] = {
        id,
        type: shapeData.type,
        x: shapeData.x ?? 0,
        y: shapeData.y ?? 0,
        w: shapeData.w ?? 200,
        h: shapeData.h ?? 100,
        props: { ...(shapeData.props || {}) },
        meta: { ...(shapeData.meta || {}) },
      }
      return id
    },
    updateShape(id, updates) {
      const shape = this.shapes[id]
      if (!shape) return
      this.shapes[id] = {
        ...shape,
        ...updates,
        props: { ...shape.props, ...(updates.props || {}) },
        meta: { ...shape.meta, ...(updates.meta || {}) },
      }
    },
    deleteShape(id) {
      delete this.shapes[id]
    },
  }
}

beforeEach(() => {
  history.clear()
})

describe('addShapeCommand', () => {
  it('redoes with the latest edited shape snapshot instead of the original blank create payload', () => {
    const store = makeStore()
    const command = addShapeCommand(store, {
      type: 'note',
      x: 100,
      y: 100,
      props: { content: '', color: '#F5CA49', variant: 'sticky' },
    })

    history.execute(command)
    const id = command.id
    store.updateShape(id, {
      props: { content: 'Espen', color: 'black' },
    })

    history.undo()
    expect(store.shapes[id]).toBeUndefined()

    history.redo()
    expect(store.shapes[id].props.content).toBe('Espen')
    expect(store.shapes[id].props.color).toBe('black')
    expect(store.shapes[id].props.variant).toBe('sticky')
  })
})

describe('subscribeMutations', () => {
  it('emits after undo/redo once the store mutation has completed', () => {
    const store = makeStore()
    const events = []
    const unsub = history.subscribeMutations((event) => {
      events.push({
        type: event.type,
        label: event.label,
        shapeCount: Object.keys(store.shapes).length,
      })
    })

    const command = addShapeCommand(store, {
      type: 'note',
      x: 40,
      y: 40,
      props: { content: 'persist me', color: 'black', variant: 'sticky' },
    })
    history.execute(command)
    expect(events.at(-1)).toMatchObject({ type: 'execute', shapeCount: 1 })

    history.undo()
    expect(events.at(-1)).toMatchObject({ type: 'undo', shapeCount: 0 })
    expect(store.shapes[command.id]).toBeUndefined()

    history.redo()
    expect(events.at(-1)).toMatchObject({ type: 'redo', shapeCount: 1 })
    expect(store.shapes[command.id]?.props.content).toBe('persist me')

    unsub()
    history.undo()
    expect(events.filter((e) => e.type === 'undo')).toHaveLength(1)
  })

  it('emits push for pre-applied mindmap-style commands', () => {
    const store = makeStore()
    const events = []
    history.subscribeMutations((event) => events.push(event.type))

    store.addShape({
      id: 'n1',
      type: 'note',
      x: 0,
      y: 0,
      props: { content: 'a' },
    })
    history.push({
      label: 'Em: create_map',
      apply() {
        store.addShape({
          id: 'n1',
          type: 'note',
          x: 0,
          y: 0,
          props: { content: 'a' },
        })
      },
      revert() {
        store.deleteShape('n1')
      },
    })

    expect(events).toContain('push')
    history.undo()
    expect(events.at(-1)).toBe('undo')
    expect(store.shapes.n1).toBeUndefined()
  })
})

/** A command that sets one value and puts the old one back. */
function setValue(box, key, value) {
  let before
  return {
    label: `set ${key}`,
    apply() { before = box[key]; box[key] = value },
    revert() { box[key] = before },
  }
}

describe('groups: one undo step for many commands', () => {
  it('an Em turn of several actions undoes in one step and redoes in one step', async () => {
    const box = { a: 0, b: 0, c: 0 }
    const turn = history.createGroup('Em turn')
    // Each action runs on its own, with awaits in between, as an Em turn does.
    for (const [key, value] of [['a', 1], ['b', 2], ['c', 3]]) {
      await history.runInGroup(turn, async () => {
        await Promise.resolve()
        history.execute(setValue(box, key, value))
      })
    }
    expect(box).toEqual({ a: 1, b: 2, c: 3 })

    history.undo()
    expect(box).toEqual({ a: 0, b: 0, c: 0 })
    expect(history.canUndo()).toBe(false)

    history.redo()
    expect(box).toEqual({ a: 1, b: 2, c: 3 })
    expect(history.canRedo()).toBe(false)
  })

  it('undoes newest first, so a later change to the same thing comes off before an earlier one', () => {
    const box = { a: 0 }
    const turn = history.createGroup('Em turn')
    history.runInGroup(turn, () => history.execute(setValue(box, 'a', 1)))
    history.runInGroup(turn, () => history.execute(setValue(box, 'a', 2)))
    history.undo()
    expect(box.a).toBe(0)
    history.redo()
    expect(box.a).toBe(2)
  })

  it('keeps pre-applied pushes in the same step', () => {
    const box = { a: 0, b: 0 }
    const turn = history.createGroup('Em turn')
    history.runInGroup(turn, () => history.execute(setValue(box, 'a', 1)))
    history.runInGroup(turn, () => {
      box.b = 5
      history.push({ label: 'pushed', apply() { box.b = 5 }, revert() { box.b = 0 } })
    })
    history.undo()
    expect(box).toEqual({ a: 0, b: 0 })
  })

  it('a person\'s own edit in the middle of a turn stays its own step', () => {
    const box = { a: 0, mine: 0, b: 0 }
    const turn = history.createGroup('Em turn')
    history.runInGroup(turn, () => history.execute(setValue(box, 'a', 1)))
    history.execute(setValue(box, 'mine', 9))
    history.runInGroup(turn, () => history.execute(setValue(box, 'b', 2)))

    history.undo()
    expect(box).toEqual({ a: 1, mine: 9, b: 0 })
    history.undo()
    expect(box).toEqual({ a: 1, mine: 0, b: 0 })
    history.undo()
    expect(box).toEqual({ a: 0, mine: 0, b: 0 })
  })

  it('commands outside the group are not pulled in once it has closed', () => {
    const box = { a: 0, b: 0 }
    const turn = history.createGroup('Em turn')
    history.runInGroup(turn, () => history.execute(setValue(box, 'a', 1)))
    history.execute(setValue(box, 'b', 2))
    history.undo()
    expect(box).toEqual({ a: 1, b: 0 })
  })

  it('closes the group when the action throws', async () => {
    const box = { a: 0, b: 0 }
    const turn = history.createGroup('Em turn')
    await expect(history.runInGroup(turn, async () => {
      history.execute(setValue(box, 'a', 1))
      throw new Error('boom')
    })).rejects.toThrow('boom')
    history.execute(setValue(box, 'b', 2))
    history.undo()
    expect(box).toEqual({ a: 1, b: 0 })
  })

  it('an undo Em asks for inside its own turn takes back only its last change', () => {
    const box = { a: 0, b: 0 }
    const turn = history.createGroup('Em turn')
    history.runInGroup(turn, () => history.execute(setValue(box, 'a', 1)))
    history.runInGroup(turn, () => history.execute(setValue(box, 'b', 2)))
    history.runInGroup(turn, () => history.undo())
    expect(box).toEqual({ a: 1, b: 0 })
    history.undo()
    expect(box).toEqual({ a: 0, b: 0 })
  })

  it('transact records a multi-shape add as one step', () => {
    const store = makeStore()
    history.transact('Duplicate', () => {
      history.execute(addShapeCommand(store, { type: 'note', props: { content: 'one' } }))
      history.execute(addShapeCommand(store, { type: 'note', props: { content: 'two' } }))
    })
    expect(Object.keys(store.shapes)).toHaveLength(2)
    history.undo()
    expect(Object.keys(store.shapes)).toHaveLength(0)
    expect(history.canUndo()).toBe(false)
    history.redo()
    expect(Object.keys(store.shapes)).toHaveLength(2)
  })
})
