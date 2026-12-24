import { describe, it, expect } from 'vitest'
import { edgePath } from './mindEdgeGeometry.js'

const parent = { x: 0, y: 0, w: 100, h: 40 }
const childRight = { x: 196, y: 0, w: 80, h: 40 }
const childDown = { x: 0, y: 136, w: 80, h: 40 }
const childUp = { x: 0, y: -136, w: 80, h: 40 }

describe('edgePath', () => {
  it('leaves the parent on the right for a Map', () => {
    const d = edgePath(parent, childRight, 'right')
    expect(d.startsWith('M 100 20')).toBe(true)
    expect(d).toContain('196 20')
  })

  it('leaves the parent on the bottom for a Tree', () => {
    const d = edgePath(parent, childDown, 'down')
    expect(d.startsWith('M 50 40')).toBe(true)
    expect(d).toContain('40 136')
  })

  it('leaves the parent on the top for Roots', () => {
    const d = edgePath(parent, childUp, 'up')
    expect(d.startsWith('M 50 0')).toBe(true)
    expect(d).toContain('40 -96')
  })
})
