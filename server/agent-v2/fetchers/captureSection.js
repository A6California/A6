/**
 * Find one named section ("pricing", "footer", "hero") on any site, and keep
 * logos, icons and banners out of the image picks.
 *
 * Split in two so the choice is testable:
 *   - `collectSectionCandidates`, `collectHeroCandidates` run in the page
 *     (Playwright serializes them), so they must not call anything outside
 *     their own body. They measure and mark; they do not choose.
 *   - Everything else is plain Node: synonym matching, scoring, the clip, the
 *     logo filter and the blank check.
 */

import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'

/**
 * Synonym groups. `landmark` names the HTML landmark that is the section
 * itself; `hero` means "the big block at the top"; `words` match heading
 * text, ids, classes and aria-labels.
 */
const SECTION_GROUPS = Object.freeze([
  { key: 'pricing', words: ['pricing', 'plans', 'plan', 'compare plans', 'prices', 'price'], cue: '[$€£¥]\\s?\\d|\\d\\s?[$€£]|/\\s?mo\\b|/\\s?month|per month|per user|per seat' },
  { key: 'hero', words: ['hero', 'banner', 'masthead', 'top'], hero: true },
  { key: 'footer', words: ['footer', 'site footer'], landmark: { tags: ['FOOTER'], roles: ['contentinfo'] } },
  { key: 'nav', words: ['nav', 'navigation', 'menu', 'navbar', 'main menu'], landmark: { tags: ['NAV', 'HEADER'], roles: ['navigation', 'banner'] } },
  { key: 'header', words: ['header', 'site header'], landmark: { tags: ['HEADER'], roles: ['banner'] } },
  { key: 'testimonials', words: ['testimonials', 'testimonial', 'reviews', 'review', 'customers say', 'what our customers', 'loved by'] },
  { key: 'features', words: ['features', 'feature', 'benefits', 'benefit'] },
  { key: 'product grid', words: ['product grid', 'products', 'shop', 'collection', 'collections', 'shop all', 'best sellers', 'bestsellers', 'product list'] },
  { key: 'faq', words: ['faq', 'faqs', 'questions', 'frequently asked'] },
  { key: 'team', words: ['team', 'about', 'our team', 'about us', 'people'] },
])

const SUBJECT_NAMES = new Set(['', 'subject', 'main subject', 'main'])

function cleanName(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40)
}

/** The section name as typed, cleaned; empty or "subject" means the subject crop. */
export function normalizeSectionName(name) {
  const clean = cleanName(name)
  return SUBJECT_NAMES.has(clean) ? '' : clean
}

function groupFor(name) {
  return SECTION_GROUPS.find((group) => group.key === name || group.words.includes(name)) || null
}

/**
 * What to look for: `{ name, key, words, tags, roles, hero }`. An unknown name
 * matches itself and its single words of 4 letters or more.
 */
export function sectionQuery(name) {
  const clean = normalizeSectionName(name)
  const group = groupFor(clean)
  if (group) {
    return {
      name: clean,
      key: group.key,
      words: [...group.words],
      tags: [...(group.landmark?.tags || [])],
      roles: [...(group.landmark?.roles || [])],
      hero: group.hero === true,
      cue: group.cue || '',
    }
  }
  const parts = clean.split(' ').filter((word) => word.length >= 4)
  const words = [...new Set([clean, ...parts])].filter(Boolean)
  return { name: clean, key: clean, words, tags: [], roles: [], hero: false, cue: '' }
}

function escapeRe(word) {
  return word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Text as words: "productGrid", "product-grid" and "Product grid" all read "product grid". */
export function sectionText(value) {
  return String(value || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** The first synonym found as whole words in `text`, or ''. */
export function matchSectionWord(text, words) {
  const blob = ` ${sectionText(text)} `
  if (blob.trim() === '') return ''
  for (const word of words || []) {
    const re = new RegExp(`(^|\\s)${escapeRe(word)}(\\s|$)`)
    if (re.test(blob)) return word
  }
  return ''
}

const VIA_BASE = Object.freeze({ landmark: 100, heading: 60, attr: 45, position: 40 })
const HEADING_LEVEL = Object.freeze({ 1: 4, 2: 10, 3: 6 })
const NOISE_RE = /cookie|consent|gdpr|modal|popup|drawer|cart|newsletter/

/** A question heading is an FAQ entry ("Which plan is right for me?"), not the section itself. */
function questionPenalty(candidate, query) {
  if (candidate.via !== 'heading' || query.key === 'faq') return 0
  return /\?\s*$/.test(String(candidate.text || '')) ? 50 : 0
}

/** Of two matches, the one a reader meets first: within the first screen or two. */
function earlyBonus(candidate, query, view) {
  if (candidate.via === 'landmark' || query.key === 'footer') return 0
  const top = Number(candidate.box?.top) || 0
  const vh = view?.height || 900
  if (top < vh) return 12
  return top < vh * 2 ? 6 : 0
}

/** Content that proves the section: prices for pricing. */
function cueBonus(candidate) {
  return Math.min(Number(candidate.cues) || 0, 6) * 4
}

function headingBonus(candidate, word) {
  const text = sectionText(candidate.text)
  let bonus = HEADING_LEVEL[candidate.level] || 0
  if (text === word) bonus += 15
  else if (text.split(' ').length <= 5) bonus += 8
  return bonus
}

function matchedWord(candidate, query) {
  if (candidate.via === 'landmark') return query.tags.length ? query.key : ''
  if (candidate.via === 'position') return query.hero ? query.key : ''
  return matchSectionWord(candidate.text, query.words)
}

function shapePenalty(box, view) {
  const vw = view?.width || 1440
  const vh = view?.height || 900
  let penalty = 0
  if (!(box?.width > 0) || !(box?.height > 0)) return 1000
  if (box.width < vw * 0.6) penalty += 30
  if (box.height < 60) penalty += 40
  else if (box.height < 140) penalty += 10
  if (box.height > vh * 2.2) penalty += 25
  return penalty
}

/**
 * Score one candidate for a section query. 0 means "not this section".
 * Landmarks beat headings, headings beat id/class words, and a box that is
 * narrow, tiny, inside a menu, or inside a cookie dialog loses points.
 */
export function scoreSectionCandidate(candidate, query, view) {
  if (!candidate || !query) return 0
  const word = matchedWord(candidate, query)
  if (!word) return 0
  if (NOISE_RE.test(sectionText(candidate.attrs))) return 0
  let score = VIA_BASE[candidate.via] || 0
  if (candidate.via === 'heading') score += headingBonus(candidate, word)
  if (candidate.via === 'attr' && candidate.aria) score += 8
  if (candidate.inChrome && !query.tags.length) score -= 40
  score += cueBonus(candidate) + earlyBonus(candidate, query, view) - questionPenalty(candidate, query)
  score -= shapePenalty(candidate.box, view)
  return Math.max(0, score)
}

/** Footers sit last on a page; every other section is the first good match. */
function tieBreak(query) {
  return query.key === 'footer'
    ? (a, b) => b.score - a.score || (b.box?.top || 0) - (a.box?.top || 0)
    : (a, b) => b.score - a.score || (a.box?.top || 0) - (b.box?.top || 0)
}

export const SECTION_MIN_SCORE = 30

/** Best candidate for the query, with `score`, or null when none is good enough. */
export function pickSectionCandidate(candidates, query, view) {
  const scored = (candidates || [])
    .map((candidate) => ({ ...candidate, score: scoreSectionCandidate(candidate, query, view) }))
    .filter((candidate) => candidate.score >= SECTION_MIN_SCORE)
  scored.sort(tieBreak(query))
  return scored[0] || null
}

/**
 * Page clip for a section, in document pixels. Full content width when the
 * section spans most of it, so every site's crop has the same width; height
 * capped at `maxAspect` × width, keeping the top. A short section (a title
 * band above its cards) grows down to `minAspect` × width.
 */
export function sectionClip(box, { width = 1440, pageHeight = Infinity, maxAspect = 1.2, minAspect = 0 } = {}) {
  if (!box || !(box.width > 0) || !(box.height > 0)) return null
  const wide = box.width >= width * 0.6
  const x = wide ? 0 : Math.max(0, Math.round(box.left))
  const w = wide ? width : Math.min(Math.round(box.width), width - x)
  const y = Math.max(0, Math.round(box.top))
  const room = Number.isFinite(pageHeight) ? Math.max(0, Math.round(pageHeight) - y) : Infinity
  const tall = Math.max(Math.round(box.height), Math.round(w * minAspect))
  const h = Math.min(tall, Math.round(w * maxAspect), room)
  if (w < 120 || h < 40) return null
  return { x, y, width: w, height: h }
}

/** "product grid" → "Product grid", the tray label of the crop. */
export function sectionLabel(name) {
  const clean = cleanName(name)
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : 'Section'
}

/**
 * In the page: every element that could be the named section, measured in
 * document pixels and marked `data-a6-sec`. Headings and id/class words are
 * widened to their section: the nearest ancestor that spans most of the
 * content width and is no taller than about two screens.
 * `page.evaluate(collectSectionCandidates, { words, tags, roles, hero, view })`.
 */
export function collectSectionCandidates(arg) {
  const opts = arg || {}
  const doc = document
  const win = window
  const vh = (opts.view && opts.view.height) || win.innerHeight
  const cw = doc.documentElement.clientWidth || win.innerWidth
  const found = []
  const seen = new Set()
  const rectOf = (el) => el.getBoundingClientRect()
  const fits = (rect, minH) => rect.width >= cw * 0.7 && rect.height >= minH && rect.height <= vh * 2
  const containerFor = (el, minH) => {
    let node = el
    let prev = el
    for (let depth = 0; node && node !== doc.body && depth < 12; depth += 1) {
      const rect = rectOf(node)
      if (rect.height > vh * 2) return prev
      if (fits(rect, minH)) return node
      prev = node
      node = node.parentElement
    }
    return el
  }
  const chromeSel = 'nav, footer, [role="navigation"], [role="banner"], [role="contentinfo"], dialog, [aria-modal="true"]'
  // A <header> inside main or a section is a page hero, not the site bar.
  const inChrome = (el) => {
    const header = el.closest('header')
    return Boolean(el.closest(chromeSel)) || Boolean(header && !header.closest('main, article, section'))
  }
  let cueRe = null
  try { cueRe = opts.cue ? new RegExp(opts.cue, 'gi') : null } catch { cueRe = null }
  const cuesIn = (el) => (cueRe ? (String(el.textContent || '').slice(0, 5000).match(cueRe) || []).length : 0)
  const attrsOf = (el) => `${el.id || ''} ${el.getAttribute('class') || ''} ${el.getAttribute('aria-label') || ''}`.slice(0, 300)
  const push = (via, el, container, extra) => {
    if (!container || seen.has(container) || found.length >= 120) return
    const rect = rectOf(container)
    if (rect.width < 1 || rect.height < 1) return
    seen.add(container)
    const index = found.length
    container.setAttribute('data-a6-sec', String(index))
    found.push({
      index,
      via,
      tag: container.tagName,
      attrs: attrsOf(container),
      inChrome: via !== 'landmark' && inChrome(el),
      cues: cuesIn(container),
      box: { top: rect.top + win.scrollY, left: rect.left + win.scrollX, width: rect.width, height: rect.height },
      ...extra,
    })
  }
  const words = (opts.words || []).map((word) => String(word).toLowerCase())
  const tokens = words.flatMap((word) => word.split(' ')).filter((word) => word.length >= 3)
  const hit = (value) => tokens.some((token) => String(value || '').toLowerCase().includes(token))
  const landmarks = () => {
    const tags = new Set(opts.tags || [])
    const roles = new Set(opts.roles || [])
    for (const el of doc.querySelectorAll('footer, nav, header, [role]')) {
      const role = String(el.getAttribute('role') || '').toLowerCase()
      if (!tags.has(el.tagName) && !roles.has(role)) continue
      push('landmark', el, containerFor(el, 40), { text: el.tagName.toLowerCase() })
    }
  }
  const headings = () => {
    for (const el of [...doc.querySelectorAll('h1, h2, h3')].slice(0, 200)) {
      const text = String(el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120)
      if (!text || !hit(text)) continue
      push('heading', el, containerFor(el, Math.max(200, rectOf(el).height * 2)), { text, level: Number(el.tagName.slice(1)) })
    }
  }
  const attributes = () => {
    for (const el of [...doc.querySelectorAll('section, article, div, aside, ul, [aria-label]')].slice(0, 3000)) {
      if (!hit(attrsOf(el))) continue
      push('attr', el, containerFor(el, 160), { text: attrsOf(el), aria: Boolean(el.getAttribute('aria-label')) })
    }
  }
  const hero = () => {
    const probe = doc.elementFromPoint(cw / 2, Math.min(vh * 0.45, 420))
    if (probe) push('position', probe, containerFor(probe, vh * 0.35), { text: 'hero' })
  }
  landmarks()
  headings()
  attributes()
  if (opts.hero) hero()
  return found
}

/** Logo, icon and badge words in an image's address or class. */
const LOGO_RE = /(?:^|[^a-z0-9])(logos?|icons?|badges?|sprites?|avatars?|payments?|flags?|wordmarks?|favicons?|emblems?)(?:[^a-z0-9]|$)/
/** In alt text "banner" counts too. A class or file name "banner" is often a shop's hero photo. */
const ALT_LOGO_RE = /(?:^|[^a-z0-9])(logos?|icons?|badges?|banners?|avatars?|payments?|flags?|wordmarks?)(?:[^a-z0-9]|$)/

/** Alt text names a logo only when it is short: "Acme logo", not "shoe with the logo on the tongue". */
function altSaysLogo(alt) {
  const text = String(alt || '').toLowerCase().trim()
  return Boolean(text) && text.split(/\s+/).length <= 5 && ALT_LOGO_RE.test(text)
}

function isStrip(w, h) {
  return w > 0 && h > 0 && (w / h > 3 || w / h < 1 / 3)
}

/**
 * A banner or rule by shape. When the file's own size is known it decides:
 * a 72x96 photo cropped into a wide 1100x360 tile is a photo, not a banner.
 */
function stripShaped(item) {
  const nw = Number(item.naturalWidth) || 0
  const nh = Number(item.naturalHeight) || 0
  if (nw > 0 && nh > 0) return isStrip(nw, nh)
  return isStrip(Number(item.width) || 0, Number(item.height) || 0)
}

/**
 * True when an image candidate looks like a logo, wordmark, icon or banner:
 * svg, a strip wider than 3:1 or taller than 1:3, or a logo word in its
 * address path, class, or short alt. `{ src|url, alt, cls, width, height }`.
 */
export function looksLikeLogoImage(item) {
  if (!item) return true
  const src = String(item.src || item.url || '').toLowerCase()
  if (/\.svg(\?|#|$)/.test(src) || /^data:image\/svg/.test(src)) return true
  if (stripShaped(item)) return true
  const path = src.replace(/^https?:\/\/[^/]+/, '')
  return LOGO_RE.test(path) || LOGO_RE.test(String(item.cls || '').toLowerCase()) || altSaysLogo(item.alt)
}

/**
 * Order image candidates the way a designer would pick the main image: no
 * logos or banners, then the largest, with a lift for images inside
 * main/article and for images centred above the fold.
 */
export function rankImageCandidates(items, view = { width: 1440, height: 900 }) {
  const vw = view.width || 1440
  const vh = view.height || 900
  const score = (item) => {
    let value = Number(item.area) || (Number(item.width) || 0) * (Number(item.height) || 0)
    if (item.inMain) value *= 1.5
    const top = Number(item.top) || 0
    const centre = (Number(item.left) || 0) + (Number(item.width) || 0) / 2
    if (top < vh && Math.abs(centre - vw / 2) < vw * 0.3) value *= 1.3
    return value
  }
  return (items || [])
    .filter((item) => !looksLikeLogoImage(item))
    .map((item) => ({ item, value: score(item) }))
    .sort((a, b) => b.value - a.value)
    .map(({ item }) => item)
}

/**
 * In the page: every <img> with its box, natural width, alt, class and
 * whether it sits in main/article. `page.evaluate(collectHeroCandidates)`.
 */
export function collectHeroCandidates() {
  return [...document.images].slice(0, 400).map((img) => {
    const rect = img.getBoundingClientRect()
    return {
      src: img.currentSrc || img.src || '',
      naturalWidth: img.naturalWidth || 0,
      area: Math.max(0, rect.width) * Math.max(0, rect.height),
      width: rect.width,
      height: rect.height,
      top: rect.top + window.scrollY,
      left: rect.left,
      alt: img.getAttribute('alt') || '',
      cls: `${img.getAttribute('class') || ''} ${img.parentElement?.getAttribute('class') || ''}`.slice(0, 200),
      inMain: Boolean(img.closest('main, article, [role="main"]')),
    }
  })
}

const lumAt = (data, i) => (data[i] * 3 + data[i + 1] * 6 + data[i + 2]) / 10

/** Share of sampled pixels that differ from the median brightness by more than `tolerance`. */
function inkShareOf({ width, height, data }, step, tolerance) {
  const lum = []
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) lum.push(lumAt(data, (y * width + x) * 4))
  }
  const sorted = lum.slice().sort((a, b) => a - b)
  const median = sorted[Math.floor(sorted.length / 2)]
  return lum.filter((value) => Math.abs(value - median) > tolerance).length / lum.length
}

/**
 * Rows (every `step`th, read at full width) with at least `minEdges` sharp
 * brightness steps: a line of text or a logo has many, a spinner a few.
 */
function detailRows({ width, height, data }, step, { jump = 40, minEdges = 12 } = {}) {
  let rows = 0
  for (let y = 0; y < height; y += step) {
    let edges = 0
    let prev = lumAt(data, y * width * 4)
    for (let x = 1; x < width; x += 1) {
      const value = lumAt(data, (y * width + x) * 4)
      if (Math.abs(value - prev) > jump) edges += 1
      prev = value
    }
    if (edges >= minEdges) rows += 1
  }
  return rows
}

/**
 * True when an RGBA frame is near-uniform: fewer than `inkShare` of sampled
 * pixels differ from the median brightness by more than `tolerance`, and
 * fewer than `minDetailRows` sampled rows carry fine detail. A black or white
 * frame with a small spinner reads as blank; a white page with one line of
 * thin text and a logo does not.
 */
export function isNearBlank(image, { step = 6, tolerance = 14, inkShare = 0.004, minDetailRows = 2 } = {}) {
  const { width, height, data } = image || {}
  if (!(width > 0) || !(height > 0) || !data?.length) return true
  if (inkShareOf(image, step, tolerance) >= inkShare) return false
  return detailRows(image, step) < minDetailRows
}

function decodeFrame(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpeg.decode(bytes, { useTArray: true, maxMemoryUsageInMB: 256 })
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return PNG.sync.read(bytes)
  return null
}

/** Blank check on JPEG or PNG screenshot bytes. Unreadable bytes are not called blank. */
export function looksBlankShot(bytes) {
  if (!bytes?.length) return false
  try {
    const image = decodeFrame(Buffer.from(bytes))
    return image ? isNearBlank(image) : false
  } catch {
    return false
  }
}

/** In the page: the marked section's box in document pixels, the content width and page height. */
export function measureSectionBox(index) {
  const el = document.querySelector(`[data-a6-sec="${index}"]`)
  if (!el) return null
  const rect = el.getBoundingClientRect()
  const root = document.documentElement
  return {
    box: { top: rect.top + window.scrollY, left: rect.left + window.scrollX, width: rect.width, height: rect.height },
    width: root.clientWidth || window.innerWidth,
    pageHeight: Math.max(root.scrollHeight || 0, document.body?.scrollHeight || 0),
    scrollY: window.scrollY,
  }
}

/** In the page: scroll the marked section to the top of the window (nav and header stay at 0). */
export function scrollSectionIntoView(index) {
  const el = document.querySelector(`[data-a6-sec="${index}"]`)
  if (!el) return false
  el.scrollIntoView({ block: 'start', inline: 'nearest' })
  return true
}

/**
 * In the page: the top (document pixels) of the nearest h1–h3 that ends just
 * above the marked section, within `maxGap`, or null. A matched block is
 * often the cards under the section's title; the crop starts at the title.
 */
export function headingTopAbove({ index, maxGap = 320 } = {}) {
  const el = document.querySelector(`[data-a6-sec="${index}"]`)
  if (!el) return null
  const top = el.getBoundingClientRect().top + window.scrollY
  let best = null
  for (const heading of [...document.querySelectorAll('h1, h2, h3')].slice(0, 300)) {
    if (el.contains(heading)) continue
    const rect = heading.getBoundingClientRect()
    const bottom = rect.bottom + window.scrollY
    if (rect.height < 1 || bottom > top + 4 || bottom < top - maxGap) continue
    if (best === null || bottom > best.bottom) best = { top: rect.top + window.scrollY, bottom }
  }
  return best ? best.top : null
}

/**
 * The section box grown up to a title just above it (`headingTop`, from
 * headingTopAbove), so a crop never starts mid-table. Unchanged without one.
 */
export function alignBoxToHeading(box, headingTop, { maxGap = 320, pad = 24 } = {}) {
  if (!box || !Number.isFinite(headingTop)) return box
  const top = Math.max(0, headingTop - pad)
  if (top >= box.top || box.top - top > maxGap + pad) return box
  return { ...box, top, height: box.height + (box.top - top) }
}

/**
 * In the page: sticky layers inside the marked section (a table's header
 * row, a plan bar) become static, so none sits over the first rows in the
 * shot. Returns how many were changed.
 */
export function unstickWithin(index) {
  const el = document.querySelector(`[data-a6-sec="${index}"]`)
  if (!el) return 0
  let changed = 0
  for (const node of [el, ...el.querySelectorAll('*')].slice(0, 4000)) {
    if (getComputedStyle(node).position !== 'sticky') continue
    node.style.setProperty('position', 'static', 'important')
    changed += 1
  }
  return changed
}

/**
 * Screenshot options for a section clip in document pixels: a window clip
 * when it fits the scrolled window, else a full-page clip.
 */
export function sectionShotOptions(clip, { scrollY = 0, viewportHeight = 900, quality = 80 } = {}) {
  if (!clip) return null
  const top = clip.y - scrollY
  if (top >= 0 && top + clip.height <= viewportHeight) {
    return { type: 'jpeg', quality, clip: { ...clip, y: top } }
  }
  return { type: 'jpeg', quality, fullPage: true, clip }
}
