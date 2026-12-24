import { describe, expect, it } from 'vitest'
import {
  ASPECT_LOCKED_GEOS,
  defaultPrimitiveSize,
  normalizePrimitiveGeo,
  pillRadiusFor,
} from './primitiveGeo.js'

describe('normalizePrimitiveGeo', () => {
  it('maps lozenge/capsule/stadium to pill', () => {
    expect(normalizePrimitiveGeo('lozenge')).toEqual({ geo: 'pill', borderRadius: 0 })
    expect(normalizePrimitiveGeo('capsule')).toEqual({ geo: 'pill', borderRadius: 0 })
    expect(normalizePrimitiveGeo('stadium')).toEqual({ geo: 'pill', borderRadius: 0 })
  })

  it('maps rounded-rect to a 12px rectangle', () => {
    expect(normalizePrimitiveGeo('rounded-rect')).toEqual({ geo: 'rectangle', borderRadius: 12 })
    expect(normalizePrimitiveGeo('rectangle-round')).toEqual({ geo: 'rectangle', borderRadius: 12 })
  })
})

describe('pillRadiusFor', () => {
  it('uses half the shorter side so both orientations stay a capsule', () => {
    expect(pillRadiusFor(160, 64, 0)).toBe(32)
    expect(pillRadiusFor(64, 160, 0)).toBe(32)
    expect(pillRadiusFor(80, 80, 0)).toBe(40)
  })

  it('insets by stroke width', () => {
    expect(pillRadiusFor(160, 64, 4)).toBe(30)
  })
})

describe('defaultPrimitiveSize', () => {
  it('gives pills a wide capsule and icons a locked square', () => {
    expect(defaultPrimitiveSize('pill')).toEqual({ w: 160, h: 48 })
    expect(defaultPrimitiveSize('rectangle')).toEqual({ w: 160, h: 80 })
    expect(defaultPrimitiveSize('ellipse')).toEqual({ w: 120, h: 120 })
    expect(defaultPrimitiveSize('icon')).toEqual({ w: 80, h: 80 })
    expect(ASPECT_LOCKED_GEOS.has('icon')).toBe(true)
    expect(ASPECT_LOCKED_GEOS.has('pill')).toBe(false)
  })
})
