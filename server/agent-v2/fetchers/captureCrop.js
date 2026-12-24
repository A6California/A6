/**
 * Crop a capture to the subject, a CSS selector, or the sections below the fold.
 *
 * The fold screenshot is taken first and stays the fallback. These helpers run
 * in two places: unit tests pass a document, and Playwright serializes
 * `planCropInDocument`, `measureChromeBoxes`, and `collectPageLinks` into the
 * page. Those three must not call anything outside their own body.
 */

import { normalizeSectionName } from './captureSection.js'

/**
 * `{ mode: 'section', name }` for a named section ("pricing", "footer").
 * No name, or "subject", is the subject crop.
 */
function sectionTarget(name) {
  const clean = normalizeSectionName(name)
  return clean ? { mode: 'section', name: clean } : { mode: 'subject' }
}

/**
 * Capture target from tool words. `section` is the section name for mode
 * 'section' (also read from `target.name` when target is an object).
 */
export function normalizeCaptureTarget(target, selector, section) {
  if (target && typeof target === 'object') return normalizeCaptureTarget(target.mode, selector, target.name)
  const sel = typeof selector === 'string' ? selector.trim() : ''
  if (sel) {
    if (sel.length > 200 || /[{}<>]|javascript:|expression\s*\(/i.test(sel)) {
      return { mode: 'fold', rejected: 'selector' }
    }
    return { mode: 'selector', selector: sel }
  }
  const mode = typeof target === 'string' ? target.trim().toLowerCase() : ''
  if (mode === 'subject' || mode === 'below' || mode === 'closer' || mode === 'assets') return { mode }
  if (mode === 'section') return sectionTarget(section)
  return { mode: 'fold' }
}

/** True when a box is there and has a width and a height above zero. */
function hasSize(box) {
  return Boolean(box) && box.width > 0 && box.height > 0
}

/**
 * Move the top or bottom edge of `edges` inward past one bar that sits on that
 * edge. Bars that do not overlap the box sideways are left alone.
 */
function trimEdgesPastBar(edges, chrome) {
  const cBottom = chrome.top + chrome.height
  const cRight = chrome.left + chrome.width
  const overlapsX = chrome.left < edges.right - 8 && cRight > edges.left + 8
  if (!overlapsX) return
  if (chrome.top <= edges.top + 12 && cBottom > edges.top + 4 && cBottom < edges.bottom - 48) {
    edges.top = Math.max(edges.top, cBottom)
  }
  if (cBottom >= edges.bottom - 12 && chrome.top < edges.bottom - 4 && chrome.top > edges.top + 48) {
    edges.bottom = Math.min(edges.bottom, chrome.top)
  }
}

/** Cut a viewport box so a bar along its top or bottom edge is left out. */
export function shrinkPastChrome(box, chromeBoxes) {
  if (!hasSize(box)) return null
  const edges = {
    top: box.top,
    bottom: box.top + box.height,
    left: box.left,
    right: box.left + box.width,
  }
  for (const chrome of chromeBoxes || []) {
    if (!hasSize(chrome)) continue
    trimEdgesPastBar(edges, chrome)
  }
  const { top, bottom, left, right } = edges
  const height = bottom - top
  const width = right - left
  if (height < 80 || width < 80) {
    return { top: box.top, left: box.left, width: box.width, height: box.height }
  }
  return { top, left, width, height }
}

/**
 * A wide element becomes a tall window on the subject, so the shot is not
 * another browser frame. Already-tall boxes stay as they are.
 */
export function portraitClip(box, viewport = { width: 1440, height: 900 }) {
  if (!box || !(box.width > 0) || !(box.height > 0)) return box
  const vw = viewport.width || 1440
  const vh = viewport.height || 900
  const wide = box.width > box.height * 1.15 && box.width > vw * 0.55
  if (!wide) return box
  const height = Math.max(160, Math.min(box.height, Math.round(vh * 0.85)))
  const width = Math.max(120, Math.min(box.width, Math.round(height * 0.75)))
  const left = box.left + Math.max(0, (box.width - width) / 2)
  const top = box.top + Math.max(0, (box.height - height) / 2)
  return { top, left, width, height }
}

/** Viewport clip for `page.screenshot`. Null when the box is too small to keep. */
export function clipViewportBox(box, viewport = { width: 1440, height: 900 }) {
  if (!box) return null
  const vw = viewport.width || 1440
  const vh = viewport.height || 900
  let x = Math.round(box.left)
  let y = Math.round(box.top)
  let width = Math.round(box.width)
  let height = Math.round(box.height)
  if (x < 0) {
    width += x
    x = 0
  }
  if (y < 0) {
    height += y
    y = 0
  }
  if (x + width > vw) width = vw - x
  if (y + height > vh) height = vh - y
  if (width < 40 || height < 40) return null
  return { x, y, width, height }
}

/**
 * Mark the element to crop and the chrome to hide.
 * `page.evaluate` calls this with `{ mode, selector, view }`.
 * Tests call it with `(document, view, { mode, selector })`.
 */
export function planCropInDocument(rootOrArg, maybeView, maybeTarget) {
  // Every helper lives inside this body: page.evaluate sends only its source text to the page.
  // Tests pass (document, view, target); page.evaluate passes { mode, selector, view }.
  const readCall = () => {
    const isDoc = rootOrArg && rootOrArg.nodeType === 9
    const doc = isDoc ? rootOrArg : document
    const win = doc.defaultView || (typeof window !== 'undefined' ? window : null)
    const view = isDoc ? (maybeView || {}) : (rootOrArg?.view || {})
    const target = isDoc
      ? (maybeTarget || { mode: 'fold' })
      : { mode: rootOrArg?.mode || 'fold', selector: rootOrArg?.selector || '' }
    return { doc, win, view, target }
  }
  const { doc, win, view, target } = readCall()
  const viewSize = () => ({ vw: view.width || win?.innerWidth || 1440, vh: view.height || win?.innerHeight || 900 })
  const { vw, vh } = viewSize()
  const mode = target.mode || 'fold'
  if (mode === 'fold') return { hideIds: [], shots: [], fallback: 'fold' }

  const chromeTags = new Set(['HEADER', 'NAV', 'FOOTER'])
  const chromeRoles = new Set(['banner', 'navigation', 'contentinfo'])
  const promoRe = /cookie|consent|gdpr|newsletter|subscribe|sign up|accept all|promo|advert/i
  const textOf = (el) => String(el?.textContent || '').replace(/\s+/g, ' ').trim()
  const isChrome = (el) => {
    if (!el || el.nodeType !== 1) return false
    if (chromeTags.has(el.tagName)) return true
    return chromeRoles.has(String(el.getAttribute?.('role') || '').toLowerCase())
  }
  const insideChrome = (el) => {
    let node = el
    while (node && node.nodeType === 1) {
      if (isChrome(node)) return true
      node = node.parentElement
    }
    return false
  }
  const isPromo = (el) => {
    const text = textOf(el)
    if (text.length > 220) return false
    const blob = `${el.id || ''} ${el.getAttribute?.('class') || ''} ${text.slice(0, 180)}`
    return promoRe.test(blob)
  }
  const rectOf = (el) => {
    const rect = el.getBoundingClientRect?.()
    if (!rect || rect.width < 1 || rect.height < 1) return null
    return { width: rect.width, height: rect.height, top: rect.top, left: rect.left }
  }

  // Fixed or sticky chrome and pop-ups, marked so the shot can hide them.
  const hidable = (el) => {
    const position = win?.getComputedStyle?.(el)?.position
    if (position !== 'fixed' && position !== 'sticky') return false
    if (!isChrome(el) && !isPromo(el)) return false
    const box = rectOf(el)
    return Boolean(box && box.width >= 8 && box.height >= 8)
  }
  const markChrome = () => {
    const ids = []
    const nodes = doc.body ? [...doc.body.querySelectorAll('*')] : []
    for (const el of nodes) {
      if (!hidable(el)) continue
      const id = el.getAttribute('data-a6-overlay') || `a6-crop-hide-${ids.length}`
      el.setAttribute('data-a6-overlay', id)
      el.setAttribute('data-a6-crop-chrome', '')
      ids.push(id)
    }
    return ids
  }
  const hideIds = markChrome()

  const shots = []
  const mark = (el, kind, section) => {
    if (!el) return
    const id = `crop-${shots.length + 1}`
    el.setAttribute('data-a6-crop', id)
    shots.push({ id, kind, section })
  }

  const planSelector = () => {
    let el = null
    try {
      el = doc.querySelector(target.selector)
    } catch {
      el = null
    }
    const box = el ? rectOf(el) : null
    if (!el || !box || box.width < 40 || box.height < 40) {
      return { hideIds, shots: [], fallback: 'selector' }
    }
    mark(el, 'selector', 'Subject')
    return { hideIds, shots, fallback: null }
  }
  if (mode === 'selector') return planSelector()

  // Figures and images big enough to be the subject, outside the chrome.
  const pageArea = vw * vh
  const findCandidates = () => {
    const seen = new Set()
    const candidates = []
    const pushCandidate = (el, kind) => {
      if (!el || seen.has(el) || insideChrome(el)) return
      const box = rectOf(el)
      if (!box || box.width < 96 || box.height < 96) return
      if (box.width * box.height > pageArea * 0.92) return
      seen.add(el)
      candidates.push({ el, kind, area: box.width * box.height, box })
    }
    for (const figure of doc.querySelectorAll('figure')) {
      const img = figure.querySelector('img')
      const imgBox = img ? rectOf(img) : null
      if (!imgBox || imgBox.width < 96 || imgBox.height < 96) continue
      pushCandidate(figure, 'figure')
      if (img) seen.add(img)
    }
    for (const img of doc.querySelectorAll('img')) pushCandidate(img, 'image')
    return candidates
  }
  // The largest tiles (or anything, when no tile fits), up to three for subject and closer.
  const pickSubjects = (candidates) => {
    const tiles = candidates.filter((item) => item.area < pageArea * 0.62 && item.box.width < vw * 0.85)
    const usable = (tiles.length ? tiles : candidates).slice().sort((a, b) => b.area - a.area)
    const take = mode === 'closer' || mode === 'subject' ? Math.min(3, usable.length) : 0
    const picks = usable.slice(0, take)
    picks.forEach((item, index) => {
      const section = index === 0 ? 'Subject' : 'Detail'
      mark(item.el, index === 0 ? 'subject' : 'detail', section)
      const shot = shots[shots.length - 1]
      if (shot && item.box.width > item.box.height * 1.15) shot.zoom = 'portrait'
    })
    return picks
  }
  const picks = pickSubjects(findCandidates())
  const subject = picks.length ? picks[0].el : null

  // Sections and articles below the fold, top first, apart from the subject.
  const belowBlock = (el) => {
    if (insideChrome(el)) return null
    if (subject && (el === subject || el.contains(subject) || subject.contains(el))) return null
    const box = rectOf(el)
    if (!box || box.top < vh - 8 || box.width < 200 || box.height < 140) return null
    return { el, top: box.top }
  }
  const markBelow = (cap) => {
    const blocks = []
    for (const el of doc.querySelectorAll('section, article')) {
      const block = belowBlock(el)
      if (block) blocks.push(block)
    }
    blocks.sort((a, b) => a.top - b.top)
    for (const block of blocks.slice(0, cap)) mark(block.el, 'section', 'Below the fold')
  }
  // Three for "below"; one for "subject" when only one picture was found.
  const belowCap = () => {
    if (mode === 'below') return 3
    return mode === 'subject' && picks.length < 2 ? 1 : 0
  }
  const cap = belowCap()
  if (cap > 0) markBelow(cap)

  return { hideIds, shots, fallback: shots.length ? null : 'fold' }
}

/** Viewport boxes for chrome marked by `planCropInDocument`, after scrolling. */
export function measureChromeBoxes(root) {
  const doc = root && root.nodeType === 9 ? root : document
  const found = []
  for (const el of doc.querySelectorAll('[data-a6-crop-chrome]')) {
    const rect = el.getBoundingClientRect?.()
    if (!rect || rect.width < 1 || rect.height < 1) continue
    found.push({ top: rect.top, left: rect.left, width: rect.width, height: rect.height })
  }
  return found
}

/** Absolute http(s) links on the page. Hashes are dropped. Capped at 24. */
export function collectPageLinks(root) {
  const doc = root && root.nodeType === 9 ? root : document
  const links = []
  const seen = new Set()
  for (const anchor of doc.querySelectorAll('a[href]')) {
    let href = ''
    try {
      href = new URL(anchor.getAttribute('href'), doc.baseURI || undefined).href
    } catch {
      continue
    }
    if (!/^https?:/i.test(href)) continue
    const clean = href.split('#')[0]
    if (seen.has(clean)) continue
    seen.add(clean)
    const text = String(anchor.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 140)
    links.push({ href: clean, text })
    if (links.length >= 24) break
  }
  return links
}

/**
 * Real image URLs on the page: img/picture currentSrc or the largest srcset
 * candidate, a large CSS background, and og:image. Self-contained for
 * page.evaluate. Does not fetch bytes. Pass `{ graphics: true }` (instead of a
 * document) when the brief asks for crests, logos or icons: small square marks
 * and icon-named files are kept then, and the largest srcset file is taken.
 * Each item carries `near`: a caption, title or link title next to it.
 */
export function collectPageImages(root) {
  // Every helper lives inside this body: page.evaluate sends only its source text to the page.
  const doc = root && root.nodeType === 9 ? root : document
  const graphics = Object(root).graphics === true
  const win = doc.defaultView || (typeof window !== 'undefined' ? window : null)
  const found = []
  const seen = new Set()
  const abs = (value) => {
    try { return new URL(value, doc.baseURI || undefined).href } catch { return '' }
  }
  const hiddenByStyle = (node, checkOpacity) => {
    if (node.hidden === true) return true
    if (checkOpacity && node.getAttribute?.('aria-hidden') === 'true') return true
    const cs = win?.getComputedStyle?.(node)
    if (!cs) return false
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return true
    return checkOpacity && typeof cs.opacity === 'string' && cs.opacity !== '' && Number(cs.opacity) <= 0.05
  }
  const chromeOf = (el) => {
    const main = Boolean(el?.closest?.('main, article, [role="main"]'))
    const headerEl = el?.closest?.('header, [role="banner"]')
    return {
      nav: Boolean(el?.closest?.('nav, footer, [role="navigation"], [role="contentinfo"]')),
      header: Boolean(headerEl) && !headerEl.closest?.('main, article, [role="main"]'),
      main,
    }
  }
  const isHiddenEl = (el, inMain = false) => {
    let cur = el
    for (let d = 0; d < 6 && cur; d += 1) {
      if (hiddenByStyle(cur, d === 0 || !inMain)) return true
      cur = cur.parentElement
    }
    return false
  }
  // The address only. Alt text often says "logo" about a mark inside a product photo.
  const decorative = (url, inHeader) => {
    const blob = String(url || '').toLowerCase()
    if (/\.svg(\?|\s|$)/.test(blob) || /\.avif(\?|\s|$)/.test(blob)) return true
    // Crests and logos are the subject when the brief asks for graphics.
    if (graphics) return false
    if (/r0lgodlh/.test(blob) || /^data:image\/gif/.test(blob)) return true
    if (/(?:^|[^a-z0-9])(icon|icons|logo|logos|glyph|sprite|favicon|badge|globalnav|megamenu|mega-menu|menu_bnr|nav_bnr|menu-thumb)(?:[^a-z0-9]|$)|[_-]menu[_-]\d/.test(blob)) return true
    return Boolean(inHeader) && /(?:^|[^a-z0-9])menu(?:[^a-z0-9]|$)/.test(blob)
  }
  const cleanText = (v) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 140)
  // An absolute web or data-image address, not seen yet and not decoration.
  const keepable = (href, inHeader) => {
    if (!href || seen.has(href)) return false
    if (!/^https?:/i.test(href) && !/^data:image\//i.test(href)) return false
    return !decorative(href, inHeader)
  }
  const measure = (box) => {
    const width = Number(box?.width) || 0
    const height = Number(box?.height) || 0
    const area = Number(box?.area) || (width * height) || 0
    return { area, width, height, top: Number(box?.top) || 0 }
  }
  const push = (url, box, alt, kind, extra = {}) => {
    const href = abs(url)
    if (!keepable(href, extra.inHeader)) return
    seen.add(href)
    const { area, width, height, top } = measure(box)
    found.push({
      url: href,
      area,
      width,
      height,
      top,
      alt: cleanText(alt),
      kind,
      ...extra,
    })
  }
  const fromSrcset = (value) => {
    let best = ''
    let bestW = -1
    for (const part of String(value || '').split(',')) {
      const bits = part.trim().split(/\s+/)
      if (!bits[0]) continue
      const width = /([\d.]+)w/.exec(bits[1] || '')
      const score = width ? Number(width[1]) : bestW + 1
      if (score >= bestW) {
        bestW = score
        best = bits[0]
      }
    }
    return best
  }
  // The shown file, else the largest srcset file (first when the brief asks for graphics), else src.
  const sourceOf = (el, img) => {
    const current = img?.currentSrc || ''
    const srcset = fromSrcset(el.getAttribute('srcset') || img?.getAttribute('srcset') || '')
    if (graphics && srcset) return srcset
    if (current && !current.startsWith('data:')) return current
    return srcset || img?.getAttribute('src') || el.getAttribute('src') || ''
  }
  // A caption, title or link title next to the image: words the brief can match.
  const nearText = (img) => {
    const caption = img?.closest('figure')?.querySelector('figcaption')?.textContent
    const text = caption || img?.getAttribute('title') || img?.closest('a')?.getAttribute('title') || ''
    return cleanText(text)
  }
  const rectInfo = (target) => {
    const rect = target.getBoundingClientRect?.()
    if (!rect) return { width: 0, height: 0, top: 0, area: 0, tiny: false }
    const width = Math.max(0, rect.width)
    const height = Math.max(0, rect.height)
    const area = width * height
    return { width, height, top: rect.top, area, tiny: (rect.width < 80 || rect.height < 80) && area < 8000 }
  }
  // Page chrome (nav, footer) and anything hidden is not a picture of the page, unless the brief asks for graphics.
  const shown = (target, chrome) => (graphics || !chrome.nav) && !isHiddenEl(target, chrome.main)
  // An <img> or <picture> source, skipped when it is drawn small.
  const imageOf = (el) => (el.tagName === 'IMG' ? el : el.parentElement?.querySelector('img'))
  const imageFacts = (img, chrome) => ({ near: nearText(img), naturalWidth: img?.naturalWidth || 0, naturalHeight: img?.naturalHeight || 0, inMain: chrome.main, inHeader: chrome.header })
  const pushImage = (el) => {
    const img = imageOf(el)
    const target = img || el
    const chrome = chromeOf(target)
    if (!shown(target, chrome)) return
    const box = rectInfo(target)
    if (box.tiny) return
    push(sourceOf(el, img), box, img?.getAttribute('alt') || '', 'img', imageFacts(img, chrome))
  }
  // A large CSS background image (not inline data).
  const pushBackground = (el) => {
    const bg = win?.getComputedStyle?.(el)?.backgroundImage || ''
    const match = /url\((['"]?)(.*?)\1\)/.exec(bg)
    if (!match?.[2] || match[2].startsWith('data:')) return
    const chrome = chromeOf(el)
    if (!shown(el, chrome)) return
    const rect = el.getBoundingClientRect?.()
    if (!rect || rect.width < 200 || rect.height < 120) return
    push(match[2], { width: rect.width, height: rect.height, top: rect.top, area: rect.width * rect.height }, '', 'background', { inMain: chrome.main, inHeader: chrome.header })
  }
  const nodes = doc.body ? [...doc.body.querySelectorAll('img, picture source')] : []
  for (const el of nodes) pushImage(el)
  const painted = doc.body ? [...doc.body.querySelectorAll('*')].slice(0, 400) : []
  for (const el of painted) pushBackground(el)
  const og = doc.querySelector('meta[property="og:image" i]')?.getAttribute('content') || ''
  if (og) push(og, { area: 1 }, '', 'og')
  // A small square is an icon, unless the brief asks for graphics.
  const smallSquareArea = graphics ? 0 : 90_000
  const shapeFactor = (item) => {
    const w = item.width || 0
    const h = item.height || 0
    if (w <= 0 || h <= 0) return 1
    const ratio = w / h
    if (!graphics && !item.inMain && (ratio > 3.5 || ratio < 1 / 3.5)) return 0.15
    if ((item.area || 0) < smallSquareArea && ratio > 0.75 && ratio < 1.35) return 0.2
    return 1
  }
  const score = (item) => {
    let value = item.area || 0
    if ((item.top || 0) < 800) value *= 1.6
    if (item.inMain) value *= 1.5
    if (!graphics && item.inHeader) value *= 0.25
    return value * shapeFactor(item)
  }
  for (const item of found) item.score = score(item)
  found.sort((a, b) => b.score - a.score)
  return found.slice(0, 16)
}
