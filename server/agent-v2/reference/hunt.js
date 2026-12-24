/**
 * A bounded reference hunt.
 *
 * Search casts a wide net. Capture opens only URLs that search, or a link on
 * a captured page, actually returned. Nothing here invents a URL. Caps are
 * hard: candidates, pages, searches (the spend), and time. The keepers are a
 * range — safe fits, one stretch, one surprise — grouped by the word each
 * page adds. Near misses stay in their own row.
 */

import { DEFAULT_SECTION, captureOptionsForFrame, normalizeHuntFrame } from './frames.js'
import { isAboutTheSubject, isRoundup, isScreenGallery, namesSection, roundupLinks } from './roundup.js'

export const HUNT_LIMITS = Object.freeze({
  minCast: 15,
  maxCandidates: 25,
  maxPages: 8,
  maxSearchCalls: 4,
  maxMs: 3 * 60 * 1000,
  maxKeepers: 5,
  maxNearMisses: 3,
  maxFollow: 4,
})

export const HUNT_ASK = 'More like these, or less like that?'
const RESERVE_MAX = 12

const STOP = new Set([
  'that', 'this', 'with', 'from', 'your', 'about', 'into', 'over', 'than', 'then',
  'them', 'they', 'have', 'what', 'when', 'where', 'which', 'while', 'each', 'page',
  'site', 'more', 'less', 'like', 'these', 'those', 'and', 'the', 'for', 'not',
])

function clampLimit(value, fallback, lo, hi) {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.min(hi, Math.max(lo, Math.round(num)))
}

/** Caller caps can only go down. The hard limits stay the ceiling unless extended by count. */
export function clampHuntLimits(input = {}, { maxKeepersCap = HUNT_LIMITS.maxKeepers, maxPagesCap = HUNT_LIMITS.maxPages } = {}) {
  const src = input && typeof input === 'object' ? input : {}
  return {
    minCast: clampLimit(src.minCast, HUNT_LIMITS.minCast, 1, HUNT_LIMITS.maxCandidates),
    maxCandidates: clampLimit(src.maxCandidates, HUNT_LIMITS.maxCandidates, 1, HUNT_LIMITS.maxCandidates),
    maxPages: clampLimit(src.maxPages, HUNT_LIMITS.maxPages, 1, maxPagesCap),
    maxSearchCalls: clampLimit(src.maxSearchCalls, HUNT_LIMITS.maxSearchCalls, 1, HUNT_LIMITS.maxSearchCalls),
    maxMs: clampLimit(src.maxMs, HUNT_LIMITS.maxMs, 1_000, HUNT_LIMITS.maxMs),
    maxKeepers: clampLimit(src.maxKeepers, HUNT_LIMITS.maxKeepers, 1, maxKeepersCap),
    maxNearMisses: clampLimit(src.maxNearMisses, HUNT_LIMITS.maxNearMisses, 0, HUNT_LIMITS.maxNearMisses),
    maxFollow: clampLimit(src.maxFollow, HUNT_LIMITS.maxFollow, 0, HUNT_LIMITS.maxFollow),
  }
}

export function words(text) {
  return [...new Set(String(text || '').toLowerCase().match(/[a-z0-9]{4,}/g) || [])]
}

export function briefTokens(brief) {
  return words(brief).filter((token) => !STOP.has(token))
}

export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return ''
  }
}

const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'ne', 'or', 'go'])

/** Registrable domain of a URL or host: www.newyorker.com and newyorker.com are one site. */
export function siteOf(urlOrHost) {
  const raw = String(urlOrHost || '')
  const host = (raw.includes('/') ? hostOf(raw) : raw).replace(/^www\./, '').toLowerCase()
  const parts = host.split('.').filter(Boolean)
  if (parts.length <= 2) return parts.join('.')
  const take = parts[parts.length - 1].length === 2 && SECOND_LEVEL.has(parts[parts.length - 2]) ? 3 : 2
  return parts.slice(-take).join('.')
}

/** Cookie and consent vendors: nothing on them is ever a reference. */
const CONSENT_SITES = new Set([
  'cookiebot.com', 'onetrust.com', 'cookielaw.org', 'trustarc.com', 'truste.com', 'consensu.org',
  'didomi.io', 'usercentrics.eu', 'usercentrics.com', 'quantcast.com', 'termly.io', 'iubenda.com',
  'osano.com', 'cookieyes.com', 'privacy-center.org', 'cookiefirst.com',
])

/** App store and player hosts a site links to from a badge: apps.apple.com, not apple.com. */
const APP_HOSTS = new Set([
  'apps.apple.com', 'itunes.apple.com', 'podcasts.apple.com', 'music.apple.com',
  'open.spotify.com', 'play.google.com',
])

/** Social sites: only a profile on them is junk (a site's "follow us" link), never the brand's own pages. */
const SOCIAL_SITES = new Set([
  'facebook.com', 'instagram.com', 'twitter.com', 'x.com', 'linkedin.com', 'pinterest.com', 'youtube.com',
  'tiktok.com', 'threads.net', 'threads.com', 'bsky.app', 'mastodon.social',
])

/** First path words that open a profile: linkedin.com/company/…, youtube.com/channel/…, bsky.app/profile/…. */
const PROFILE_PREFIX = new Set(['in', 'company', 'school', 'showcase', 'channel', 'c', 'user', 'profile', 'pg', 'people', 'groups'])

/** One-word paths on a social site that are the site's own pages, not a handle: x.com/pricing. */
const SOCIAL_SITE_PAGES = new Set([
  'pricing', 'plans', 'premium', 'business', 'about', 'features', 'blog', 'ads', 'help', 'brand', 'design',
  'developers', 'download', 'explore', 'enterprise', 'creators', 'safety', 'ideas', 'watch', 'shorts', 'pro',
])

/** A profile path on a social site: the bare site, /@handle, /in/name, or one word that is not a site page. */
export function isSocialProfile(url) {
  const segments = new URL(url).pathname.split('/').filter(Boolean).map((segment) => segment.toLowerCase())
  if (!segments.length) return true
  const [first] = segments
  if (first.startsWith('@') || PROFILE_PREFIX.has(first)) return true
  return segments.length === 1 && !SOCIAL_SITE_PAGES.has(first)
}

/** A link to a consent vendor, an app store badge, or a social profile: never a reference of the site. */
function isOffSiteLink(url) {
  const site = siteOf(url)
  if (CONSENT_SITES.has(site) || APP_HOSTS.has(hostOf(url))) return true
  return SOCIAL_SITES.has(site) && isSocialProfile(url)
}

/** Words that mark a utility page (legal, consent, money, account, jobs, press). */
const UTILITY_WORDS = new Set([
  'privacy', 'cookie', 'cookies', 'consent', 'terms', 'tos', 'legal', 'imprint', 'impressum', 'gdpr',
  'donate', 'donation', 'donations', 'subscribe', 'subscription', 'subscriptions', 'unsubscribe',
  'newsletter', 'newsletters', 'login', 'logout', 'signin', 'signup', 'register', 'account', 'accounts',
  'cart', 'basket', 'checkout', 'careers', 'career', 'jobs', 'press', 'newsroom', 'sitemap',
])

/**
 * Words that keep a utility word company on a utility page: "privacy policy",
 * "terms of use", "press kit". A utility word next to any other word
 * ("french press", "cookie recipes", "MIT Press") is a real page.
 */
const UTILITY_FILLER = new Set([
  'policy', 'policies', 'notice', 'notices', 'statement', 'settings', 'preferences', 'preference', 'choices',
  'center', 'centre', 'page', 'pages', 'info', 'information', 'the', 'and', 'for', 'our', 'your', 'use', 'service',
  'services', 'conditions', 'now', 'today', 'here', 'join', 'manage', 'free', 'kit', 'room', 'releases', 'release',
  'media', 'open', 'positions', 'form', 'data', 'protection', 'opt', 'not', 'sell', 'share', 'personal', 'help',
  'more', 'all', 'new', 'sign', 'log', 'create', 'reset', 'forgot', 'password', 'email', 'save', 'thank', 'thanks',
  'you', 'confirm', 'shopping', 'bag', 'contact', 'details', 'request', 'rights', 'agreement', 'mailing', 'list',
  'html', 'htm', 'php', 'aspx', 'xml', 'with', 'about', 'work', 'openings',
])

/** "cookies" and "cookie" are one word for the brief exemption. */
const stem = (word) => word.replace(/s$/, '')

function isFiller(word) {
  return word.length <= 2 || /^\d+$/.test(word) || UTILITY_FILLER.has(word)
}

/**
 * A short phrase made only of utility words and filler ("privacy policy",
 * "sign in", "/pages/subscribe"). A utility word the brief itself uses
 * ("login" in "login page design") does not count.
 */
function utilityPhrase(text, maxWords, exempt) {
  const list = String(text || '').toLowerCase()
    .replace(/\b(log|sign)[\s-]+(in|up|out)\b/g, '$1$2')
    .match(/[a-z0-9]+/g) || []
  if (!list.length || list.length > maxWords) return false
  const utility = (word) => UTILITY_WORDS.has(word) && !exempt.has(stem(word))
  return list.some(utility) && list.every((word) => utility(word) || isFiller(word))
}

/**
 * A page that is not a reference: a consent vendor, an app store or social
 * profile link, or a utility page by its URL path (a short slug such as
 * /privacy-policy or /pages/subscribe) or by its short link text ("Privacy",
 * "Sign in"). Long article slugs, and utility words the brief `tokens` name,
 * are left alone.
 */
export function isJunkCandidate(candidate, tokens = []) {
  const url = normalizeHuntUrl(candidate?.url)
  if (!url) return true
  if (isOffSiteLink(url)) return true
  const exempt = new Set((tokens || []).map(stem))
  const segments = new URL(url).pathname.split('/').filter(Boolean)
  if (segments.some((segment) => utilityPhrase(decodeURIComponent(segment).replace(/[_.]/g, '-'), 3, exempt))) return true
  return utilityPhrase(candidate.title, 4, exempt)
}

/** A link followed off a captured page must name the brief in its text or URL. */
export function isOnBriefLink(candidate, tokens) {
  if (candidate?.from !== 'link') return true
  const text = `${candidate.title || ''} ${candidate.url || ''}`.toLowerCase()
  return tokens.some((token) => text.includes(token))
}

const TITLE_SPLIT = /\s+[|\-–—·•»:]\s+|\s*[|–—·•»]\s*|:\s+/
const GENERIC_TAIL = /\s+(pricing|plans|home|homepage|official site|official website)$/i

function compactWord(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

function shortSite(text) {
  const plain = text.replace(GENERIC_TAIL, '').trim() || text
  if (plain.length <= 32) return plain
  return `${plain.slice(0, 31).replace(/\s+\S*$/, '')}…`
}

/**
 * The site's own name for a caption: the title part that matches the domain
 * ("Onyx Coffee Lab — Independent roasters" → "Onyx Coffee Lab"), else the
 * last short title part ("… - The New York Times"), else the domain word.
 */
export function siteName(title, url) {
  const label = siteOf(url).split('.')[0] || ''
  const parts = String(title || '').split(TITLE_SPLIT).map((part) => part.trim()).filter(Boolean)
  const named = parts.filter((part) => {
    const flat = compactWord(part)
    return flat && label && (flat.includes(label) || (flat.length >= 4 && label.includes(flat)))
  }).sort((a, b) => a.length - b.length)[0]
  if (named) return shortSite(named)
  const last = parts[parts.length - 1]
  if (parts.length > 1 && last.split(/\s+/).length <= 4) return shortSite(last)
  return titleCase(label || 'Page')
}

const SNIPPET_MAX = 44

function clipWords(text, max) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, max - 1).replace(/[\s,;:.\-–—]+\S*$/, '')}…`
}

/**
 * What the picture shows, for the caption next to the site name: the image's
 * alt text when it says something, else the part of the page title that is
 * not the site's name ("Capri Triple White" from "Capri Triple White | Koio").
 * Empty when the title only names the site.
 */
export function captionSnippet({ title, url, site, alt } = {}) {
  const name = compactWord(site)
  const label = siteOf(url).split('.')[0] || ''
  const own = (part) => {
    const flat = compactWord(part)
    return !flat || flat === name || (label && (flat === label || flat.includes(label))) || (name && name.includes(flat))
  }
  const words = String(alt || '').trim()
  if (words.length >= 4 && words.split(/\s+/).length >= 2 && !own(words)) return clipWords(words, SNIPPET_MAX)
  const parts = String(title || '').split(TITLE_SPLIT).map((part) => part.trim()).filter((part) => part && !own(part))
  return parts.length ? clipWords(parts[0], SNIPPET_MAX) : ''
}

/** Search sometimes doubles the scheme: https://https//ploy.ai/blog → https://ploy.ai/blog */
function undoubledScheme(parsed) {
  if (!/^https?:$/.test(parsed.protocol) || !/^https?$/.test(parsed.hostname) || !parsed.pathname.startsWith('//')) return parsed
  return new URL(`https:${parsed.pathname}${parsed.search}`)
}

/** Canonical http(s) URL, or '' when it is not a page we may open. */
export function normalizeHuntUrl(url) {
  try {
    const parsed = undoubledScheme(new URL(String(url || '')))
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    parsed.hash = ''
    if (parsed.pathname !== '/' && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.slice(0, -1)
    }
    parsed.hostname = parsed.hostname.replace(/^www\./, '')
    return parsed.toString()
  } catch {
    return ''
  }
}

export function acceptQueries(queries, maxSearchCalls = HUNT_LIMITS.maxSearchCalls) {
  const list = []
  const seen = new Set()
  for (const raw of Array.isArray(queries) ? queries : []) {
    const query = String(raw || '').trim()
    if (!query) continue
    if (/https?:\/\//i.test(query)) return { error: 'Pass search words, not URLs.' }
    const key = query.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    list.push(query)
    if (list.length >= maxSearchCalls) break
  }
  if (!list.length) return { error: 'Pass one or more search queries written from the brief.' }
  return { queries: list }
}

function jaccard(a, b) {
  const left = new Set(words(a))
  const right = new Set(words(b))
  if (!left.size || !right.size) return 0
  let shared = 0
  for (const token of left) if (right.has(token)) shared += 1
  return shared / (left.size + right.size - shared)
}

function titleCase(word) {
  const clean = String(word || '').trim()
  if (!clean) return 'Fit'
  return clean.charAt(0).toUpperCase() + clean.slice(1)
}

function pathOf(url) {
  try {
    return new URL(url).pathname.toLowerCase()
  } catch {
    return ''
  }
}

/** Title hit 3, snippet hit 2, a word only in the URL path 1. */
function scoreOne(candidate, tokens) {
  const title = String(candidate.title || '').toLowerCase()
  const snippet = String(candidate.snippet || '').toLowerCase()
  const path = pathOf(candidate.url)
  const hits = []
  let score = 0
  for (const token of tokens) {
    const weight = title.includes(token) ? 3 : (snippet.includes(token) ? 2 : (path.includes(token) ? 1 : 0))
    if (!weight) continue
    hits.push(token)
    score += weight
  }
  return { ...candidate, hits, score }
}

function hostsFrom(urls) {
  return new Set((urls || []).map((url) => hostOf(normalizeHuntUrl(url))).filter(Boolean))
}

function directionTokens(direction) {
  const text = String(direction || '')
  const more = /more like ([^.?\n]+)/i.exec(text)
  const less = /less like ([^.?\n]+)/i.exec(text)
  return {
    preferTokens: briefTokens(more?.[1] || ''),
    avoidTokens: briefTokens(less?.[1] || ''),
  }
}

function applyDirection(candidate, bias) {
  let score = candidate.score
  if (bias.preferHosts.has(candidate.host)) score += 3
  if (bias.avoidHosts.has(candidate.host)) score -= 5
  for (const token of bias.preferTokens) {
    if (candidate.hits.includes(token)) score += 2
  }
  for (const token of bias.avoidTokens) {
    if (`${candidate.title} ${candidate.snippet}`.toLowerCase().includes(token)) score -= 3
  }
  return { ...candidate, score }
}

function dedupe(scored) {
  const kept = []
  const dropped = []
  const ranked = [...scored].sort((a, b) => b.score - a.score || a.url.localeCompare(b.url))
  for (const candidate of ranked) {
    const twin = kept.find((item) => item.url === candidate.url || jaccard(item.title, candidate.title) >= 0.72)
    if (twin) {
      dropped.push({ ...candidate, near: twin.title || twin.host || 'a closer match' })
      continue
    }
    kept.push(candidate)
  }
  return { kept, dropped }
}

function whyLine(role, candidate) {
  const named = candidate.hits.slice(0, 3).join(', ')
  if (role === 'safe') return `Safe fit — the page names ${named}.`
  if (role === 'stretch') return `Stretch — a thinner match (${named}).`
  if (role === 'surprise') return `Surprise — another angle on the brief (${named}).`
  return `Near miss — close to ${candidate.near || 'a keeper'}.`
}

const ROLE_WORD = Object.freeze({ safe: 'Safe fit', stretch: 'Stretch', surprise: 'Surprise', near: 'Near miss' })
const SHORT_WHY_MAX = 60

/** The caption's why: the role word and the brief words the page names, ≤ 60 characters. */
export function shortWhy(role, hits = []) {
  const word = ROLE_WORD[role] || 'Fit'
  const named = role === 'near' ? '' : hits.slice(0, 3).join(', ')
  const text = named ? `${word}: ${named}` : word
  return text.length <= SHORT_WHY_MAX ? text : `${text.slice(0, SHORT_WHY_MAX - 1).replace(/[,\s]+\S*$/, '')}…`
}

/** Full why for Em, short why and site name for the caption under the picture. */
function described(candidate, role, group) {
  return {
    ...candidate,
    role,
    group,
    why: whyLine(role, candidate),
    shortWhy: shortWhy(role, candidate.hits),
    site: siteName(candidate.title, candidate.url),
  }
}

/** A near miss moved into a keeper's slot: it takes the keeper's role and group, with its own why. */
export function promoteNearMiss(miss, keeper) {
  const { near: _near, ...candidate } = miss
  return described({ ...candidate, hits: candidate.hits || [] }, keeper.role, keeper.group)
}

function lessonLabel(candidate, tokens) {
  if (candidate.role === 'surprise') {
    const extras = words(candidate.title).filter((word) => !tokens.includes(word) && !STOP.has(word))
    return titleCase(extras[extras.length - 1] || 'surprise')
  }
  return candidate.group || 'Fit'
}

function assignGroups(keepers, tokens) {
  const freq = new Map()
  for (const keeper of keepers) {
    if (keeper.role === 'surprise') continue
    for (const hit of keeper.hits) freq.set(hit, (freq.get(hit) || 0) + 1)
  }
  return keepers.map((keeper) => {
    if (keeper.role === 'surprise') return described(keeper, 'surprise', lessonLabel(keeper, tokens))
    const hits = keeper.hits.length ? keeper.hits : ['fit']
    const rarest = [...hits].sort((a, b) => (
      (freq.get(a) || 0) - (freq.get(b) || 0)
      || hits.lastIndexOf(b) - hits.lastIndexOf(a)
      || a.localeCompare(b)
    ))[0]
    return described(keeper, keeper.role, titleCase(rarest))
  })
}

/** Best page per site (ranked input), so one site never fills several slots. `others` are the site's other pages. */
function onePerSite(ranked) {
  const seen = new Set()
  const unique = []
  const others = []
  for (const candidate of ranked) {
    const site = siteOf(candidate.url)
    if (seen.has(site)) {
      others.push(candidate)
      continue
    }
    seen.add(site)
    unique.push(candidate)
  }
  return { unique, others, repeats: others.length }
}

/**
 * Other pages of a keeper's site (ranked), each marked as a near miss. When a
 * keeper's picture misses the frame, the hunt swaps to one of these first if
 * it was opened: airtable.com/pricing before another site.
 */
function siblingPages(pool, keepers) {
  const sites = new Set(keepers.map((keeper) => siteOf(keeper.url)))
  const taken = new Set(keepers.map((keeper) => keeper.url))
  return pool
    .filter((candidate) => sites.has(siteOf(candidate.url)) && !taken.has(candidate.url) && candidate.score > 0)
    .map((candidate) => described({ ...candidate, near: candidate.near || 'a keeper' }, 'near', 'Near misses'))
}

// A brief word that at least half the on-brief pages name in their title is the subject of the set.
const CORE_SHARE = 0.5
const CORE_MIN_PAGES = 4
// A page that names none of the subject words keeps this share of its score.
const OFF_CORE_WEIGHT = 0.5

/**
 * The brief words most on-brief pages share in their titles: "pricing" in a
 * hunt for pricing pages. Each word is weighed by how many pages carry it, so
 * a word every result names is the subject and a rare one is a side word.
 * Empty when the field is small or no word is shared that widely.
 */
export function coreTokens(scored, tokens) {
  const onBrief = scored.filter((candidate) => candidate.hits?.length)
  if (onBrief.length < CORE_MIN_PAGES) return []
  const titled = (token) => onBrief.filter((candidate) => String(candidate.title || '').toLowerCase().includes(token)).length
  return tokens.filter((token) => titled(token) / onBrief.length >= CORE_SHARE)
}

/**
 * Demote a page that names one side word of the brief and none of its
 * subject ("tools" on an integrations page, in a hunt for pricing pages)
 * below the pages that name the subject: its score is halved and it is
 * marked `offCore`. A page naming two or more brief words stays as it is.
 */
export function weighBySubject(scored, tokens) {
  const core = coreTokens(scored, tokens)
  if (!core.length) return scored
  return scored.map((candidate) => {
    const hits = candidate.hits || []
    if (hits.length !== 1 || core.includes(hits[0])) return candidate
    return { ...candidate, score: candidate.score * OFF_CORE_WEIGHT, offCore: true }
  })
}

/**
 * Pages that name the brief's subject, then the off-subject ones, each in
 * their own order. Roundups only when nothing else is left.
 */
function onSubjectFirst(list) {
  const real = list.filter((candidate) => !candidate.roundup)
  const pool = real.length ? real : list
  return [...pool.filter((candidate) => !candidate.offCore), ...pool.filter((candidate) => candidate.offCore)]
}

/**
 * The surprise still names the brief (score above 0); it prefers a page that
 * adds a brief word the safe fits do not. Null when no page qualifies.
 */
function takeSurprise(later, safe) {
  const seen = new Set(safe.flatMap((candidate) => candidate.hits))
  const positive = onSubjectFirst(later.filter((candidate) => candidate.score > 0))
  const onSubject = positive.filter((candidate) => !candidate.offCore)
  const pool = onSubject.length ? onSubject : positive
  const pick = pool.find((candidate) => candidate.hits.some((hit) => !seen.has(hit)))
    || pool[pool.length - 1]
  if (!pick) return null
  later.splice(later.indexOf(pick), 1)
  return pick
}

/**
 * The stretch: a thinner match — one brief word if there is one, else the
 * on-brief page that names the fewest. Null when no page names the brief.
 */
function takeStretch(later) {
  const positive = onSubjectFirst(later.filter((candidate) => candidate.score > 0))
  const onSubject = positive.filter((candidate) => !candidate.offCore)
  const pool = onSubject.length ? onSubject : positive
  const pick = pool.find((candidate) => candidate.hits.length <= 1)
    || [...pool].sort((a, b) => a.hits.length - b.hits.length || a.score - b.score)[0]
  if (!pick) return null
  later.splice(later.indexOf(pick), 1)
  return pick
}

function padRemainingKeepers(safe, later, targetCount) {
  while (safe.length < targetCount && later.length && later[0].score > 0) {
    safe.push(later.shift())
  }
}

/** Safe fits, one stretch, one surprise — all with some relevance to the brief. */
function draftKeepers(ranked, maxKeepers = HUNT_LIMITS.maxKeepers) {
  // Roundups go last, so they become keepers only when nothing else is left.
  const unique = [...ranked.filter((candidate) => !candidate.roundup), ...ranked.filter((candidate) => candidate.roundup)]
  const safeCap = maxKeepers <= 2 ? maxKeepers : Math.max(3, maxKeepers - 2)
  const safe = []
  const later = []
  for (const candidate of unique) {
    if (safe.length < safeCap && candidate.score >= 4 && candidate.hits.length >= 2) safe.push(candidate)
    else later.push(candidate)
  }
  padRemainingKeepers(safe, later, Math.min(2, maxKeepers))
  const stretch = maxKeepers > safe.length ? takeStretch(later) : null
  const extraCount = stretch ? 1 : 0
  const surprise = maxKeepers > safe.length + extraCount ? takeSurprise(later, safe) : null
  if (maxKeepers > HUNT_LIMITS.maxKeepers) {
    padRemainingKeepers(safe, later, maxKeepers - extraCount - (surprise ? 1 : 0))
  }
  const drafted = [
    ...safe.map((candidate) => ({ ...candidate, role: 'safe' })),
    ...(stretch ? [{ ...stretch, role: 'stretch' }] : []),
    ...(surprise ? [{ ...surprise, role: 'surprise' }] : []),
  ]
  return { drafted, later }
}

/** Near misses: on-brief or near-duplicate pages, never a site already on the board. */
function pickNearMisses(pool, keepers, max) {
  const used = new Set(keepers.map((keeper) => siteOf(keeper.url)))
  const near = []
  for (const candidate of pool) {
    if (near.length >= max) break
    const site = siteOf(candidate.url)
    if (used.has(site) || (candidate.score <= 0 && !candidate.near)) continue
    used.add(site)
    near.push(described(
      candidate.near ? candidate : { ...candidate, near: 'a keeper' },
      'near',
      'Near misses',
    ))
  }
  return near
}

// A roundup ("18 museum websites") keeps this share of its score when the
// subject is a site: it can still be a near miss, but the sites it features win.
const ROUNDUP_WEIGHT = 0.25

/** A roundup keeps a quarter of a positive score; a negative score (an avoided host) is never raised. */
function demoted(candidate) {
  const score = candidate.score > 0 ? candidate.score * ROUNDUP_WEIGHT : candidate.score
  return { ...candidate, score, roundup: true }
}

// A page whose address names the hunted section (/pricing) gains this much.
const SECTION_PAGE_BONUS = 3

const PRODUCT_PATH_RE = /\/(products?|items?|shop\/g|pd)\//i
const BARE_HOME_RE = /^\/([a-z]{2}(?:-[a-z]{2})?\/?)?$/i

/** When hunting images/products, boost real product pages above bare store homepages. */
function productPathAdjustment(candidate, siteHunt) {
  if (!siteHunt?.productFrame || candidate.score <= 0) return candidate
  const path = pathOf(candidate.url)
  if (PRODUCT_PATH_RE.test(path)) return { ...candidate, score: candidate.score + 2 }
  if (siteHunt.demoteHome && (!path || BARE_HOME_RE.test(path))) {
    return { ...candidate, score: Math.max(0.5, candidate.score - 2), offCore: true }
  }
  return candidate
}

/**
 * When the subject is a site (`siteHunt`), a page about the subject (a
 * roundup, a guide, an article) is demoted and marked `roundup`, and for a
 * named section a page at /pricing gains a bonus. For the image frame, a UI
 * screen gallery (its picture is a screenshot of a web page) is demoted,
 * unless the brief itself asks for screens, and real product paths beat homepages.
 */
function weighRoundup(candidate, siteHunt) {
  const adjusted = productPathAdjustment(candidate, siteHunt)
  if (siteHunt?.screens && isScreenGallery(adjusted)) return demoted(adjusted)
  if (!siteHunt?.on) return adjusted
  const about = siteHunt.strict ? isAboutTheSubject : isRoundup
  if (adjusted.from !== 'roundup' && about(adjusted, siteHunt.section)) return demoted(adjusted)
  if (adjusted.score > 0 && namesSection(adjusted.url, siteHunt.section)) {
    return { ...adjusted, score: adjusted.score + SECTION_PAGE_BONUS }
  }
  return adjusted
}

function hasEnoughNonHomeCandidates(candidates) {
  let count = 0
  for (const candidate of candidates) {
    const url = normalizeHuntUrl(candidate?.url)
    if (!url) continue
    const path = pathOf(url)
    if (path && !BARE_HOME_RE.test(path)) count += 1
    if (count >= 3) return true
  }
  return false
}

function scoreCandidates(candidates, tokens, bias, siteHunt = null) {
  const effectiveSiteHunt = siteHunt?.productFrame
    ? { ...siteHunt, demoteHome: hasEnoughNonHomeCandidates(candidates) }
    : siteHunt
  return candidates
    .map((candidate) => {
      const url = normalizeHuntUrl(candidate.url)
      if (!url) return null
      return weighRoundup(applyDirection(scoreOne({
        ...candidate,
        url,
        host: candidate.host || hostOf(url),
        from: candidate.from || 'search',
        title: candidate.title || '',
        snippet: candidate.snippet || '',
      }, tokens), bias), effectiveSiteHunt)
    })
    .filter(Boolean)
}

/**
 * Pick the range from candidates that already exist.
 * `prefer` and `avoid` only reweight. They never add a URL.
 * Utility pages (privacy, consent, subscribe, sign in …) and off-brief
 * followed links are left out; each site appears once across keepers and
 * near misses. With too few good pages the board is short, never padded.
 */
export function selectReferenceBoard({
  brief,
  candidates = [],
  direction = '',
  prefer = [],
  avoid = [],
  limits = {},
  capBounds,
  siteHunt = null,
} = {}) {
  const caps = clampHuntLimits(limits, capBounds)
  const tokens = briefTokens(brief)
  const bias = {
    ...directionTokens(direction),
    preferHosts: hostsFrom(prefer),
    avoidHosts: hostsFrom(avoid),
  }
  const scored = scoreCandidates(candidates, tokens, bias, siteHunt)
  const usable = weighBySubject(
    scored.filter((candidate) => !isJunkCandidate(candidate, tokens) && isOnBriefLink(candidate, tokens)),
    tokens,
  )
  const { kept, dropped } = dedupe(usable)
  const { unique, others, repeats } = onePerSite(kept)
  const { drafted, later } = draftKeepers(unique, caps.maxKeepers)
  const keepers = assignGroups(drafted.slice(0, caps.maxKeepers), tokens)
  const nearMisses = pickNearMisses([...dropped, ...later], keepers, caps.maxNearMisses)
  // On-brief pages past the near misses: a keeper that does not hold the frame
  // can swap to one of these when the hunt already opened it. Never opened for this.
  const reserve = pickNearMisses([...dropped, ...later], [...keepers, ...nearMisses], RESERVE_MAX)
  const siblings = siblingPages([...others, ...dropped], keepers)

  return {
    keepers,
    nearMisses,
    reserve,
    siblings,
    cast: scored.length,
    dropped: dropped.length,
    junk: scored.length - usable.length,
    repeats,
    relevant: unique.filter((candidate) => candidate.score > 0).length,
    short: keepers.length < caps.maxKeepers,
    groups: [...new Set(keepers.map((keeper) => keeper.group))],
    ask: HUNT_ASK,
    tokens,
  }
}

/** Link text can carry inline CSS from an SVG label; keep only the words. */
function cleanText(text) {
  return String(text || '').replace(/[^{}]*\{[^}]*\}/g, ' ').replace(/\s+/g, ' ').trim()
}

function remember(map, row, from) {
  const url = normalizeHuntUrl(row?.url || row?.href)
  if (!url || map.has(url)) return false
  map.set(url, {
    url,
    title: cleanText(row.title || row.text || ''),
    snippet: row.content || row.snippet || '',
    from,
    host: hostOf(url),
  })
  return true
}

/** Run the searches in order until the candidate cap or the time runs out: { byUrl, searches }. */
async function searchCandidates(queries, { search, caps, timedOut }) {
  const byUrl = new Map()
  let searches = 0
  for (const query of queries) {
    if (timedOut() || byUrl.size >= caps.maxCandidates) break
    searches += 1
    const found = await search(query)
    for (const row of found?.results || []) {
      remember(byUrl, row, 'search')
      if (byUrl.size >= caps.maxCandidates) break
    }
  }
  return { byUrl, searches }
}

/** Add the on-brief, non-utility links of captured pages as candidates, up to `max`. */
function rememberLinks(byUrl, pages, { tokens, max }) {
  for (const page of pages || []) {
    for (const link of page.outlinks || []) {
      if (byUrl.size >= max) return
      const row = { url: link.href, title: link.text || '', from: 'link' }
      if (isJunkCandidate(row, tokens) || !isOnBriefLink(row, tokens)) continue
      remember(byUrl, row, 'link')
    }
  }
}

/**
 * How strictly the hunt prefers sites to pages about them. Window and a named
 * section want the site itself, so guides and articles are demoted too; the
 * full page and the default frame demote only roundups (a longread is an article).
 */
const SCREEN_WORDS = new Set(['ui', 'ux', 'screen', 'screens', 'app', 'apps', 'website', 'websites', 'web', 'interface', 'landing', 'page', 'pages'])
const SITE_HOME_WORDS = new Set(['site', 'sites', 'homepage', 'homepages', 'website', 'websites', 'landing'])

function siteHuntFor(held, siteFrame, tokens = []) {
  const named = held.frame === 'section' && held.section && held.section !== DEFAULT_SECTION
  const imageMode = held.frame === 'image'
  return {
    on: siteFrame,
    strict: held.frame === 'window' || Boolean(named),
    section: named ? held.section : null,
    screens: imageMode && !tokens.some((token) => SCREEN_WORDS.has(token)),
    productFrame: imageMode && !tokens.some((token) => SITE_HOME_WORDS.has(token)),
  }
}

/** Up to `room` cast URLs not yet captured, in order. */
function unopened(urls, { room, captures, byUrl }) {
  const next = []
  for (const url of urls) {
    if (next.length >= room) break
    const clean = normalizeHuntUrl(url)
    if (!clean || captures.has(clean) || next.includes(clean) || !byUrl.has(clean)) continue
    next.push(clean)
  }
  return next
}

const REFILL_MAX = 4

function failedCapture(page) {
  return Boolean(page?.status) && page.status !== 'captured' && page.status !== 'partial'
}

/**
 * A designer whose site will not load goes to the next one. When keepers or
 * near misses came back blocked, empty or timed out (not merely unopened), open as many reserve pages (plus
 * one), at most four past the page cap, so the swap has a page to take.
 */
async function refillBlocked(board, { captures, openSome }) {
  const failed = [...board.keepers, ...board.nearMisses].filter((item) => failedCapture(captures.get(item.url))).length
  if (!failed || !board.reserve?.length) return
  await openSome(board.reserve.map((item) => item.url), Math.min(REFILL_MAX, failed + 1))
}

const ROUNDUPS_READ = 3
const ROUNDUP_SITES = 6
const ROUNDUP_EXTRA = 12

/**
 * Read up to three roundups among the search results ("18 museum websites")
 * and add the sites each features as candidates (at most ROUNDUP_EXTRA past
 * the search cast, skipping utility links; the on-brief link-text rule does not
 * apply, since a featured site's link text is its name), the way a designer opens a
 * roundup and visits the sites in it. Each carries the roundup's title as its
 * snippet, so it scores on the brief words the roundup names.
 */
async function followRoundups(byUrl, { readPage, timedOut, siteFrame, max }) {
  if (!siteFrame || typeof readPage !== 'function') return 0
  const roundups = [...byUrl.values()].filter((candidate) => candidate.from === 'search' && isRoundup(candidate)).slice(0, ROUNDUPS_READ)
  if (!roundups.length || timedOut()) return 0
  const pages = await Promise.all(roundups.map((roundup) => readPage(roundup.url).catch(() => '')))
  let added = 0
  pages.forEach((html, index) => {
    const roundup = roundups[index]
    for (const link of roundupLinks(html, roundup.url, { max: ROUNDUP_SITES })) {
      if (added >= ROUNDUP_EXTRA || byUrl.size >= max) return
      const row = { url: link.href, title: link.text, content: roundup.title }
      if (isJunkCandidate(row)) continue
      if (remember(byUrl, row, 'roundup')) {
        byUrl.get(normalizeHuntUrl(link.href)).via = roundup.url
        added += 1
      }
    }
  })
  return added
}

/**
 * Search, optionally follow links from the first captures, then open the
 * keepers and the near misses. Every opened URL was in a search result or
 * on a page that was itself opened that way.
 */
const MAX_UNOPENED_EXPOSED = 8

function resolvedHuntCaps(limits, count) {
  const n = Number(count)
  if (!Number.isFinite(n) || n < 1) return { caps: clampHuntLimits(limits), capBounds: undefined }
  const reqKeepers = Math.max(1, Math.min(9, Math.round(n)))
  const callerKeepers = Number(limits?.maxKeepers)
  const callerPages = Number(limits?.maxPages)
  const maxKeepers = Number.isFinite(callerKeepers) && callerKeepers > 0 ? Math.min(reqKeepers, callerKeepers) : reqKeepers
  const targetPages = Math.min(12, Math.max(HUNT_LIMITS.maxPages, maxKeepers + 3))
  const maxPages = Number.isFinite(callerPages) && callerPages > 0 ? Math.min(targetPages, callerPages) : targetPages
  const capBounds = { maxKeepersCap: 9, maxPagesCap: 12 }
  return { caps: clampHuntLimits({ ...limits, maxKeepers, maxPages }, capBounds), capBounds }
}

function unopenedCandidatesOf(board, opened) {
  const seen = new Set(opened)
  return [...(board.nearMisses || []), ...(board.reserve || [])]
    .filter((item) => item?.url && !seen.has(item.url) && (item.score > 0 || item.near))
    .slice(0, MAX_UNOPENED_EXPOSED)
    .map((item) => ({ url: item.url, title: item.title || '', site: item.site || '', score: item.score || 0 }))
}

export async function runReferenceHunt({
  brief,
  queries,
  count,
  direction = '',
  prefer = [],
  avoid = [],
  search,
  capture,
  limits,
  frame,
  section,
  readPage,
  now = () => Date.now(),
} = {}) {
  if (typeof search !== 'function') return { error: 'Search is not available for this hunt.' }
  if (typeof capture !== 'function') return { error: 'Capture is not available for this hunt.' }
  const { caps, capBounds } = resolvedHuntCaps(limits, count)
  const held = normalizeHuntFrame(frame, section)
  const accepted = acceptQueries(queries, caps.maxSearchCalls)
  if (accepted.error) return { error: accepted.error }
  const tokens = briefTokens(brief)
  if (!tokens.length) return { error: 'The brief needs a few concrete words.' }
  const captureOptions = captureOptionsForFrame(held, { tokens })

  const started = now()
  const timedOut = () => now() - started > caps.maxMs
  const { byUrl, searches } = await searchCandidates(accepted.queries, { search, caps, timedOut })
  if (!byUrl.size) {
    return {
      error: foundError(searches) || 'Search returned no pages. Do not invent a URL.',
      searches,
    }
  }

  // When the subject is a site (window, section, full page), a roundup is a
  // pointer to the real ones: read it and add the sites it features.
  const siteFrame = held.frame !== 'image'
  const fromRoundups = await followRoundups(byUrl, { readPage, timedOut, siteFrame, max: caps.maxCandidates + ROUNDUP_EXTRA })

  const opened = []
  const captures = new Map()
  async function openSome(urls, room = caps.maxPages - opened.length) {
    const next = unopened(urls, { room, captures, byUrl })
    if (!next.length || timedOut()) return []
    opened.push(...next)
    const pages = await capture(next, { ...captureOptions })
    for (const page of pages || []) {
      const key = normalizeHuntUrl(page.finalUrl || page.url) || page.url
      if (key) captures.set(key, page)
      if (page.url) captures.set(page.url, page)
    }
    return pages || []
  }

  if (byUrl.size < caps.minCast && !timedOut()) {
    // Leave room in the page cap to open every keeper, so none lands without a picture.
    const follow = Math.min(caps.maxFollow, Math.max(0, caps.maxPages - caps.maxKeepers))
    const seed = [...byUrl.values()].slice(0, follow).map((item) => item.url)
    rememberLinks(byUrl, await openSome(seed), { tokens, max: caps.maxCandidates })
  }

  const board = selectReferenceBoard({
    brief,
    candidates: [...byUrl.values()],
    direction,
    prefer,
    avoid,
    limits: caps,
    capBounds,
    siteHunt: siteHuntFor(held, siteFrame, tokens),
  })
  const wanted = [...board.keepers, ...board.nearMisses].map((item) => item.url)
  await openSome(wanted)
  await refillBlocked(board, { captures, openSome })

  return {
    ...board,
    searches,
    fromRoundups,
    opened,
    unopenedCandidates: unopenedCandidatesOf(board, opened),
    elapsedMs: now() - started,
    caps,
    captures,
    frame: held,
    thin: byUrl.size < caps.minCast || board.short,
  }
}

function foundError(searches) {
  return searches ? '' : 'Search returned no pages. Do not invent a URL.'
}
