/**
 * Cookie banners and promo pop-ups, cleared before a shot.
 *
 * A designer closes the cookie banner before taking a screenshot. So does
 * capture: first it clicks the most modest button in a consent box (reject,
 * necessary only, close, then accept), then it hides what still covers the
 * page: a consent vendor's own box (OneTrust, Transcend, Cookiebot …; its
 * banner can sit in a closed shadow root no click reaches), a fixed or sticky
 * layer over 8% of the window that talks about cookies, privacy, a
 * newsletter or a discount, and any open dialog. A body
 * scroll lock left by the dialog is lifted.
 *
 *   - `collectConsentButtons`, `collectPopupLayers`, `clickMarkedButton` and `hidePopupLayers` run
 *     in the page (Playwright serializes them), so they use nothing outside
 *     their own body. They measure and mark; they do not choose.
 *   - `pickConsentButton` and `popupLayerIds` are plain Node and choose.
 */

const VIEW = Object.freeze({ width: 1440, height: 900 })
const CLICK_SETTLE_MS = 450

/** Button words, most modest first. A settings or "more" button is never pressed. */
const BUTTON_RANKS = Object.freeze([
  { score: 4, re: /\b(reject|decline|deny|refuse|disagree)\b|necessary only|essential only|only (necessary|essential|required)|(use|allow) (only )?(necessary|essential|required)|continue without/i },
  { score: 3, re: /^(close|dismiss|no,? thanks?|not now|maybe later|×|✕|x)$|\bclose\b|\bdismiss\b|no thanks/i },
])
const NEVER_PRESS = /settings|preferences|manage|customi[sz]e|options|more info|learn more|details|policy|vendors|partners|sign ?up|subscribe|shop|buy|log ?in|sign ?in/i

/** Score for one consent button's label: 4 reject, 3 close, 0 never. Accept is never pressed; the box is hidden instead. */
export function consentButtonScore(text) {
  const label = String(text || '').replace(/\s+/g, ' ').trim()
  if (!label || label.length > 48 || NEVER_PRESS.test(label)) return 0
  return BUTTON_RANKS.find((rank) => rank.re.test(label))?.score || 0
}

/** The button to press: the most modest one inside a consent box, or null. */
export function pickConsentButton(buttons = []) {
  let best = null
  let bestScore = 0
  for (const button of buttons) {
    const score = consentButtonScore(button?.text)
    if (score > bestScore) {
      best = button
      bestScore = score
    }
  }
  return best
}

const POPUP_WORDS = /cookie|consent|privacy|gdpr|newsletter|sign ?up|subscribe|\d+\s?% off|% off|discount|first order|join (our|the) (list|club)|unlock/i
const CONSENT_WORDS = /cookie|consent|privacy|gdpr/i
// A layer with more text than this is the page (an app shell), not a pop-up.
const MAX_POPUP_TEXT = 1500
const MAX_DIALOG_TEXT = 4000
const MIN_COVER = 0.08
const MIN_DIALOG_COVER = 0.02

/** A sticky header along the top: kept unless it is itself a cookie bar. */
function isTopBar(layer) {
  return (Number(layer.top) || 0) <= 12 && (Number(layer.height) || 0) <= 160
}

/**
 * True when a measured layer is a pop-up to hide: an open dialog, or a fixed
 * or sticky layer over 8% of the window whose words are about cookies,
 * privacy, a newsletter or a discount. The site's own top bar stays.
 */
export function isPopupLayer(layer) {
  if (!layer) return false
  if (layer.vendor) return true
  const text = String(layer.text || '')
  const cover = Number(layer.cover) || 0
  if (layer.dialog) return cover >= MIN_DIALOG_COVER && text.length <= MAX_DIALOG_TEXT
  if (layer.position !== 'fixed' && layer.position !== 'sticky') return false
  if (cover < MIN_COVER || text.length > MAX_POPUP_TEXT || !POPUP_WORDS.test(text)) return false
  // A sticky layer is page content (a plan header saying "save 20%"); only a cookie bar goes.
  if (layer.position === 'sticky' || isTopBar(layer)) return CONSENT_WORDS.test(text)
  return true
}

/** Ids of the layers to hide. */
export function popupLayerIds(layers = []) {
  return layers.filter(isPopupLayer).map((layer) => layer.id)
}

/**
 * In the page: mark the buttons inside consent boxes and return their labels.
 * Consent boxes are the known vendors (OneTrust, Cookiebot, Didomi,
 * Usercentrics, Shopify), anything named cookie or consent, and dialogs that
 * talk about cookies. A link that goes somewhere is never a candidate.
 */
export function collectConsentButtons() {
  const BOXES = [
    '#onetrust-banner-sdk', '#onetrust-consent-sdk', '[id^="CybotCookiebot"]', '#didomi-host', '#didomi-popup',
    '#usercentrics-root', '#usercentrics-cmp-ui', '#shopify-pc__banner', '.shopify-pc__banner',
    '[id*="cookie" i]', '[class*="cookie" i]', '[aria-label*="cookie" i]', '[id*="consent" i]', '[class*="consent" i]',
    '[role="dialog"]', '[role="alertdialog"]', '[aria-modal="true"]',
  ].join(',')
  const DIALOG = '[role="dialog"],[role="alertdialog"],[aria-modal="true"]'
  // A page whose body or wrapper carries a cookie class is not a consent box: a box is short.
  const isBox = (box) => {
    const text = box.innerText || ''
    if (box.closest('[data-a6-capture-hidden]') || text.length > 3000) return false
    return !box.matches(DIALOG) || /cookie|consent|privacy|gdpr/i.test(text)
  }
  const roots = []
  for (const box of document.querySelectorAll(BOXES)) {
    if (!isBox(box)) continue
    roots.push(box)
    if (box.shadowRoot) roots.push(box.shadowRoot)
  }
  const shown = (el) => {
    const rect = el.getBoundingClientRect()
    const cs = window.getComputedStyle(el)
    return rect.width > 0 && rect.height > 0 && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.05
  }
  const goesSomewhere = (el) => (el.tagName === 'A' && !/^(#|javascript:|$)/i.test(String(el.getAttribute('href') || '')))
    || String(el.getAttribute('type') || '').toLowerCase() === 'submit'
    || (el.tagName === 'BUTTON' && el.form && !el.getAttribute('type'))
  const label = (el) => String(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || '')
    .replace(/\s+/g, ' ').trim().slice(0, 60)
  const buttons = []
  const picks = roots.flatMap((root) => [...root.querySelectorAll('button, [role="button"], a, input[type="button"], input[type="submit"]')])
  for (const el of picks) {
    if (buttons.length >= 40) break
    if (goesSomewhere(el) || !shown(el)) continue
    const id = el.getAttribute('data-a6-consent') || `a6-cb-${buttons.length}`
    el.setAttribute('data-a6-consent', id)
    buttons.push({ id, text: label(el) })
  }
  return buttons
}

/**
 * In the page: mark fixed and sticky layers and open dialogs, and return
 * their cover of the window, place and words. `view` is the window size.
 */
export function collectPopupLayers(view) {
  const vw = view?.width || window.innerWidth || 1440
  const vh = view?.height || window.innerHeight || 900
  const cover = (rect) => {
    const w = Math.max(0, Math.min(vw, rect.right) - Math.max(0, rect.left))
    const h = Math.max(0, Math.min(vh, rect.bottom) - Math.max(0, rect.top))
    return (w * h) / (vw * vh)
  }
  const DIALOG = '[role="dialog"],[role="alertdialog"],[aria-modal="true"]'
  // Consent vendors' own hosts. Their banner can sit in a closed shadow root
  // that no click reaches, so the host itself is hidden, whatever its size.
  const VENDORS = [
    '#transcend-consent-manager', '#transcend-shadow-root', '#onetrust-consent-sdk', '#CybotCookiebotDialog', '#usercentrics-root',
    '#usercentrics-cmp-ui', '#didomi-host', '#truste-consent-track', '#shopify-pc__banner', '.osano-cm-window', '#cookiescript_injected',
  ].join(',')
  const hidden = (el, cs, rect) => el.hasAttribute('data-a6-capture-hidden') || cs.display === 'none'
    || cs.visibility === 'hidden' || !(rect.width > 0 && rect.height > 0)
  const mark = (el, fresh) => {
    const id = el.getAttribute('data-a6-popup') || fresh
    el.setAttribute('data-a6-popup', id)
    return id
  }
  // One fixed or sticky layer or open dialog, measured and marked; null for anything else.
  const measureLayer = (el, index) => {
    const cs = window.getComputedStyle(el)
    if (el.matches(VENDORS) && !el.hasAttribute('data-a6-capture-hidden')) return { id: mark(el, `a6-pop-v${index}`), vendor: true, text: '' }
    const dialog = el.matches(DIALOG)
    if (!dialog && cs.position !== 'fixed' && cs.position !== 'sticky') return null
    const rect = el.getBoundingClientRect()
    if (hidden(el, cs, rect)) return null
    const id = mark(el, `a6-pop-${index}-${Math.round(rect.top)}`)
    const text = String(el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 4001)
    return { id, position: cs.position, dialog, cover: cover(rect), top: rect.top, height: rect.height, text }
  }
  const layers = []
  // Vendor hosts first: some sit outside <body>, straight under <html>.
  const nodes = [...document.querySelectorAll(VENDORS), ...(document.body ? document.body.querySelectorAll('*') : [])]
  for (const el of nodes) {
    if (layers.length >= 60) break
    const layer = measureLayer(el, layers.length)
    if (layer) layers.push(layer)
  }
  return layers
}

/** In the page: press one marked consent button. */
export function clickMarkedButton(id) {
  const el = document.querySelector(`[data-a6-consent="${id}"]`)
  if (!el) return false
  el.click()
  return true
}

/** In the page: hide the marked layers and lift a scroll lock on html and body. */
export function hidePopupLayers(ids) {
  for (const id of ids || []) {
    const el = document.querySelector(`[data-a6-popup="${id}"]`)
    if (!el) continue
    el.setAttribute('data-a6-capture-hidden', '')
    el.style.setProperty('display', 'none', 'important')
    el.style.setProperty('visibility', 'hidden', 'important')
  }
  const LOCK = /(no-?scroll|scroll-?lock|modal-open|overflow-hidden|prevent-body-scroll\w*|disable-scroll|body-lock|is-locked)/gi
  for (const el of [document.documentElement, document.body]) {
    if (!el) continue
    el.className = String(el.className || '').replace(LOCK, ' ').trim()
    const cs = window.getComputedStyle(el)
    if (cs.overflowY === 'hidden' || cs.overflow === 'hidden') el.style.setProperty('overflow', 'visible', 'important')
    if (el === document.body && cs.position === 'fixed') el.style.setProperty('position', 'static', 'important')
  }
}

// setTimeout fires at once past this; a longer bound is no bound.
const MAX_TIMER_MS = 2_147_483_647
// Below this much budget a pop-up pass is skipped: the fold is shot as it is.
const POPUP_MIN_MS = 300
const POPUP_BUDGET_MS = 10_000
const GO_BACK_MS = 3_000

/**
 * `call()` settled within `ms`: its value, or `fallback` when it throws
 * (also synchronously) or has not answered in time. Never rejects.
 */
export function callWithin(call, ms, fallback = null) {
  let timer = null
  const run = new Promise((resolve) => resolve(call())).catch(() => fallback)
  const bound = Math.max(0, Number(ms) || 0)
  if (bound >= MAX_TIMER_MS) return run
  const limit = new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), bound) })
  return Promise.race([run, limit]).finally(() => clearTimeout(timer))
}

/** page.evaluate that settles within `ms` (Playwright's has no timeout): `fallback` on a throw or no answer. */
export function evaluateWithin(page, fn, arg, ms, fallback = null) {
  return callWithin(() => page.evaluate(fn, arg), ms, fallback)
}

/** Press one button; if the page moved away, go back so the shot is of the page asked for. */
async function pressConsentButton(page, button, settleMs, left) {
  const before = page.url?.()
  await evaluateWithin(page, clickMarkedButton, button.id, left(), false)
  await page.waitForTimeout(Math.max(0, Math.min(settleMs, left()))).catch(() => {})
  if (!before || page.url() === before || left() < POPUP_MIN_MS) return
  const ms = Math.min(GO_BACK_MS, left())
  await callWithin(() => page.goBack({ timeout: ms }), ms)
}

/**
 * Clear the page for a shot: press the most modest consent button, wait for
 * the banner to go, then hide pop-up layers. Every step fits in `budgetMs`;
 * with less than POPUP_MIN_MS left the rest is skipped. Never throws.
 * Returns { clicked: label or null, hidden: count }.
 */
export async function clearPagePopups(page, { view = VIEW, settleMs = CLICK_SETTLE_MS, budgetMs = POPUP_BUDGET_MS } = {}) {
  const until = Date.now() + Math.max(0, Number(budgetMs) || 0)
  const left = () => until - Date.now()
  if (left() < POPUP_MIN_MS) return { clicked: null, hidden: 0 }
  const buttons = await evaluateWithin(page, collectConsentButtons, undefined, left(), [])
  const button = pickConsentButton(Array.isArray(buttons) ? buttons : [])
  if (button) await pressConsentButton(page, button, settleMs, left)
  return { clicked: button?.text || null, hidden: await hidePopups(page, view, left) }
}

/** Hide the pop-up layers left once the button is pressed, within `left()`. Returns how many. */
async function hidePopups(page, view, left) {
  if (left() < POPUP_MIN_MS) return 0
  const layers = await evaluateWithin(page, collectPopupLayers, view, left(), [])
  const ids = popupLayerIds(Array.isArray(layers) ? layers : [])
  if (ids.length) await evaluateWithin(page, hidePopupLayers, ids, Math.max(1, left()))
  return ids.length
}
