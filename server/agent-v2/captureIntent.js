/**
 * What the person's words ask capture to do.
 * The model often still requests a fold screenshot. The tool follows these words.
 */

export function asksForPageImages(text) {
  const value = String(text || '').toLowerCase()
  if (!value.trim()) return false
  if (/\bjust the images\b/.test(value)) return true
  if (/\bnot (?:a )?screenshots?\b/.test(value)) return true
  if (/\bimage files\b/.test(value)) return true
  if (/\b(?:only|just) the (?:real )?images\b/.test(value)) return true
  if (/\bpage(?:'s|s)? (?:real )?images\b/.test(value)) return true
  if (/\b(one|a single|1) (key |hero )?(image|photo)\b/.test(value)) return true
  if (/\bkey image\b/.test(value)) return true
  if (/\bhero (photo|image|file)\b/.test(value)) return true
  if (/\bstandalone (file|image|photo)\b/.test(value)) return true
  return false
}

/** assets: the page's file. subject: a crop of the thing. null: leave the model's target. */
export function askedCaptureMode(text) {
  if (asksForPageImages(text)) return 'assets'
  const value = String(text || '').toLowerCase()
  if (/\b(main image|just the main|not the whole page|look closer|closer look)\b/.test(value)) return 'subject'
  return null
}

const COUNT_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 }

/**
 * How many page images to place. A number wins ("one image", "3 photos").
 * A singular image or photo, with no plural, means one. Plural "images" with
 * no number keeps the default cap.
 */
export function askedAssetCount(text) {
  if (!asksForPageImages(text)) return null
  const value = String(text || '').toLowerCase()
  const numbered = /\b(one|a single|two|three|four|five|six|seven|eight|\d+)\s+(?:\w+\s+){0,4}(images?|photos?)\b/.exec(value)
  if (numbered) {
    const raw = numbered[1]
    const count = raw === 'a single' ? 1 : (COUNT_WORDS[raw] || Number(raw))
    if (count >= 1 && count <= 8) return count
  }
  if (/\b(image|photo)\b/.test(value) && !/\b(images|photos)\b/.test(value)) return 1
  return null
}

export function wantsOneImage(text) {
  return askedAssetCount(text) === 1
}

const STORY_ASK = /\b(stories from|story links|top (?:\d+|one|two|three|four|five|six|seven|eight) stories|the top stories|those stories)\b/i

export function asksForStories(text) {
  return STORY_ASK.test(String(text || ''))
}

/** How many story pages to open. Null when they did not ask for stories. */
export function askedStoryCount(text) {
  if (!asksForStories(text)) return null
  const numbered = /\b(?:top\s+)?(one|two|three|four|five|six|seven|eight|\d+)\s+stories\b/i.exec(String(text || ''))
  if (!numbered) return null
  const raw = numbered[1].toLowerCase()
  const count = COUNT_WORDS[raw] || Number(raw)
  return count >= 1 && count <= 8 ? count : null
}
