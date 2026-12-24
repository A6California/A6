import { describe, expect, it } from 'vitest'
import {
  OPEN_EM_SIDEBAR_EVENT,
  TOGGLE_EM_SIDEBAR_EVENT,
} from '../src/hooks/useOpenMuseSidebarOnSignal.js'

describe('muse sidebar chrome events', () => {
  it('keeps open and toggle as distinct window events', () => {
    expect(OPEN_EM_SIDEBAR_EVENT).toBe('a6:open-em-sidebar')
    expect(TOGGLE_EM_SIDEBAR_EVENT).toBe('a6:toggle-em-sidebar')
    expect(TOGGLE_EM_SIDEBAR_EVENT).not.toBe(OPEN_EM_SIDEBAR_EVENT)
  })
})
