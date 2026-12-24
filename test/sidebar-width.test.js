import { describe, expect, it } from 'vitest'
import {
  clampSidebarWidth,
  readSidebarWidth,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
} from '../src/lib/sidebar-width.js'

describe('sidebar width', () => {
  it('clamps to the drag range', () => {
    expect(clampSidebarWidth(40)).toBe(SIDEBAR_MIN_WIDTH)
    expect(clampSidebarWidth(900)).toBe(SIDEBAR_MAX_WIDTH)
    expect(clampSidebarWidth(260)).toBe(260)
    expect(clampSidebarWidth('nope')).toBe(SIDEBAR_DEFAULT_WIDTH)
    expect(clampSidebarWidth(0)).toBe(SIDEBAR_DEFAULT_WIDTH)
    expect(clampSidebarWidth(null)).toBe(SIDEBAR_DEFAULT_WIDTH)
  })

  it('uses the default when nothing is stored', () => {
    expect(readSidebarWidth({ getItem: () => null })).toBe(SIDEBAR_DEFAULT_WIDTH)
    expect(readSidebarWidth({ getItem: () => '' })).toBe(SIDEBAR_DEFAULT_WIDTH)
    expect(readSidebarWidth({ getItem: () => '280' })).toBe(280)
  })
})
