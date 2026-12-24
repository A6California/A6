import { describe, it, expect } from 'vitest'
import {
  parseDirection,
  normalizeDirection,
  isVerticalDirection,
  navKeysForDirection,
  childSpawnPoint,
} from './direction.js'

describe('parseDirection', () => {
  it('accepts right / map and up / roots, not tree', () => {
    expect(parseDirection('right')).toBe('right')
    expect(parseDirection('Map')).toBe('right')
    expect(parseDirection('down')).toBe('down')
    expect(parseDirection('up')).toBe('up')
    expect(parseDirection('roots')).toBe('up')
    expect(parseDirection('tree')).toBeNull()
    expect(parseDirection('diagonal')).toBeNull()
  })

  it('normalizeDirection defaults unknown to right', () => {
    expect(normalizeDirection(undefined)).toBe('right')
    expect(normalizeDirection('tree')).toBe('right')
  })
})

describe('navKeysForDirection', () => {
  it('keeps Map arrows as siblings on the vertical and depth on the horizontal', () => {
    expect(navKeysForDirection('right')).toEqual({
      siblingPrev: 'ArrowUp',
      siblingNext: 'ArrowDown',
      into: 'ArrowRight',
      out: 'ArrowLeft',
    })
  })

  it('swaps axes for Tree and Roots', () => {
    expect(navKeysForDirection('down').into).toBe('ArrowDown')
    expect(navKeysForDirection('down').out).toBe('ArrowUp')
    expect(navKeysForDirection('up').into).toBe('ArrowUp')
    expect(navKeysForDirection('up').out).toBe('ArrowDown')
    expect(navKeysForDirection('down').siblingNext).toBe('ArrowRight')
  })
})

describe('childSpawnPoint', () => {
  const parent = { x: 10, y: 20, w: 100, h: 40 }

  it('spawns to the right, below, or above', () => {
    expect(childSpawnPoint(parent, 'right')).toEqual({ x: 190, y: 20 })
    expect(childSpawnPoint(parent, 'down')).toEqual({ x: 10, y: 140 })
    expect(childSpawnPoint(parent, 'up', { h: 44 })).toEqual({ x: 10, y: 20 - 44 - 80 })
  })

  it('isVerticalDirection', () => {
    expect(isVerticalDirection('down')).toBe(true)
    expect(isVerticalDirection('up')).toBe(true)
    expect(isVerticalDirection('right')).toBe(false)
  })
})
