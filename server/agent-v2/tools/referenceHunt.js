/**
 * reference_hunt — search wider than you keep, then place a short range.
 *
 * Off until Settings → Em → Capture pages is on. URLs come from search
 * results or from a link on a page that search already returned. The tool
 * does not accept a list of URLs.
 */

import { openRouterKeyFromCtx } from '../../account/openRouterKeyHelpers.js'
import { capturePages } from '../fetchers/capturePage.js'
import { searchWeb } from '../fetchers/index.js'
import { readPageHtml } from '../fetchers/sourceMeta.js'
import { EXTRA_IMAGES } from '../memory/boardGlance.js'
import { modelPictures } from './modelPictures.js'
import { HUNT_ASK, captionSnippet, promoteNearMiss, runReferenceHunt, siteOf } from '../reference/hunt.js'
import {
  DEFAULT_SECTION,
  FRAME_ASPECT,
  frameLabel,
  frameWordGuide,
  frameWords,
  normalizeHuntFrame,
} from '../reference/frames.js'
import { checkFramePicture, decodePicture, frameKey, pictureHash, samePicture } from '../reference/frameCheck.js'
import { fitToFrame } from '../reference/frameFit.js'
import { planSwaps } from '../reference/frameSwap.js'
import { compileReferenceTray, storeCapturedPages } from '../../../src/commands/capture.js'
import { putAsset } from '../../../src/vault/assets.js'

const LOOK_PICTURES = 4

export const schema = {
  type: 'function',
  function: {
    name: 'reference_hunt',
    description: `Hunt references for a mood board. Search a brief, open only pages search returned or links on those pages, and place a short range in the staging tray (or inspect first with place: false).
Pass 2 to 4 search queries written from the person's words. Do not pass URLs. The tool rejects a query that contains a URL.
Pick one frame from the person's words and every keeper is captured in it, so the board reads as one set: ${frameWordGuide()}. With no frame word, leave frame out (section "subject", the main subject of each page).
By default it casts about 15 to 25 candidates and keeps 5 (safe fits, one stretch, one surprise); pass count (1 to 9) when the person asks for a specific board size like 9 items. Near-duplicates are dropped. Each picture is checked: a keeper whose page is blank, a password or bot page, lacks the frame, or repeats another keeper is swapped for a near miss that has it. Pass place: false when you want to inspect the keepers, failed URLs, and unopened candidates before building a bespoke board.
The result also returns failed (blocked/timeout/empty URLs with reasons) and unopened (remaining scored search candidates), plus asset hrefs and shapeIds.
After an open-ended tray lands, ask the person "More like these, or less like that?" and wait. On the next round, pass their words as direction and only URLs from the previous result as prefer or avoid.
A picture you generate is not a reference. Never describe a generated image as a captured page.
Off unless the person turned on Settings → Em → Capture pages. Hard caps: 4 searches, 8–12 pages, 25 candidates, about 3 minutes.`,
    parameters: {
      type: 'object',
      properties: {
        brief: {
          type: 'string',
          description: 'What the references are for, in the person\'s words.',
        },
        queries: {
          type: 'array',
          items: { type: 'string' },
          description: 'Search phrases from the brief. Words only, never URLs. Up to 4.',
        },
        title: {
          type: 'string',
          description: 'Tray title. Defaults to the brief.',
        },
        count: {
          type: 'integer',
          minimum: 1,
          maximum: 9,
          description: 'Target number of keepers to select (1 to 9, default 5).',
        },
        place: {
          type: 'boolean',
          description: 'Place a staging tray on the board (default true). Pass false to return keepers, asset hrefs, failed URLs, and unopened candidates without mutating the board.',
        },
        frame: {
          type: 'string',
          enum: ['window', 'full-page', 'section', 'image'],
          description: 'The one frame every keeper is captured in. window: the first screen of the site. full-page: the whole page top to bottom. section: one named part of the page. image: the main image on the page. Default section.',
        },
        section: {
          type: 'string',
          description: 'With frame "section": which part, in plain words (hero, pricing, footer, navigation). Default "subject", the main subject of the page.',
        },
        direction: {
          type: 'string',
          description: 'What they said after the last round. Example: more like the paper still life, less like the bright promo.',
        },
        prefer: {
          type: 'array',
          items: { type: 'string' },
          description: 'URLs from the previous hunt result to lean toward. Ignored unless this round finds them again.',
        },
        avoid: {
          type: 'array',
          items: { type: 'string' },
          description: 'URLs from the previous hunt result to lean away from. Ignored unless this round finds them again.',
        },
      },
      required: ['brief', 'queries'],
    },
  },
}

function publicEntry(entry) {
  return {
    url: entry.url,
    sourceUrl: entry.url,
    title: entry.title || '',
    site: entry.site || '',
    role: entry.role,
    group: entry.group,
    why: entry.why,
  }
}

/**
 * Each picture a captured page can offer, and the frame it shows.
 * subject: a crop of the page's subject (section). image: the page's own image
 * file. page: the first screen (window). full-page: the whole page as a strip.
 */
const PICTURE_SOURCES = {
  crop: (stored, raw) => {
    const crop = stored.assets?.crops?.[0]
    if (!crop?.href) return null
    return { picture: 'subject', shows: 'section', src: crop.href, kind: crop.kind || 'crop', bytes: raw?.crops?.[0]?.bytes }
  },
  file: (stored, raw) => {
    const file = (stored.assets?.files || []).find((item) => item?.href)
    if (!file) return null
    const image = (raw?.images || []).find((item) => item?.imageUrl && item.imageUrl === file.imageUrl)
    return {
      picture: 'image',
      shows: 'image',
      src: file.href,
      kind: 'asset',
      imageUrl: file.imageUrl || null,
      alt: image?.alt || '',
      bytes: image?.bytes,
      mime: image?.mime,
    }
  },
  hero: (stored, raw) => {
    const hero = stored.assets?.heroes?.[0]
    if (!hero?.href) return null
    const first = raw?.heroes?.[0] || {}
    return {
      picture: 'image',
      shows: 'image',
      src: hero.href,
      kind: 'asset',
      imageUrl: hero.src || null,
      alt: first.alt || '',
      bytes: first.bytes,
      mime: hero.mime || first.mime,
    }
  },
  fold: (stored, raw) => {
    if (!stored.assets?.fold) return null
    return { picture: 'page', shows: 'window', src: stored.assets.fold, kind: 'fold', bytes: raw?.fold }
  },
  strip: (stored, raw) => {
    if (!stored.assets?.full) return null
    return { picture: 'full-page', shows: 'full-page', src: stored.assets.full, kind: 'full-page', bytes: raw?.full }
  },
}

/** Where to look, in order, for each frame. The first entry is the frame itself. */
const FRAME_CHAINS = Object.freeze({
  window: ['fold', 'crop', 'hero'],
  'full-page': ['strip', 'fold'],
  section: ['crop', 'hero', 'fold'],
  image: ['file', 'hero', 'crop', 'fold'],
})

/**
 * The best picture a captured page offers for its tray slot, in the hunt's
 * frame. `held` says whether the picture really is that frame or a fallback.
 * With no frame, the chain is the section one: crop, then the page's main
 * image, then the first screen.
 */
export function pickPicture(stored, raw, frame = 'section') {
  if (stored?.status !== 'captured') {
    return { picture: 'none', reason: 'not-opened', held: false }
  }
  const wanted = FRAME_CHAINS[frame] ? frame : 'section'
  for (const source of FRAME_CHAINS[wanted]) {
    const pick = PICTURE_SOURCES[source](stored, raw)
    if (pick) return { ...pick, held: pick.shows === wanted }
  }
  return { picture: 'none', reason: 'no-picture', held: false }
}

export function deliveryCounts(entries = []) {
  const counts = { subject: 0, image: 0, page: 0, 'full-page': 0, none: 0 }
  for (const entry of entries) counts[entry.picture in counts ? entry.picture : 'none'] += 1
  return counts
}

function count(n, one, many) {
  return `${n} ${n === 1 ? one : many}`
}

/** What a fallback picture shows, for a keeper that is off frame. */
const SHOWN_AS = Object.freeze({
  section: 'a crop of the page subject',
  image: 'the page image',
  window: 'the first screen',
  'full-page': 'the whole page',
})

/** Why a keeper is off frame, in a few plain words. */
function offFrameWords(entry) {
  const reason = entry.check
  if (reason === 'other-frame') return `shown as ${SHOWN_AS[entry.shows] || 'another picture'}`
  return {
    'not-found': 'the section was not found on the page',
    wall: 'a password or bot check page',
    'blank-page': 'the page looked blank',
    blank: 'the picture looked blank',
    small: 'too small to read',
    aspect: 'an odd shape for this frame',
    unreadable: 'the picture could not be checked',
    duplicate: 'a repeat of another keeper',
  }[reason] || 'not in that frame'
}

/** "Off frame (shown as the first screen): https://a, https://b." for keepers with a picture that did not hold. */
function offFrameLines(keepers) {
  const off = keepers.filter((entry) => entry.picture !== 'none' && entry.held === false)
  const byWords = new Map()
  for (const entry of off) {
    const words = offFrameWords(entry)
    byWords.set(words, [...(byWords.get(words) || []), entry.url])
  }
  return [...byWords].map(([words, urls]) => `Off frame (${words}): ${urls.join(', ')}.`)
}

/** "/pricing" for another page of the same site, so the swap line tells two pages of one site apart. */
function pathWords(url) {
  try {
    return new URL(url).pathname
  } catch {
    return 'another page'
  }
}

/** What a keeper had to show to hold the frame, for the swap line. */
export function frameThing({ frame, section } = {}) {
  if (frame === 'window') return 'a clean first screen'
  if (frame === 'full-page') return 'a readable whole page'
  if (frame === 'image') return 'a usable main image'
  return section && section !== DEFAULT_SECTION ? `the ${section} section` : 'a clear main subject'
}

/** "Swapped 2 pages that did not show the pricing section: Notion, Slack (in their place: Miro, Loom)." */
export function swapLine(swaps = [], frame) {
  if (!swaps.length) return ''
  const name = (entry) => entry.site || entry.url
  const out = swaps.map((swap) => name(swap.out)).join(', ')
  const placed = swaps.map((swap) => (swap.sameSite ? `${name(swap.in)} ${pathWords(swap.in.url)}` : name(swap.in))).join(', ')
  return `Swapped ${count(swaps.length, 'page', 'pages')} that did not show ${frameThing(frame)}: ${out} (in their place: ${placed}).`
}

/** "Placed 5 keepers; 4 hold the frame (the first screen of each site)". */
function placedWords(keepers, words) {
  const held = keepers.filter((entry) => entry.held === true).length
  return `${count(keepers.length, 'keeper', 'keepers')}; ${held} ${held === 1 ? 'holds' : 'hold'} the frame (${words})`
}

/** Thin field: how many pages were cast, how many held up, and why the rest did not. */
function thinLead(outcome, keepers, words) {
  const left = []
  if (outcome.junk) left.push(`${outcome.junk} utility or off-brief`)
  if (outcome.repeats) left.push(`${outcome.repeats} from a site already kept`)
  const why = left.length ? `; left out ${left.join(', ')}` : ''
  const placed = outcome.short
    ? `Placed the pages that held up, ${placedWords(keepers, words)}. A wider or reworded search could fill the board.`
    : `Placed ${placedWords(keepers, words)}.`
  return `The field was thin (${outcome.cast} candidates${why}). ${placed}`
}

function leadLine(result, outcome, words) {
  const keepers = result.keepers || []
  if (outcome?.thin) return thinLead(outcome, keepers, words)
  const near = (result.nearMisses || []).filter((entry) => entry.picture !== 'none').length
  const plus = near ? `, plus ${count(near, 'near miss', 'near misses')}` : ''
  return `Placed ${placedWords(keepers, words)}${plus}.`
}

const NEXT_STEP = 'Glance at the tray, say in one line what is off frame, and offer another round or capture_page on one of those sites.'

/**
 * Say what actually landed and in which frame. Swaps are named in one line;
 * a keeper that is off frame or has no picture is named, so Em can look and
 * offer the next step. Never claims a frame a picture did not hold.
 */
export function huntSummary(result, outcome) {
  if (!result.placed) {
    return `The board did not confirm the tray. Do not say it is on the board. Glance at the board, then tell the person what you see and offer to try again.`
  }
  const keepers = result.keepers || []
  const frame = result.frame || outcome?.frame
  const parts = [leadLine(result, outcome, frameWords(frame)), swapLine(result.swaps, frame)]
  if (keepers.every((entry) => entry.held === true)) return [...parts, result.ask].filter(Boolean).join(' ')
  parts.push(...offFrameLines(keepers))
  const bare = keepers.filter((entry) => entry.picture === 'none')
  if (bare.length) {
    parts.push(`${count(bare.length, 'keeper has', 'keepers have')} no picture (named in the tray footer): ${bare.map((entry) => entry.url).join(', ')}.`)
  }
  parts.push(NEXT_STEP, result.ask)
  return parts.filter(Boolean).join(' ')
}

const SECONDARY_SCALE = 0.55
export const OFF_FRAME_LABEL = 'Off frame'

/**
 * "Koio · Capri Triple White": the source first, then what the picture shows
 * (its alt text, or the page title without the site's name). The scoring
 * words stay in the result for Em, not under the picture.
 */
export function captionFor(entry) {
  const site = String(entry.site || '').trim()
  const shows = captionSnippet({ title: entry.title, url: entry.url, site, alt: entry.pick?.alt })
  return [site, shows].filter(Boolean).join(' · ') || String(entry.shortWhy || entry.why || '')
}

/** Caption for an off-frame keeper: the source, then why it is off frame. */
function offFrameCaption(entry) {
  return [String(entry.site || '').trim(), offFrameWords(withPicture(entry))].filter(Boolean).join(' · ')
}

/**
 * One tray image in a frame grid. Every picture was cut to the frame's shape
 * at store time, so a held picture covers its cell without losing anything;
 * a picture that does not hold the frame is fitted whole (contain).
 */
function frameImageItem(entry, pick, frame, row, secondary = row !== 'keep') {
  const held = row === 'keep'
  return {
    kind: 'image',
    src: pick.src,
    alt: entry.why,
    caption: row === 'off' ? offFrameCaption(entry) : captionFor(entry),
    section: { keep: frameLabel(frame), off: OFF_FRAME_LABEL, near: 'Near misses' }[row],
    frameAspect: FRAME_ASPECT[frame.frame],
    ...(secondary ? { frameScale: SECONDARY_SCALE } : {}),
    fit: held && pick.fitted ? 'cover' : 'contain',
    page: {
      url: entry.url,
      kind: pick.kind,
      ...(pick.imageUrl ? { imageUrl: pick.imageUrl } : {}),
      capturedAt: new Date().toISOString(),
    },
  }
}

const TRAY_HINT = 'Drag anything out, or right-click the tray and choose Keep this.'

/** The tray footer: one small line naming keepers with no picture, then the usual hint. */
export function trayHint(bare = []) {
  if (!bare.length) return undefined
  const names = bare.map((entry) => entry.site || entry.url).join(', ')
  return `No picture: ${names}. ${TRAY_HINT}`
}

/**
 * Tray items and pictures for Em to look at. Rows: the keepers that hold the
 * frame, then keepers off frame (smaller), then held near misses (smaller).
 * A keeper with no picture stays off the grid and is named in the footer line.
 */
function buildTrayItems(keepers, nearMisses, frame) {
  const rows = { keep: [], off: [], near: [] }
  const bare = []
  const look = []
  // With no keeper in the frame, the off-frame row is the board: full size.
  const anyHeld = keepers.some((keeper) => keeper.held)
  const add = (entry, row) => {
    const pick = entry.pick
    if (!pick?.src) {
      if (row !== 'near') bare.push(entry)
      return
    }
    rows[row].push(frameImageItem(entry, pick, frame, row, row === 'near' || (row === 'off' && anyHeld)))
    if (pick.bytes?.length && look.length < LOOK_PICTURES) {
      look.push({ url: entry.url, bytes: pick.bytes, ...(pick.mime ? { mime: pick.mime } : {}) })
    }
  }
  for (const keeper of keepers) add(keeper, keeper.held ? 'keep' : 'off')
  for (const miss of nearMisses) add(miss, 'near')
  return { items: [...rows.keep, ...rows.off, ...rows.near], hint: trayHint(bare), look }
}

const HASHED_FRAMES = new Set(['image', 'subject'])

/**
 * Pick, decode and check one entry's picture: { pick, verdict, hash, site }.
 * The decoded pixels are dropped here (only a 64-bit hash is kept), so the
 * hunt never holds every page's RGBA at once; the fit decodes again.
 */
function judgeEntry(entry, { stored, rawByUrl, frame }) {
  const raw = rawByUrl.get(entry.url)
  const pick = pickPicture(stored.get(entry.url), raw, frame.frame)
  const site = siteOf(raw?.finalUrl || entry.url)
  if (!pick.src) return { pick, site, hash: null, verdict: { held: false, reason: pick.reason || 'no-picture' } }
  const image = decodePicture(pick.bytes)
  const verdict = checkFramePicture({ frame: frameKey(frame), shows: pick.shows, image, page: raw, section: frame.section })
  // Only a picture of content (an image, a subject crop) can be the same picture on two sites;
  // two pages built on one layout are not repeats.
  return { pick, site, hash: HASHED_FRAMES.has(frameKey(frame)) ? pictureHash(image) : null, verdict }
}

/** Cut the picture to the frame's shape and save it; the original stays when it cannot be read. */
async function fitAndStore(vaultRoot, judged, frame) {
  const { pick, verdict } = judged
  if (!pick.src) return pick
  const key = frameKey(frame)
  const image = key === 'full-page' ? null : decodePicture(pick.bytes)
  const bytes = fitToFrame({ frame: key, image, bytes: pick.bytes, held: verdict.held })
  if (!bytes) return pick
  const saved = await putAsset(vaultRoot, bytes, 'image/jpeg')
  if (!saved?.href) return pick
  return { ...pick, src: saved.href, bytes, mime: 'image/jpeg', fitted: true }
}

/**
 * True when `entry` repeats one of `kept`: the same site once redirects are
 * followed, or the same picture (two shops showing one stock photo).
 */
function repeatsKept(judged, entry, kept) {
  const one = judged.get(entry.url)
  return Boolean(one) && kept.some((other) => {
    const two = judged.get(other.url)
    return Boolean(two) && (one.site === two.site || samePicture(one.hash, two.hash))
  })
}

/**
 * Judge every keeper and near miss, swap keepers that do not hold the frame
 * (or repeat another keeper) for near misses or other pages the hunt already
 * opened that do, then fit and store each picture that is placed.
 * Entries come back carrying `pick` and `verdict`.
 */
async function settleFrame(outcome, { vaultRoot, stored, rawByUrl, frame }) {
  // Other opened pages of a keeper's site first, then near misses, then pages
  // the hunt already opened for other reasons.
  const opened = (list) => (list || []).filter((entry) => stored.has(entry.url))
  const siblings = opened(outcome.siblings)
  const pool = [...outcome.nearMisses, ...opened(outcome.reserve)]
  const judged = new Map()
  for (const entry of [...outcome.keepers, ...pool, ...siblings]) {
    judged.set(entry.url, judgeEntry(entry, { stored, rawByUrl, frame }))
  }
  const plan = planSwaps({
    keepers: outcome.keepers,
    nearMisses: pool,
    verdictFor: (url) => judged.get(url)?.verdict,
    siblingsFor: (keeper) => siblings.filter((entry) => siteOf(entry.url) === siteOf(keeper.url)),
    promote: promoteNearMiss,
    clashes: (entry, kept) => repeatsKept(judged, entry, kept),
  })
  for (const url of plan.repeats) judged.get(url).verdict = { held: false, reason: 'duplicate' }
  const place = async (entry) => {
    const one = judged.get(entry.url)
    return { ...entry, pick: await fitAndStore(vaultRoot, one, frame), verdict: one.verdict }
  }
  const keepers = []
  for (const entry of plan.keepers) keepers.push(await place(entry))
  const nearMisses = []
  for (const entry of plan.nearMisses) nearMisses.push(await place(entry))
  const mark = (entry) => ({ ...entry, held: entry.verdict.held })
  return { keepers: keepers.map(mark), nearMisses: nearMisses.map(mark), swaps: plan.swaps }
}

/** A swap as the result shows it: which page left, which took its slot, and why. */
function publicSwap(swap) {
  const side = (entry) => ({ url: entry.url, site: entry.site || '' })
  return { out: side(swap.out), in: side(swap.in), reason: swap.reason, ...(swap.sameSite ? { sameSite: true } : {}) }
}

function withPicture(entry, shapePicker) {
  const pick = entry.pick || { picture: 'none' }
  const verdict = entry.verdict || { held: false }
  const shapeId = shapePicker && pick.src ? shapePicker.take(pick.src) : null
  const out = {
    ...publicEntry(entry),
    picture: pick.picture,
    held: verdict.held === true,
    asset: pick.src || null,
  }
  if (pick.imageUrl) out.imageUrl = pick.imageUrl
  if (shapeId) out.shapeId = shapeId
  if (pick.shows) out.shows = pick.shows
  if (!verdict.held) out.check = verdict.reason || 'no-picture'
  return out
}

function urlMap(pages) {
  const map = new Map()
  for (const page of pages) {
    map.set(page.url, page)
    if (page.finalUrl) map.set(page.finalUrl, page)
  }
  return map
}

async function defaultSearch(ctx, query) {
  const apiKey = openRouterKeyFromCtx(ctx)
  if (!apiKey) return { results: [], error: 'no-key' }
  return searchWeb(query, { apiKey, maxResults: 8, extractPoints: false })
}

/** Reads a roundup's HTML for the sites it features: ctx.readPage in tests, else a plain fetch. */
function pageReader(ctx) {
  if (typeof ctx.readPage === 'function') return ctx.readPage
  return (url) => readPageHtml(url, { allowLoopback: ctx.allowLoopback === true })
}

function validateHuntContext(ctx, place) {
  if (ctx.capturePages !== true) {
    return { error: 'Capture pages is off. Turn it on in Settings → Em, then ask again.', code: 'CAPTURE_PAGES_OFF' }
  }
  if (!ctx.vaultRoot) return { error: 'No vault is open, so the references cannot be saved.' }
  if (place && !ctx.clientBridge?.applyCanvasBatch) {
    return { error: 'The board window is not connected, so the references cannot be placed. Open the board and ask again.' }
  }
  if (typeof ctx.search !== 'function' && !openRouterKeyFromCtx(ctx)) {
    return { error: 'Add a model key in Settings before a reference hunt. The hunt searches, then captures pages the search returned.' }
  }
  return null
}

function uniqueRawPages(outcome) {
  const raw = []
  const seen = new Set()
  for (const page of outcome.captures?.values?.() || []) {
    if (!page?.url || seen.has(page.url)) continue
    seen.add(page.url)
    raw.push(page)
  }
  return raw
}

function failedPagesOf(raw) {
  return raw
    .filter((page) => page.status !== 'captured')
    .map((page) => ({
      url: page.url,
      finalUrl: page.finalUrl || null,
      site: siteOf(page.finalUrl || page.url),
      status: page.status,
      reason: page.reason || null,
      ...(page.httpStatus != null ? { httpStatus: page.httpStatus } : {}),
    }))
}

function huntShapePicker(operations = []) {
  const bySrc = new Map()
  for (const op of operations) {
    if (op.actionType !== 'create' || op.params?.type !== 'image') continue
    const cfg = op.params.config
    if (!cfg?.src || !cfg?.id) continue
    const list = bySrc.get(cfg.src) || []
    list.push(cfg.id)
    bySrc.set(cfg.src, list)
  }
  return {
    take: (href) => {
      const list = bySrc.get(href)
      return list?.length ? list.shift() : null
    },
  }
}

function buildShownBase(outcome, settled, failed, shapePicker) {
  return {
    placed: false,
    frame: outcome.frame,
    cast: outcome.cast,
    thin: outcome.thin === true,
    searches: outcome.searches,
    opened: outcome.opened,
    groups: outcome.groups,
    keepers: settled.keepers.map((entry) => withPicture(entry, shapePicker)),
    nearMisses: settled.nearMisses.map((entry) => withPicture(entry, shapePicker)),
    swaps: settled.swaps.map(publicSwap),
    failed,
    unopened: outcome.unopenedCandidates || [],
    ask: outcome.ask || HUNT_ASK,
  }
}

async function emitHuntTelemetry(ctx, { started, placed, args, frame, raw, outcome, settled, failed }) {
  if (typeof ctx.recordCaptureTelemetry !== 'function') return
  await ctx.recordCaptureTelemetry({
    kind: 'reference_hunt',
    ms: Date.now() - started,
    placed,
    args: { frame: frame.frame, section: frame.section, count: args?.count ?? null, place: args?.place !== false, queryCount: args?.queries?.length || 0 },
    pages: raw,
    hunt: {
      cast: outcome.cast,
      opened: outcome.opened?.length || 0,
      keepers: settled.keepers.length,
      held: settled.keepers.filter((k) => k.held).length,
      swaps: settled.swaps.length,
      failed: failed.length,
    },
  })
}

async function runHuntSearchAndSettle(args, ctx, frame) {
  const search = typeof ctx.search === 'function' ? ctx.search : (query) => defaultSearch(ctx, query)
  const capture = typeof ctx.capture === 'function'
    ? ctx.capture
    : (urls, options) => capturePages(urls, { ...options, allowLoopback: ctx.allowLoopback === true, env: ctx.env })
  let outcome
  try {
    outcome = await runReferenceHunt({
      brief: args?.brief,
      queries: args?.queries,
      count: args?.count,
      direction: args?.direction,
      prefer: args?.prefer,
      avoid: args?.avoid,
      frame: frame.frame,
      section: frame.section,
      search,
      capture,
      readPage: pageReader(ctx),
      limits: ctx.huntLimits,
    })
  } catch (error) {
    return { error: error?.message || 'The reference hunt failed.' }
  }
  if (outcome.error) return { error: outcome.error, searches: outcome.searches || 0 }
  const raw = uniqueRawPages(outcome)
  const { pages } = await storeCapturedPages(ctx.vaultRoot, raw)
  const settled = await settleFrame(outcome, { vaultRoot: ctx.vaultRoot, stored: urlMap(pages), rawByUrl: urlMap(raw), frame })
  return { outcome, raw, settled }
}

async function applyHuntTray(ctx, title, items, hint) {
  const compiled = compileReferenceTray({ storeState: ctx.getStoreState?.() || {}, title, items, hint })
  if (!compiled.ok) return { ok: false, error: compiled.errors.join(' ') }
  const applied = await ctx.clientBridge.applyCanvasBatch({
    id: compiled.transactionId,
    goal: title,
    operations: compiled.operations,
  })
  const createdIds = Array.isArray(applied?.createdIds) ? applied.createdIds : []
  const frameId = compiled.operations.find((op) => op.params?.type === 'frame')?.params?.config?.id || null
  if (frameId && ctx.clientBridge.navigate) {
    await Promise.resolve(ctx.clientBridge.navigate('camera_focus_on_shape', { shape_id: frameId })).catch(() => null)
  }
  return { ok: true, compiled, applied, createdIds, frameId }
}

function attachExtraPictures(result, look) {
  const pictures = modelPictures(look, { limit: LOOK_PICTURES })
  if (pictures.length) result[EXTRA_IMAGES] = pictures
  return result
}

function unplacedHuntResult(outcome, settled, failed, look, place) {
  const shown = buildShownBase(outcome, settled, failed, null)
  shown.delivered = deliveryCounts(shown.keepers)
  shown.summary = place
    ? 'Nothing was placed. Do not invent a page or a picture.'
    : `Inspected ${shown.keepers.length} keepers without placing (${failed.length} failed, ${shown.unopened.length} unopened candidates).`
  if (!place) shown.inspectedOnly = true
  return place ? shown : attachExtraPictures(shown, look)
}

function placedHuntResult(outcome, settled, failed, batch, look) {
  const result = {
    ...buildShownBase(outcome, settled, failed, huntShapePicker(batch.compiled.operations)),
    placed: batch.applied?.confirmed !== false && batch.createdIds.length > 0,
    frameId: batch.frameId,
    createdIds: batch.createdIds,
  }
  result.delivered = deliveryCounts(result.keepers)
  result.summary = huntSummary(result, outcome)
  return attachExtraPictures(result, look)
}

export async function handler(args, ctx = {}) {
  const started = Date.now()
  const place = args?.place !== false
  const invalid = validateHuntContext(ctx, place)
  if (invalid) return invalid

  const frame = normalizeHuntFrame(args?.frame, args?.section)
  const run = await runHuntSearchAndSettle(args, ctx, frame)
  if (run.error) return run

  const { outcome, raw, settled } = run
  const failed = failedPagesOf(raw)
  const { items, hint, look } = buildTrayItems(settled.keepers, settled.nearMisses, frame)

  if (!place || !items.length) {
    const out = unplacedHuntResult(outcome, settled, failed, look, place)
    await emitHuntTelemetry(ctx, { started, placed: false, args, frame, raw, outcome, settled, failed })
    return out
  }

  const title = String(args?.title || args?.brief || 'References').trim().slice(0, 80)
  const batch = await applyHuntTray(ctx, title, items, hint)
  if (!batch.ok) return { ...buildShownBase(outcome, settled, failed, null), error: batch.error }

  const result = placedHuntResult(outcome, settled, failed, batch, look)
  await emitHuntTelemetry(ctx, { started, placed: result.placed, args, frame, raw, outcome, settled, failed })
  return result
}
