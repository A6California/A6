import { describe, expect, it } from 'vitest'
import { askedAssetCount, askedStoryCount, asksForStories, wantsOneImage } from './captureIntent.js'

describe('askedAssetCount', () => {
  it('treats a singular image request as one file', () => {
    expect(askedAssetCount('capture (download) foldable image from https://www.apple.com, not screenshots')).toBe(1)
    expect(askedAssetCount('capture one key image from https://www.apple.com, not screenshots')).toBe(1)
    expect(wantsOneImage('just the main image')).toBe(false)
    expect(askedAssetCount('just the images from https://example.com, not screenshots')).toBeNull()
    expect(askedAssetCount('capture 3 images from the page, not screenshots')).toBe(3)
  })

  it('hears a follow-up for the top stories', () => {
    expect(asksForStories('capture the top two stories')).toBe(true)
    expect(askedStoryCount('capture the top two stories')).toBe(2)
    expect(askedStoryCount('capture the top 2 stories')).toBe(2)
    expect(asksForStories('capture the homepage https://www.design-milk.com')).toBe(false)
    expect(askedStoryCount('capture the homepage https://www.design-milk.com')).toBeNull()
  })
})
