/**
 * An undo step that remembers only the fields a change touched: what it puts
 * back, and what it leaves alone.
 */
import { describe, expect, it } from 'vitest'
import { fieldStep, fieldStepper, withFieldStep } from './fieldStep.js'

const note = (more = {}) => ({ id: 'n', type: 'note', x: 0, y: 0, zIndex: 1, props: { content: 'hello' }, ...more })

describe('a step that remembers only the fields that changed', () => {
  it('is nothing at all when no shape changed', () => {
    const shapes = { n: note() }
    expect(fieldStep(shapes, { ...shapes })).toBe(null)
  })

  it('puts the board exactly back, and exactly forward', () => {
    const before = { n: note(), m: note({ id: 'm' }) }
    const after = { n: { ...before.n, x: 50, props: { content: 'hello', color: 'blue' } }, m: before.m }
    const step = fieldStep(before, after)
    expect(Object.keys(step)).toEqual(['n'])
    expect(withFieldStep(after, step, 'was')).toEqual(before)
    expect(withFieldStep(before, step, 'now')).toEqual(after)
  })

  it('keeps a later change to another field of the same shape', () => {
    const before = { n: note() }
    const after = { n: { ...before.n, zIndex: 9 } }
    const step = fieldStep(before, after)
    const later = { n: { ...after.n, locked: true, props: { content: 'an hour of writing' } } }
    const undone = withFieldStep(later, step, 'was')
    expect(undone.n).toEqual({ ...later.n, zIndex: 1 })
    expect(withFieldStep(undone, step, 'now').n).toEqual(later.n)
  })

  it('keeps a later change to another key inside props or meta', () => {
    const before = { a: { id: 'a', type: 'arrow', props: { endX: 10 }, meta: { made: 'by hand' } } }
    const after = { a: { ...before.a, props: { endX: 99 }, meta: { made: 'by hand', routed: true } } }
    const step = fieldStep(before, after)
    const later = { a: { ...after.a, props: { endX: 99, label: 'leads to' }, meta: { ...after.a.meta, seen: 1 } } }
    expect(withFieldStep(later, step, 'was').a).toEqual({ ...before.a, props: { endX: 10, label: 'leads to' }, meta: { made: 'by hand', seen: 1 } })
  })

  it('takes away a field the change added, and gives back one it removed', () => {
    const before = { n: note({ locked: true }) }
    const after = { n: { id: 'n', type: 'note', x: 0, y: 0, zIndex: 1, props: { content: 'hello' }, parentId: 'f' } }
    const step = fieldStep(before, after)
    expect(withFieldStep(after, step, 'was')).toEqual(before)
    expect('parentId' in withFieldStep(after, step, 'was').n).toBe(false)
    expect(withFieldStep(before, step, 'now')).toEqual(after)
  })

  it('remembers props whole when a shape had none before', () => {
    const before = { n: { id: 'n', x: 0 } }
    const after = { n: { id: 'n', x: 0, props: { content: 'new' } } }
    const step = fieldStep(before, after)
    expect(withFieldStep(after, step, 'was')).toEqual(before)
    expect(withFieldStep(before, step, 'now')).toEqual(after)
  })

  it('leaves a shape that has gone in the meantime gone', () => {
    const before = { n: note() }
    const after = { n: { ...before.n, locked: true } }
    const step = fieldStep(before, after)
    expect(withFieldStep({}, step, 'was')).toEqual({})
    expect(withFieldStep({}, step, 'now')).toEqual({})
  })

  it('remembers whole a shape the change made or removed', () => {
    const before = { n: note() }
    const after = { m: note({ id: 'm' }) }
    const step = fieldStep(before, after)
    expect(withFieldStep(after, step, 'was')).toEqual(before)
    expect(withFieldStep(before, step, 'now')).toEqual(after)
  })

  it('does not change the shapes it was given', () => {
    const before = { n: note() }
    const after = { n: { ...before.n, x: 5 } }
    const step = fieldStep(before, after)
    const frozen = structuredClone(after)
    withFieldStep(after, step, 'was')
    expect(after).toEqual(frozen)
  })

  it('as a pair for an undo list: a made shape that was written in comes back with the writing', () => {
    const before = { n: note() }
    const made = { id: 'doc', type: 'document', props: { content: '' } }
    const after = { ...before, doc: made }
    const { back, on } = fieldStepper(fieldStep(before, after))
    const written = { ...after, doc: { ...made, props: { content: 'an hour of writing' } } }
    const undone = back(written)
    expect(undone).toEqual(before)
    expect(on(undone)).toEqual(written)
    expect(back(on(undone))).toEqual(before)
  })

  it('as a pair for an undo list: nothing to do when there is no step', () => {
    const shapes = { n: note() }
    const { back, on } = fieldStepper(null)
    expect(back(shapes)).toEqual(shapes)
    expect(on(shapes)).toEqual(shapes)
  })
})
