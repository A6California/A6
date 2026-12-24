/**
 * Roundups: "18 stunning museum websites", "Pricing page examples", a
 * template gallery. A designer does not pin the roundup itself. They open it
 * and visit the sites it features. This module spots a roundup by its title
 * or address, and reads the sites it links to so the hunt can open those.
 */

const COUNTED = /\b\d{1,3}\+?\s+(?:[a-z'’-]+\s+){0,4}(examples?|websites?|sites|designs?|ideas|inspirations?|pages|homepages|layouts|templates|footers?|headers?)\b/i
const RANKED = /\b(best|top|inspiring|stunning|beautiful|great|creative|favou?rite)\b.{0,40}\b(examples|websites|sites|designs|pages|homepages|layouts|footers)\b/i
const GALLERY_TITLE = /\b(examples|inspiration|showcase|gallery|templates?|roundup|curated collection)\b/i
const GALLERY_PATH = /(^|\/)(blog|blogs|inspiration|examples|gallery|galleries|showcase|templates?|articles?|insights|resources|guides?|news|posts?)(\/|$)/i

/**
 * A page about the subject rather than one of it: a counted or ranked list,
 * a gallery or template page, or a blog post whose title says "examples".
 */
export function isRoundup(candidate = {}) {
  const title = String(candidate.title || '')
  let path = ''
  try {
    path = new URL(candidate.url).pathname.toLowerCase()
  } catch {
    return false
  }
  const slug = path.replace(/[-_/]+/g, ' ')
  if (COUNTED.test(title) || COUNTED.test(slug)) return true
  if (RANKED.test(title) || RANKED.test(slug)) return true
  if (GALLERY_TITLE.test(title) && (GALLERY_PATH.test(path) || /examples|inspiration/i.test(title))) return true
  return /(^|\/)(examples|inspiration)(\/|$)/.test(path)
}

const ADVICE_TITLE = /\b(how to|guide to|ultimate guide|page guide|tips for|what is|ways to|lessons|learn from|build an? |anatomy of|best practices|tracker|checklist|explained|case study)\b/i
const LONG_SLUG_WORDS = 4

function safeDecode(text) {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

function lastSegmentWords(path) {
  const last = path.split('/').filter(Boolean).pop() || ''
  return safeDecode(last).split(/[-_]+/).filter((word) => /[a-z]/i.test(word)).length
}

/**
 * A page about the subject rather than one of it: a roundup, a guide or
 * how-to, a template, or an article (a long slug such as
 * /designing-the-new-wired-article-pages, unless it names the `section`).
 * Used when the subject is a site, so the hunt prefers the sites themselves.
 */
export function isAboutTheSubject(candidate = {}, section = null) {
  if (isRoundup(candidate)) return true
  let path = ''
  try {
    path = new URL(candidate.url).pathname.toLowerCase()
  } catch {
    return false
  }
  if (/template|(^|\/)sections?(\/|$)/.test(path) || ADVICE_TITLE.test(String(candidate.title || ''))) return true
  // A long slug reads as an article, unless the address names the section: /pricing-and-plans-for-teams.
  return lastSegmentWords(path) >= LONG_SLUG_WORDS && !namesSection(candidate.url, section)
}

const ARTICLE_PARENTS = new Set(['blog', 'blogs', 'news', 'articles', 'article', 'posts', 'post', 'insights', 'resources', 'guides', 'learn'])

/** A page whose address names the section ("/pricing", "/plans") for a section hunt. */
export function namesSection(url, section) {
  if (!section) return false
  let path = ''
  try {
    path = new URL(url).pathname.toLowerCase()
  } catch {
    return false
  }
  const words = section === 'pricing' ? ['pricing', 'plans', 'price', 'prices'] : [section, `${section}s`]
  // "/pricing", "/pricing/teams", "/pricing-and-plans", a top-level "/pricing-for-teams";
  // never under a blog or news path, and never a bare "and".
  const segments = path.split('/').filter(Boolean)
  if (segments.some((segment) => ARTICLE_PARENTS.has(segment))) return false
  const parts = (segment) => segment.split(/[-_]/).filter(Boolean)
  if (segments.length === 1 && words.includes(parts(segments[0])[0])) return true
  return segments.some((segment) => parts(segment).some((word) => words.includes(word))
    && parts(segment).every((word) => words.includes(word) || word === 'and'))
}

const SCREEN_TITLE = /\b(web|website|landing|app|mobile|ios|android|ui|ux)\s+(product\s+)?(page|screens?|design|ui|interface)s?\b|\b(app|ui|ux|mobile|web)\s+screens?\b|\bui (kit|design|inspiration)\b/i
const SCREEN_PATH = /(^|\/)(screens|flows)(\/|$)/i

/**
 * A UI screen gallery (a page of web or app screenshots, such as
 * "adidas Web Product Page containing Gallery"): in an image hunt its
 * picture is a screenshot of a page, not a photo of the thing.
 */
export function isScreenGallery(candidate = {}) {
  let path = ''
  try {
    path = new URL(candidate.url).pathname
  } catch {
    return false
  }
  return SCREEN_PATH.test(path) || SCREEN_TITLE.test(String(candidate.title || ''))
}

const NOT_A_NAME = /^(read|learn|see|view|visit|click|more|here|source|link|website|home|share|tweet|pin|subscribe|sign|log|download|get|try|buy|book|contact|privacy|terms|cookie|image|photo|credit|via|https?:)/i
const SHARE_HOSTS = /(^|\.)(facebook|twitter|x|linkedin|pinterest|instagram|youtube|tiktok|reddit|t|bit|wa|whatsapp|telegram|google|apple|play\.google|wordpress|gravatar|cloudflare|amazon|amzn|medium|substack|github|gitlab|figma|dribbble|behance|wikipedia|wikimedia|archive|ko-fi|patreon|paypal|stripe|shopify|wix|squarespace|webflow|framer|elementor|themeforest|envato|unsplash|pexels|shutterstock|gettyimages|adobe|canva|w3|schema|jsdelivr|googleapis|gstatic)\.[a-z.]+$/i

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return ''
  }
}

const SHARED_HOSTS = /\.(github\.io|vercel\.app|netlify\.app|framer\.website|framer\.app|webflow\.io|pages\.dev|carrd\.co|wixsite\.com|squarespace\.com)$/

function siteKey(host) {
  if (SHARED_HOSTS.test(host)) return host
  const parts = host.split('.')
  if (parts.length <= 2) return host
  const tail = parts.slice(-2).join('.')
  return /^(co|com|org|net|ac|gov|edu)\.[a-z]{2}$/.test(tail) ? parts.slice(-3).join('.') : tail
}

/** A share button or tool vendor's own domain; a site hosted on webflow.io or vercel.app is not one. */
function isVendor(host) {
  return SHARE_HOSTS.test(host) && !SHARED_HOSTS.test(host)
}

function decode(text) {
  return String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&#0?39;|&apos;|&#8217;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"').replace(/&nbsp;|&#160;/g, ' ').replace(/&#8211;|&ndash;/g, '–')
    .replace(/&[a-z]+;|&#\d+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const NAMED_ENTITIES = Object.freeze({ amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', sol: '/', num: '#', equals: '=', quest: '?' })

/** An href with its HTML entities turned back into characters (&#38; → &, &amp; → &). */
function decodeHref(raw) {
  return String(raw || '').trim()
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (whole, name) => NAMED_ENTITIES[name.toLowerCase()] ?? whole)
}

/** The link without its hash or tracking parameters (utm_*, ref, via, source). */
function cleanLink(href) {
  const url = new URL(href)
  url.hash = ''
  for (const key of [...url.searchParams.keys()]) if (/^(utm_|ref$|ref_|via$|source$)/i.test(key)) url.searchParams.delete(key)
  return url.toString()
}

/** Link text that reads as a site's name: one to nine words, not a call to action, not a question or number. */
function readsAsName(text) {
  const words = text.split(/\s+/).filter(Boolean)
  if (!words.length || words.length > 9 || text.length < 3) return false
  return !NOT_A_NAME.test(text) && !/[?!]$/.test(text) && !/^\d+$/.test(text)
}

/** { href, text, site } for one anchor match, or null when it is not an http(s) link. */
function anchorLink(match, baseUrl) {
  const raw = match[1] ?? match[2] ?? match[3] ?? ''
  let href = ''
  try {
    href = new URL(decodeHref(raw), baseUrl).toString()
  } catch {
    return null
  }
  if (!/^https?:/i.test(href)) return null
  const host = hostOf(href)
  return host ? { href, host, site: siteKey(host), text: decode(match[4]) } : null
}

/**
 * The sites a roundup features, in page order: off-site links whose text
 * reads as a name ("The Heckscher Museum of Art", "Linear"), one per site,
 * never a share button, a tool vendor or the roundup's own site. A link to a
 * site's home page is kept as the home page; a deep link as written.
 */
export function roundupLinks(html, baseUrl, { max = 8 } = {}) {
  const own = siteKey(hostOf(baseUrl))
  const found = []
  const seen = new Set([own])
  const anchor = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi
  let match
  while ((match = anchor.exec(String(html || ''))) && found.length < max) {
    const link = anchorLink(match, baseUrl)
    if (!link || seen.has(link.site) || isVendor(link.host) || !readsAsName(link.text)) continue
    seen.add(link.site)
    found.push({ href: cleanLink(link.href), text: link.text })
  }
  return found
}
