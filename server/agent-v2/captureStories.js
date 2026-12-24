/**
 * Story hrefs from the last capture on a board.
 *
 * Chat history keeps Em's reply, not the tool result. A follow-up like
 * "capture the top two stories" would otherwise invent slugs from the titles.
 */

import { askedStoryCount, asksForStories } from './captureIntent.js'

const remembered = new Map()

function hrefKey(url) {
  try {
    const parsed = new URL(String(url || ''))
    const path = parsed.pathname.replace(/\/+$/, '') || '/'
    return `${parsed.origin}${path}`.toLowerCase()
  } catch {
    return ''
  }
}

export function rememberCaptureStories(surfaceId, stories) {
  const id = String(surfaceId || '').trim()
  if (!id) return []
  const clean = (Array.isArray(stories) ? stories : [])
    .map((item) => ({
      text: String(item?.text || '').replace(/\s+/g, ' ').trim().slice(0, 160),
      href: String(item?.href || '').trim(),
    }))
    .filter((item) => hrefKey(item.href))
    .slice(0, 8)
  if (!clean.length) return []
  remembered.set(id, clean)
  return clean
}

export function recallCaptureStories(surfaceId) {
  return remembered.get(String(surfaceId || '').trim()) || []
}

export function clearCaptureStories(surfaceId) {
  if (surfaceId) remembered.delete(String(surfaceId))
  else remembered.clear()
}

/** Model-facing note. Empty when this turn is not a story follow-up. */
export function storyFollowUpNote(userText, stories) {
  if (!asksForStories(userText)) return ''
  const list = (Array.isArray(stories) ? stories : []).filter((item) => item?.href)
  if (!list.length) return ''
  const count = askedStoryCount(userText) || list.length
  const lines = list.slice(0, count).map((item, index) => {
    const title = item.text ? `${item.text} — ` : ''
    return `${index + 1}. ${title}${item.href}`
  })
  return `Story links from the last capture on this board. Call capture_page with these hrefs. Do not search and do not invent a URL.\n${lines.join('\n')}`
}

/**
 * Use the remembered article hrefs when the model guessed or searched.
 * A URL written in the person's own message is left alone.
 */
export function resolveStoryUrls(userText, requested, stories) {
  const count = askedStoryCount(userText)
  const urls = (Array.isArray(requested) ? requested : []).map((url) => String(url || '').trim()).filter(Boolean)
  if (!count) return { urls, substituted: false }
  const known = (Array.isArray(stories) ? stories : []).map((item) => item?.href).filter((href) => hrefKey(href))
  const capped = urls.slice(0, count)
  if (!known.length) return { urls: capped, substituted: false }
  if (/https?:\/\//i.test(String(userText || ''))) return { urls: capped, substituted: false }
  const knownKeys = new Set(known.map(hrefKey))
  const allKnown = capped.length > 0 && capped.every((url) => knownKeys.has(hrefKey(url)))
  if (allKnown) return { urls: capped, substituted: false }
  return { urls: known.slice(0, count), substituted: true }
}
