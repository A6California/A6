import { describe, expect, it } from 'vitest'
import { DEFAULT_HOME_TITLE, displayHomeTitle, needsDefaultHomeTitle } from '../src/lib/home-board.js'

describe('home board title', () => {
  it('treats empty and Home as the default name', () => {
    expect(needsDefaultHomeTitle(null)).toBe(true)
    expect(needsDefaultHomeTitle('Home')).toBe(true)
    expect(needsDefaultHomeTitle('home')).toBe(true)
    expect(needsDefaultHomeTitle(DEFAULT_HOME_TITLE)).toBe(true)
    expect(displayHomeTitle('Home')).toBe('Home')
    expect(displayHomeTitle('A6 Thinking Partner')).toBe('Home')
    expect(displayHomeTitle('Studio')).toBe('Studio')
  })
})
