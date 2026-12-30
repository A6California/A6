import { describe, expect, it } from 'vitest'
import { pillPosition } from '../src/components/EmSelectionActions.jsx'

const bounds = { top: 50, left: 1080, right: 1440, bottom: 800 }
const pill = { width: 180, height: 34 }

describe('the picked-text pill', () => {
  it('sits above the first picked line', () => {
    const rects = [{ top: 300, bottom: 320, left: 1200 }, { top: 325, bottom: 345, left: 1097 }]
    expect(pillPosition({ rects, pill, bounds })).toEqual({ top: 258, left: 1200 })
  })

  it('stays inside the panel on the right', () => {
    const rects = [{ top: 300, bottom: 320, left: 1400 }]
    expect(pillPosition({ rects, pill, bounds }).left).toBe(1440 - 180 - 8)
  })

  it('goes below the last line when there is no room above', () => {
    const rects = [{ top: 60, bottom: 80, left: 1100 }, { top: 85, bottom: 105, left: 1097 }]
    expect(pillPosition({ rects, pill, bounds }).top).toBe(113)
  })
})
