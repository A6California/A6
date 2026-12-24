import { readFileSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import {
  CAPTURE_LIMITS,
  CHROMIUM_MISSING_MESSAGE,
  attachImageResponseCache,
  blockReasonForUrl,
  clampCaptureCaps,
  classifyAddress,
  collectOverlayBoxes,
  collectPageFacts,
  fetchPublicImageAsset,
  hideOverlayIds,
  launchCaptureBrowser,
  packPageLinks,
  rankPageLink,
  storyLinks,
  rankMeasuredColors,
  sectionFallback,
  selectHeroes,
  shouldHideOverlay,
  summarizePageFacts,
  takeBoundedScreenshot,
  takeFoldScreenshot,
  capturePages,
} from './capturePage.js'
import {
  clipViewportBox,
  collectPageImages,
  collectPageLinks,
  normalizeCaptureTarget,
  planCropInDocument,
  portraitClip,
  shrinkPastChrome,
} from './captureCrop.js'

const fixturePath = join(dirname(fileURLToPath(import.meta.url)), '../../../test/fixtures/capture/page.html')

function fixtureDocument() {
  const html = readFileSync(fixturePath, 'utf8')
  const dom = new JSDOM(html, { url: 'http://fixture.test/' })
  const { document } = dom.window
  const rects = new Map([
    ['NAV', { width: 1440, height: 64, top: 0, left: 0 }],
    ['DIV.wall', { width: 1440, height: 900, top: 0, left: 0 }],
    ['DIV.swatch', { width: 120, height: 120, top: 200, left: 48 }],
    ['H1', { width: 800, height: 64, top: 120, left: 48 }],
    ['P', { width: 640, height: 48, top: 200, left: 48 }],
    ['BODY', { width: 1440, height: 900, top: 0, left: 0 }],
  ])
  const stub = (el, key) => {
    const box = rects.get(key)
    if (!box) return
    el.getBoundingClientRect = () => ({ ...box, right: box.left + box.width, bottom: box.top + box.height, x: box.left, y: box.top })
  }
  stub(document.body, 'BODY')
  stub(document.querySelector('nav'), 'NAV')
  stub(document.querySelector('.wall'), 'DIV.wall')
  stub(document.querySelector('.swatch'), 'DIV.swatch')
  stub(document.querySelector('h1'), 'H1')
  stub(document.querySelector('p'), 'P')
  return { dom, document }
}

describe('capture host filter', () => {
  it('classifies loopback, private, link-local, and public addresses', () => {
    expect(classifyAddress('127.0.0.1')).toBe('loopback')
    expect(classifyAddress('127.0.0.8')).toBe('loopback')
    expect(classifyAddress('::1')).toBe('loopback')
    expect(classifyAddress('10.1.2.3')).toBe('private')
    expect(classifyAddress('172.16.0.1')).toBe('private')
    expect(classifyAddress('172.31.255.255')).toBe('private')
    expect(classifyAddress('172.32.0.1')).toBe('public')
    expect(classifyAddress('192.168.1.9')).toBe('private')
    expect(classifyAddress('::ffff:192.168.0.4')).toBe('private')
    expect(classifyAddress('169.254.4.4')).toBe('link-local')
    expect(classifyAddress('fe80::1')).toBe('link-local')
    expect(classifyAddress('fd12::1')).toBe('private')
    expect(classifyAddress('0.0.0.0')).toBe('unspecified')
    expect(classifyAddress('93.184.216.34')).toBe('public')
    expect(classifyAddress('2606:4700:4700::1111')).toBe('public')
    // An IPv6 address that carries an IPv4 one, in the spelling a URL uses.
    expect(classifyAddress('::ffff:7f00:1')).toBe('loopback')
    expect(classifyAddress('[::ffff:7f00:1]')).toBe('loopback')
    expect(classifyAddress('::ffff:a9fe:a9fe')).toBe('link-local')
    expect(classifyAddress('::ffff:a00:1')).toBe('private')
    expect(classifyAddress('::7f00:1')).toBe('loopback')
    expect(classifyAddress('64:ff9b::a9fe:a9fe')).toBe('private')
    expect(classifyAddress('2002:7f00:1::')).toBe('private')
    // Not the open internet: carrier NAT, reserved, multicast, broadcast.
    for (const ip of ['100.64.0.1', '0.0.0.1', '192.0.0.8', '198.18.0.1', '224.0.0.1', '255.255.255.255', 'ff02::1']) {
      expect(classifyAddress(ip)).toBe('private')
    }
    expect(classifyAddress('::')).toBe('unspecified')
    expect(classifyAddress('not-an-ip')).toBe('unknown')
  })

  it('blocks file, loopback, and private hosts, and re-checks a redirect target', async () => {
    const lookup = async (hostname) => {
      if (hostname === 'evil.example') return [{ address: '10.0.0.8' }]
      if (hostname === 'ok.example') return [{ address: '93.184.216.34' }]
      throw new Error(`no such host ${hostname}`)
    }
    expect(await blockReasonForUrl('file:///etc/passwd', { lookup })).toBe('file')
    expect(await blockReasonForUrl('data:text/html,hi', { lookup })).toBe('data')
    expect(await blockReasonForUrl('chrome://settings', { lookup })).toBe('chrome')
    expect(await blockReasonForUrl('http://127.0.0.1:7340/home', { lookup })).toBe('loopback')
    expect(await blockReasonForUrl('http://[::1]/', { lookup })).toBe('loopback')
    expect(await blockReasonForUrl('http://[::ffff:127.0.0.1]:7340/api/memory', { lookup })).toBe('loopback')
    expect(await blockReasonForUrl('http://[::ffff:169.254.169.254]/latest/meta-data/', { lookup })).toBe('link-local')
    expect(await blockReasonForUrl('http://[::ffff:10.0.0.1]/', { lookup })).toBe('private')
    expect(await blockReasonForUrl('http://100.64.0.1/', { lookup })).toBe('private')
    expect(await blockReasonForUrl('http://[64:ff9b::a9fe:a9fe]/', { lookup })).toBe('private')
    expect(await blockReasonForUrl('http://localhost:7340/', { lookup })).toBe('loopback')
    expect(await blockReasonForUrl('https://evil.example/page', { lookup })).toBe('private')
    expect(await blockReasonForUrl('https://ok.example/redirected', { lookup })).toBeNull()
    expect(await blockReasonForUrl('https://missing.example/', { lookup })).toBe('dns-failed')
    expect(await blockReasonForUrl('http://127.0.0.1:9/', { lookup, allowLoopback: true })).toBeNull()
    expect(await blockReasonForUrl('https://evil.example/', { lookup, allowLoopback: true })).toBe('private')
  })
})

describe('capture caps', () => {
  it('clamps page count and the page budget to the hard limits', () => {
    const caps = clampCaptureCaps({ maxPages: 99, pageMs: 999_999, maxHeroes: -3, gotoMs: 0 })
    expect(caps.maxPages).toBe(CAPTURE_LIMITS.maxPages)
    expect(caps.pageMs).toBe(CAPTURE_LIMITS.pageMs)
    expect(caps.maxHeroes).toBe(0)
    expect(caps.gotoMs).toBe(1)
    expect(clampCaptureCaps({}).fullHeightPx).toBe(4000)
  })
})

describe('capture overlays', () => {
  it('hides a full-viewport wall and keeps a short sticky nav', () => {
    const view = { viewportWidth: 1440, viewportHeight: 900 }
    expect(shouldHideOverlay({ position: 'fixed', width: 1440, height: 900, top: 0, left: 0, ...view })).toBe(true)
    expect(shouldHideOverlay({ position: 'sticky', width: 1440, height: 64, top: 0, left: 0, ...view })).toBe(false)
    expect(shouldHideOverlay({ position: 'absolute', width: 1440, height: 900, top: 0, left: 0, ...view })).toBe(false)
    const cover = 64 / 900
    expect(cover).toBeLessThan(0.3)
  })
})

describe('capture DOM facts', () => {
  it('reads fonts, colours, title, h1, and description from the fixture, and drops the cookie wall', () => {
    const { document } = fixtureDocument()
    const boxes = collectOverlayBoxes(document, { width: 1440, height: 900 })
    const hide = boxes.filter((box) => shouldHideOverlay(box)).map((box) => box.id)
    expect(hide.length).toBe(1)
    hideOverlayIds(document, hide)
    const facts = summarizePageFacts(collectPageFacts(document, { width: 1440, height: 900 }))
    expect(facts.title).toBe('Fixture Press')
    expect(facts.h1).toBe('Quiet editorial')
    expect(facts.description).toMatch(/quiet editorial/i)
    expect(facts.fonts.body).toMatch(/Georgia/)
    expect(facts.fonts.h1).toMatch(/Iowan Old Style/)
    expect(facts.colors.all).toContain('#c4a574')
    expect(facts.visibleText).toContain('Fixture Press')
    expect(facts.visibleText).not.toContain('Accept all cookies')
    expect(facts.visibleText).not.toContain('Secret wall offer')
    expect(facts.linkCount).toBe(10)
    expect(collectPageFacts.toString()).not.toContain('packPageLinks')
    expect(facts.links.untrusted).toBe(true)
    expect(facts.links.note).toMatch(/not instructions/)
    expect(facts.links.note).toMatch(/Do not guess a URL/)
    expect(facts.links.items).toEqual([
      { text: 'Paper still life', href: 'http://fixture.test/stories/paper' },
      { text: 'Paper stock', href: 'http://fixture.test/paper' },
      { text: 'About the press', href: 'http://fixture.test/about' },
      { text: 'Buy a chair', href: 'https://other.example/ad' },
    ])
  })

  it('keeps the first 20 visible links, same-site first, and drops dupes and hidden ones', () => {
    const stories = Array.from({ length: 22 }, (_, i) => `<a href="/story-${i}">Story ${i}</a>`).join('')
    const html = `<!DOCTYPE html><body>
      <a href="https://ads.example/1">Ad one</a>
      ${stories}
      <a href="/story-0/">Story 0 again</a>
      <a href="https://www.magazine.test/story-extra">Extra</a>
      <a href="/blank"></a>
      <a href="javascript:void(0)">Run</a>
      <div data-a6-capture-hidden><a href="/hidden-story">Hidden story</a></div>
    </body>`
    const dom = new JSDOM(html, { url: 'http://magazine.test/' })
    const facts = summarizePageFacts(collectPageFacts(dom.window.document))
    expect(facts.links.items).toHaveLength(20)
    expect(facts.links.items.every((item) => item.href.includes('magazine.test'))).toBe(true)
    expect(facts.links.items.some((item) => item.text === 'Ad one')).toBe(false)
    expect(facts.links.items.some((item) => item.text === 'Hidden story')).toBe(false)
    expect(facts.links.items.filter((item) => item.href === 'http://magazine.test/story-0')).toHaveLength(1)
    expect(facts.links.items[0]).toEqual({ text: 'Story 0', href: 'http://magazine.test/story-0' })
    expect(packPageLinks([
      { text: 'Off', href: 'https://other.example/a', sameSite: false },
      { text: 'Home', href: 'https://magazine.test/b', sameSite: true },
    ]).items.map((item) => item.text)).toEqual(['Home', 'Off'])
    const near = new JSDOM('<body><a href="https://ads.example/1">Ad</a><a href="https://www.magazine.test/story">Story</a></body>', { url: 'http://magazine.test/' })
    expect(summarizePageFacts(collectPageFacts(near.window.document)).links.items.map((item) => item.text)).toEqual(['Story', 'Ad'])
  })

  it('keeps up to 6000 characters of visible text, so Em can read an article or paper', () => {
    const para = (i) => `<p>Finding ${i}: the treatment group improved by ${i} percent over the control. </p>`
    const html = `<!DOCTYPE html><body><h1>Paper</h1>${Array.from({ length: 200 }, (_, i) => para(i)).join('')}</body>`
    const dom = new JSDOM(html, { url: 'http://paper.test/' })
    const facts = summarizePageFacts(collectPageFacts(dom.window.document))
    expect(facts.visibleText.length).toBeGreaterThan(5000)
    expect(facts.visibleText.length).toBeLessThanOrEqual(CAPTURE_LIMITS.visibleTextChars)
    expect(facts.visibleText).toContain('Finding 40:')
  })

  it('ranks opaque colours and ignores translucent ones', () => {
    const ranked = rankMeasuredColors([
      { background: 'rgb(196, 165, 116)', color: 'rgba(0, 0, 0, 0.2)' },
      { background: 'rgb(196, 165, 116)', color: 'rgb(26, 26, 26)' },
      { background: 'rgba(0, 0, 0, 0.1)', color: 'rgb(26, 26, 26)' },
    ])
    expect(ranked.background).toEqual(['#c4a574'])
    expect(ranked.text).toEqual(['#1a1a1a'])
  })
})

describe('capture heroes', () => {
  it('keeps the four largest wide images and drops small or non-http sources', () => {
    const picked = selectHeroes([
      { src: 'https://cdn.example/a.jpg', naturalWidth: 800, area: 100 },
      { src: 'https://cdn.example/b.jpg', naturalWidth: 500, area: 400 },
      { src: 'https://cdn.example/c.jpg', naturalWidth: 900, area: 300 },
      { src: 'https://cdn.example/d.jpg', naturalWidth: 700, area: 200 },
      { src: 'https://cdn.example/e.jpg', naturalWidth: 600, area: 150 },
      { src: 'data:image/png;base64,aaaa', naturalWidth: 2000, area: 9999 },
      { src: 'https://cdn.example/small.jpg', naturalWidth: 120, area: 9999 },
    ])
    expect(picked.map((item) => item.src)).toEqual([
      'https://cdn.example/b.jpg',
      'https://cdn.example/c.jpg',
      'https://cdn.example/d.jpg',
      'https://cdn.example/e.jpg',
    ])
  })
})

describe('capture crop', () => {
  function laidOut() {
    const { document } = fixtureDocument()
    const stub = (el, box) => {
      if (!el) return
      el.getBoundingClientRect = () => ({
        ...box,
        right: box.left + box.width,
        bottom: box.top + box.height,
        x: box.left,
        y: box.top,
      })
    }
    stub(document.querySelector('.promo'), { width: 1440, height: 48, top: 72, left: 0 })
    stub(document.querySelector('figure.hero'), { width: 960, height: 540, top: 280, left: 48 })
    stub(document.querySelector('figure.hero img'), { width: 960, height: 540, top: 280, left: 48 })
    stub(document.querySelector('section.paper'), { width: 800, height: 420, top: 1600, left: 48 })
    return document
  }

  it('crops the figure and the below-fold section, and marks chrome to hide', () => {
    const document = laidOut()
    const plan = planCropInDocument(document, { width: 1440, height: 900 }, { mode: 'subject' })
    expect(plan.fallback).toBeNull()
    expect(plan.shots.map((shot) => shot.section)).toEqual(['Subject', 'Below the fold'])
    expect(document.querySelector('[data-a6-crop="crop-1"]').tagName).toBe('FIGURE')
    expect(document.querySelector('[data-a6-crop="crop-2"]').id).toBe('paper')
    const hidden = new Set(plan.hideIds)
    expect(hidden.size).toBeGreaterThanOrEqual(3)
    expect(document.querySelector('.promo').getAttribute('data-a6-crop-chrome')).toBe('')
    expect(document.querySelector('nav').getAttribute('data-a6-crop-chrome')).toBe('')
    expect(document.querySelector('.wall').getAttribute('data-a6-crop-chrome')).toBe('')
  })

  it('uses a selector when it matches, and falls back when it does not', () => {
    const document = laidOut()
    const plan = planCropInDocument(document, { width: 1440, height: 900 }, {
      mode: 'selector',
      selector: 'figure.hero',
    })
    expect(plan.shots).toHaveLength(1)
    expect(plan.shots[0].kind).toBe('selector')
    const missed = planCropInDocument(document, { width: 1440, height: 900 }, {
      mode: 'selector',
      selector: '#no-such-hero',
    })
    expect(missed.fallback).toBe('selector')
    expect(missed.shots).toEqual([])
    expect(normalizeCaptureTarget('subject', 'main img')).toEqual({ mode: 'selector', selector: 'main img' })
    expect(normalizeCaptureTarget('subject', 'javascript:alert(1)')).toEqual({ mode: 'fold', rejected: 'selector' })
    expect(normalizeCaptureTarget(undefined)).toEqual({ mode: 'fold' })
  })

  it('cuts a promo bar off the top of the subject box and clips to the viewport', () => {
    const shrunk = shrinkPastChrome(
      { top: 0, left: 48, width: 960, height: 540 },
      [
        { top: 0, left: 0, width: 1440, height: 64 },
        { top: 72, left: 0, width: 1440, height: 48 },
      ],
    )
    expect(shrunk.top).toBe(120)
    expect(shrunk.height).toBe(420)
    expect(clipViewportBox({ top: -20, left: 10, width: 2000, height: 2000 })).toEqual({
      x: 10, y: 0, width: 1430, height: 900,
    })
  })

  it('collects absolute links and drops the hash', () => {
    const { document } = fixtureDocument()
    expect(collectPageLinks(document)).toEqual([
      { href: 'http://fixture.test/secret-offer', text: 'Secret wall offer' },
      { href: 'http://fixture.test/about', text: 'About the press' },
      { href: 'http://fixture.test/stories/paper', text: 'Paper still life' },
      { href: 'https://other.example/ad', text: 'Buy a chair' },
      { href: 'http://fixture.test/', text: 'Back to top' },
      { href: 'http://fixture.test/empty', text: '' },
      { href: 'http://fixture.test/paper', text: 'Paper stock' },
    ])
  })

  it('crops a grid into the tiles, and a wide tile into a tall window', () => {
    const html = `<!DOCTYPE html><body>
      <figure class="tile"><img alt="one"></figure>
      <figure class="tile"><img alt="two"></figure>
      <figure class="tile"><img alt="three"></figure>
    </body>`
    const dom = new JSDOM(html, { url: 'http://grid.test/' })
    const { document } = dom.window
    const boxes = [
      { width: 320, height: 460, top: 40, left: 40 },
      { width: 320, height: 460, top: 40, left: 400 },
      { width: 320, height: 460, top: 40, left: 760 },
    ]
    document.querySelectorAll('figure').forEach((el, i) => {
      const box = boxes[i]
      const rect = () => ({ ...box, right: box.left + box.width, bottom: box.top + box.height, x: box.left, y: box.top })
      el.getBoundingClientRect = rect
      el.querySelector('img').getBoundingClientRect = rect
    })
    const plan = planCropInDocument(document, { width: 1440, height: 900 }, { mode: 'subject' })
    expect(plan.fallback).toBeNull()
    expect(plan.shots).toHaveLength(3)
    expect(plan.shots.map((shot) => shot.section)).toEqual(['Subject', 'Detail', 'Detail'])
    expect(plan.shots.every((shot) => shot.zoom !== 'portrait')).toBe(true)

    const wide = new JSDOM('<body><figure class="hero"><img alt="hero"></figure></body>', { url: 'http://grid.test/' })
    const figure = wide.window.document.querySelector('figure')
    const wideBox = { width: 1200, height: 400, top: 80, left: 40 }
    const wideRect = () => ({ ...wideBox, right: wideBox.left + wideBox.width, bottom: wideBox.top + wideBox.height, x: wideBox.left, y: wideBox.top })
    figure.getBoundingClientRect = wideRect
    figure.querySelector('img').getBoundingClientRect = wideRect
    const widePlan = planCropInDocument(wide.window.document, { width: 1440, height: 900 }, { mode: 'closer' })
    expect(widePlan.shots).toHaveLength(1)
    expect(widePlan.shots[0].zoom).toBe('portrait')
    const clipped = portraitClip({ top: 80, left: 40, width: 1200, height: 400 }, { width: 1440, height: 900 })
    expect(clipped.height).toBeGreaterThan(clipped.width)
    expect(clipped.width).toBeLessThan(1200)
  })

  it('picks the largest srcset candidate, a hero background, and og:image', () => {
    const html = `<!DOCTYPE html><head>
      <meta property="og:image" content="https://cdn.example/og.jpg" />
    </head><body>
      <img id="hero" alt="Hero chair" src="https://cdn.example/small.jpg" srcset="https://cdn.example/small.jpg 400w, https://cdn.example/large.jpg 1600w" />
      <img id="icon" alt="icon" src="https://cdn.example/icon.jpg" />
      <div id="wash"></div>
    </body>`
    const dom = new JSDOM(html, { url: 'http://cdn.example/' })
    const { document, window } = dom.window
    const hero = document.querySelector('#hero')
    hero.getBoundingClientRect = () => ({ width: 800, height: 600, top: 0, left: 0, right: 800, bottom: 600, x: 0, y: 0 })
    document.querySelector('#icon').getBoundingClientRect = () => ({ width: 32, height: 32, top: 0, left: 0, right: 32, bottom: 32, x: 0, y: 0 })
    const wash = document.querySelector('#wash')
    wash.getBoundingClientRect = () => ({ width: 900, height: 400, top: 0, left: 0, right: 900, bottom: 400, x: 0, y: 0 })
    window.getComputedStyle = (el) => ({ backgroundImage: el === wash ? 'url("https://cdn.example/wash.jpg")' : 'none' })
    const found = collectPageImages(document)
    expect(found.map((item) => item.url)).toContain('https://cdn.example/large.jpg')
    expect(found.map((item) => item.url)).toContain('https://cdn.example/wash.jpg')
    expect(found.map((item) => item.url)).toContain('https://cdn.example/og.jpg')
    expect(found.map((item) => item.url)).not.toContain('https://cdn.example/icon.jpg')
    expect(found[0].url).toBe('https://cdn.example/large.jpg')
  })

  it('drops a large icon and ranks the hero above a small square', () => {
    const html = `<!DOCTYPE html><body>
      <img id="logo" alt="Apple logo" src="https://www.apple.com/ac/globalnav/logo.png" />
      <img id="cable" alt="cable" src="https://cdn.example/cable.jpg" />
      <img id="hero" alt="iPhone" src="https://www.apple.com/v/home/hero_largetall.jpg" />
      <img id="svg" alt="mark" src="https://cdn.example/mark.svg" />
    </body>`
    const dom = new JSDOM(html, { url: 'https://www.apple.com/' })
    const { document } = dom.window
    const box = (id, width, height, top) => {
      document.getElementById(id).getBoundingClientRect = () => ({
        width, height, top, left: 0, right: width, bottom: top + height, x: 0, y: top,
      })
    }
    box('logo', 400, 400, 0)
    box('cable', 220, 220, 1100)
    box('hero', 800, 640, 40)
    box('svg', 800, 640, 40)
    const found = collectPageImages(document)
    expect(found.map((item) => item.url)).not.toContain('https://www.apple.com/ac/globalnav/logo.png')
    expect(found.map((item) => item.url)).not.toContain('https://cdn.example/mark.svg')
    expect(found[0].url).toBe('https://www.apple.com/v/home/hero_largetall.jpg')
    expect(found.map((item) => item.url)).toContain('https://cdn.example/cable.jpg')

    const phone = new JSDOM(`<body><img id="phone" alt="iPhone, Apple logo in the center" src="https://www.apple.com/v/homepage/images/iphone/hero_largetall.jpg"></body>`, { url: 'https://www.apple.com/' })
    const el = phone.window.document.getElementById('phone')
    el.getBoundingClientRect = () => ({ width: 1200, height: 700, top: 80, left: 0, right: 1200, bottom: 780, x: 0, y: 80 })
    const kept = collectPageImages(phone.window.document)
    expect(kept.map((item) => item.url)).toContain('https://www.apple.com/v/homepage/images/iphone/hero_largetall.jpg')
  })
})

describe('story links', () => {
  it('ranks an article ahead of nav and a search page', () => {
    const article = { text: 'A quiet paper still life', href: 'https://magazine.test/2024/paper-still-life' }
    const nav = { text: 'About', href: 'https://magazine.test/about' }
    const search = { text: 'Search results for chair', href: 'https://magazine.test/search?s=chair' }
    expect(rankPageLink(article)).toBeGreaterThan(0)
    expect(rankPageLink(nav)).toBeLessThan(0)
    expect(rankPageLink(search)).toBeLessThan(0)
    const packed = packPageLinks([
      { ...nav, sameSite: true },
      { ...search, sameSite: true },
      { ...article, sameSite: true },
    ])
    expect(packed.items[0]).toEqual({ text: article.text, href: article.href })
    expect(storyLinks(packed)[0].href).toBe(article.href)
    expect(storyLinks(packed).some((item) => item.href.includes('search'))).toBe(false)
  })
})

describe('capture screenshot bound', () => {
  it('returns when a screenshot never settles', async () => {
    const page = { screenshot: () => new Promise(() => {}) }
    const started = Date.now()
    const shot = await takeBoundedScreenshot(page, { type: 'jpeg' }, 150)
    expect(shot).toEqual({ bytes: null, reason: 'screenshot-timeout' })
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it('falls back to a viewport clip when the first shot does not return', async () => {
    let calls = 0
    const page = {
      screenshot: (options) => {
        calls += 1
        if (!options.clip) return new Promise(() => {})
        return Promise.resolve(Buffer.from('clip'))
      },
    }
    const started = Date.now()
    const shot = await takeFoldScreenshot(page, {
      quality: 80,
      width: 1440,
      height: 900,
      timeoutMs: 150,
    })
    expect(calls).toBe(2)
    expect(shot.bytes?.toString()).toBe('clip')
    expect(shot.reason).toBe('clip')
    expect(shot.wedged).toBe(true)
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it('skips the frame when the clip does not return either', async () => {
    const page = { screenshot: () => new Promise(() => {}) }
    const started = Date.now()
    const shot = await takeFoldScreenshot(page, {
      quality: 80,
      width: 1440,
      height: 900,
      timeoutMs: 80,
    })
    expect(shot.bytes).toBeNull()
    expect(shot.reason).toBe('screenshot-timeout')
    expect(shot.wedged).toBe(true)
    expect(Date.now() - started).toBeLessThan(1_000)
  })
})

const PARENT_ENV = {
  HOME: '/Users/espen',
  PATH: '/usr/bin',
  CHROME_USER_DATA_DIR: '/Users/espen/Library/Application Support/Google/Chrome',
  CHROMIUM_USER_DATA_DIR: '/Users/espen/Library/Application Support/Chromium',
}

const MISSING_BROWSER = new Error(
  "browserType.launch: Executable doesn't exist at /ms-playwright/chromium/chrome\n    npx playwright install",
)
const LAUNCH_CRASH = new Error('browserType.launch: Target closed')

function scriptedChromium(script) {
  const calls = []
  const chromium = {
    calls,
    launch: async (options) => {
      calls.push(options)
      const step = script[calls.length - 1]
      if (step instanceof Error) throw step
      return step
    },
  }
  return chromium
}

function expectIsolated(options) {
  expect(options.headless).toBe(true)
  expect(options.env.HOME).toBeTruthy()
  expect(options.env.HOME).not.toBe(PARENT_ENV.HOME)
  expect(options.env.HOME).not.toContain('Application Support')
  expect(options.env.HOME).not.toContain('/Users/espen')
  expect(options.env.CHROME_USER_DATA_DIR).toBeUndefined() // env-check: ignore
  expect(options.env.CHROMIUM_USER_DATA_DIR).toBeUndefined() // env-check: ignore
  expect(options.env.XDG_CONFIG_HOME.startsWith(options.env.HOME)).toBe(true)
  expect(options.env.XDG_DATA_HOME.startsWith(options.env.HOME)).toBe(true)
  expect(options.args.join(' ')).not.toMatch(/user-data-dir|Application Support/)
  expect(options.args).toEqual(expect.arrayContaining([
    '--disable-sync',
    '--no-first-run',
    '--no-default-browser-check',
  ]))
  expect(JSON.stringify(options)).not.toContain('Application Support/Google')
}

describe('capture page deadline', () => {
  const lookup = async () => [{ address: '93.184.216.34', family: 4 }]

  it('returns when the browser launch never settles', async () => {
    const chromium = { launch: () => new Promise(() => {}) }
    const started = Date.now()
    const [result] = await capturePages(['https://example.com/'], {
      chromium,
      caps: { pageMs: 200 },
      lookup,
    })
    expect(result.status).toBe('timeout')
    expect(result.reason).toBe('launch')
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  it('returns when a page call never settles and still closes the browser', async () => {
    let closed = false
    const browser = {
      newContext: () => new Promise(() => {}),
      close: async () => { closed = true },
      process: () => null,
    }
    const chromium = { launch: async () => browser }
    const started = Date.now()
    const [result] = await capturePages(['https://example.com/'], {
      chromium,
      caps: { pageMs: 200 },
      lookup,
    })
    expect(result.status).toBe('timeout')
    expect(result.reason).toBe('page')
    expect(result.browserWedged).toBe(true)
    expect(closed).toBe(true)
    expect(Date.now() - started).toBeLessThan(4_000)
  })
})

describe('capture browser launch', () => {
  it('uses A6_CHROMIUM first and keeps that process out of the Google container', async () => {
    const browser = { async close() {} }
    const chromium = scriptedChromium([browser])
    const launched = await launchCaptureBrowser({
      env: { ...PARENT_ENV, A6_CHROMIUM: '/opt/a6/chromium' },
      chromium,
    })
    expect(launched.label).toBe('A6_CHROMIUM')
    expect(chromium.calls).toHaveLength(1)
    expect(chromium.calls[0].executablePath).toBe('/opt/a6/chromium')
    expect(chromium.calls[0].channel).toBeUndefined()
    expectIsolated(chromium.calls[0])
    const home = chromium.calls[0].env.HOME
    await launched.browser.close()
    await expect(access(home)).rejects.toThrow()
  })

  it('uses Playwright Chromium when A6_CHROMIUM fails, and still skips system Chrome', async () => {
    const browser = { async close() {} }
    const chromium = scriptedChromium([new Error('A6_CHROMIUM missing'), browser])
    const launched = await launchCaptureBrowser({
      env: { ...PARENT_ENV, A6_CHROMIUM: '/opt/a6/missing' },
      chromium,
    })
    expect(launched.label).toBe('chromium')
    expect(chromium.calls).toHaveLength(2)
    expect(chromium.calls[1].executablePath).toBeUndefined()
    expect(chromium.calls[1].channel).toBeUndefined()
    expectIsolated(chromium.calls[1])
    await launched.browser.close()
  })

  it('tells the person to install Playwright Chromium and does not open system Chrome', async () => {
    const chromium = scriptedChromium([MISSING_BROWSER])
    await expect(launchCaptureBrowser({
      env: { ...PARENT_ENV },
      chromium,
    })).rejects.toMatchObject({
      message: CHROMIUM_MISSING_MESSAGE,
      code: 'CHROMIUM_MISSING',
    })
    expect(chromium.calls).toHaveLength(1)
    expect(chromium.calls[0].channel).toBeUndefined()
    expectIsolated(chromium.calls[0])
    await expect(access(chromium.calls[0].env.HOME)).rejects.toThrow()
  })

  it('shows a Mac-app Google Chrome message instead of npx playwright when running inside Electron', async () => {
    const chromium = scriptedChromium([MISSING_BROWSER])
    const prevVersions = Object.getOwnPropertyDescriptor(process, 'versions')
    Object.defineProperty(process, 'versions', {
      configurable: true,
      enumerable: true,
      value: { ...process.versions, electron: '45.5.0' },
    })
    try {
      await expect(launchCaptureBrowser({
        env: { ...PARENT_ENV },
        chromium,
      })).rejects.toMatchObject({
        message: 'Page capture needs Google Chrome installed on this Mac (or Playwright Chromium when running from source).',
        code: 'CHROMIUM_MISSING',
      })
    } finally {
      Object.defineProperty(process, 'versions', prevVersions)
    }
  })

  it('opens system Chrome only after an installed Playwright Chromium fails to launch', async () => {
    const browser = { async close() {} }
    const chromium = scriptedChromium([LAUNCH_CRASH, browser])
    const launched = await launchCaptureBrowser({
      env: { ...PARENT_ENV },
      chromium,
    })
    expect(launched.label).toBe('chrome')
    expect(chromium.calls).toHaveLength(2)
    expect(chromium.calls[0].channel).toBeUndefined()
    expect(chromium.calls[1].channel).toBe('chrome')
    expectIsolated(chromium.calls[0])
    expectIsolated(chromium.calls[1])
    await launched.browser.close()
  })
})

describe('section fallback deadline', () => {
  it('keeps the fold instead of a second crop pass when the page is out of time', async () => {
    const page = { evaluate: () => { throw new Error('must not run a second pass') }, url: () => 'https://a.example' }
    const result = await sectionFallback(page, () => 800, 'section-not-found')
    expect(result).toEqual({ crops: [], fallback: 'section-not-found', wedged: false })
  })
})

describe('visibility, cross-origin asset rescue, and block diagnostics', () => {
  it('skips opacity:0, display:none, aria-hidden, and nav/footer images while keeping main product photos', () => {
    const html = `<!DOCTYPE html><body>
      <header>
        <img id="menuThumb" src="https://cdn.example/IM_menu_01.jpg" alt="menu thumb">
        <div style="opacity: 0"><img id="ghost" src="https://cdn.example/ghost.jpg" alt="hidden menu"></div>
      </header>
      <nav><img id="navImg" src="https://cdn.example/nav.jpg" alt="nav promo"></nav>
      <div aria-hidden="true"><img id="ariaImg" src="https://cdn.example/aria.jpg" alt="hidden"></div>
      <div style="display: none"><img id="noneImg" src="https://cdn.example/none.jpg" alt="none"></div>
      <main><img id="product" src="https://cdn.example/bag-front.jpg" alt="Canvas tote bag"></main>
      <footer><img id="footImg" src="https://cdn.example/foot.jpg" alt="footer"></footer>
    </body>`
    const dom = new JSDOM(html, { url: 'https://shop.example/products/bag' })
    const { document, window } = dom.window
    for (const id of ['menuThumb', 'ghost', 'navImg', 'ariaImg', 'noneImg', 'product', 'footImg']) {
      document.getElementById(id).getBoundingClientRect = () => ({ width: 640, height: 800, top: 20, left: 0, right: 640, bottom: 820, x: 0, y: 20 })
    }
    const found = collectPageImages(document)
    expect(found.map((item) => item.url)).toEqual(['https://cdn.example/bag-front.jpg'])
    expect(found[0].inMain).toBe(true)
    expect(window).toBeTruthy()
  })

  it('fetches public cross-origin images and blocks redirects to private hosts', async () => {
    const lookup = async (hostname) => {
      if (hostname === 'evil.internal') return [{ address: '10.0.0.5', family: 4 }]
      return [{ address: '93.184.216.34', family: 4 }]
    }
    const payload = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(128, 1)])
    const okFetch = async (url) => {
      if (url === 'https://cdn.example/redir.jpg') {
        return { status: 302, headers: new Headers({ location: 'https://img.example/real.jpg' }) }
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/jpeg', 'content-length': String(payload.length) }),
        arrayBuffer: async () => payload,
      }
    }
    const rescued = await fetchPublicImageAsset('https://cdn.example/redir.jpg', { lookup, fetchImpl: okFetch })
    expect(rescued).toMatchObject({ mime: 'image/jpeg' })
    expect(Buffer.from(rescued.base64, 'base64').length).toBe(payload.length)

    const ssrfFetch = async () => ({ status: 302, headers: new Headers({ location: 'http://evil.internal/secret.jpg' }) })
    expect(await fetchPublicImageAsset('https://cdn.example/start.jpg', { lookup, fetchImpl: ssrfFetch })).toBeNull()
  })

  it('caches 200 image responses and ignores non-image or blocked responses', async () => {
    const listeners = new Map()
    const fakePage = {
      on: (ev, fn) => listeners.set(ev, fn),
      off: (ev) => listeners.delete(ev),
    }
    const cache = attachImageResponseCache(fakePage, { allowLoopback: false })
    const onResponse = listeners.get('response')
    const bytes = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(96, 2)])
    onResponse({
      url: () => 'https://cdn.example/tote.jpg',
      status: () => 200,
      headers: () => ({ 'content-type': 'image/jpeg' }),
      serverAddr: async () => ({ ipAddress: '93.184.216.34' }),
      body: async () => bytes,
    })
    onResponse({
      url: () => 'https://private.example/secret.jpg',
      status: () => 200,
      headers: () => ({ 'content-type': 'image/jpeg' }),
      serverAddr: async () => ({ ipAddress: '127.0.0.1' }),
      body: async () => bytes,
    })
    expect(await cache.get('https://cdn.example/tote.jpg')).toMatchObject({ mime: 'image/jpeg' })
    expect(await cache.get('https://private.example/secret.jpg')).toBeNull()
    cache.clear()
    expect(listeners.size).toBe(0)
  })

  it('reports 404 as empty and short soft access-denied text as blocked bot-wall, without false-positiving long articles', async () => {
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }]
    const makeBrowser = ({ status = 200, html = '<html><body><p>ok</p></body></html>' }) => ({
      process: () => null,
      close: async () => {},
      newContext: async () => ({
        route: async () => {},
        close: async () => {},
        newPage: async () => ({
          setDefaultNavigationTimeout: () => {},
          setDefaultTimeout: () => {},
          url: () => 'https://example.com/page',
          goto: async () => ({ status: () => status, serverAddr: async () => ({ ipAddress: '93.184.216.34' }) }),
          waitForTimeout: async () => {},
          waitForLoadState: async () => {},
          screenshot: async () => Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(128, 9)]),
          evaluate: async (fn) => {
            const dom = new JSDOM(html, { url: 'https://example.com/page' })
            const prevDoc = globalThis.document
            const prevWin = globalThis.window
            globalThis.document = dom.window.document
            globalThis.window = dom.window
            try { return await fn() } finally { globalThis.document = prevDoc; globalThis.window = prevWin }
          },
        }),
      }),
    })

    const [notFound] = await capturePages(['https://example.com/missing'], {
      chromium: { launch: async () => makeBrowser({ status: 404 }) },
      lookup,
    })
    expect(notFound).toMatchObject({ status: 'empty', reason: 'http-404', httpStatus: 404 })

    const [softDeny] = await capturePages(['https://example.com/denied'], {
      chromium: { launch: async () => makeBrowser({ status: 200, html: '<html><head><title>403 Forbidden</title></head><body><p>Access Denied: You do not have permission.</p></body></html>' }) },
      lookup,
    })
    expect(softDeny).toMatchObject({ status: 'blocked', reason: 'bot-wall', httpStatus: 200 })

    const longBody = 'Discussion of security errors like access denied in enterprise apps. '.repeat(30)
    const [article] = await capturePages(['https://example.com/article'], {
      chromium: { launch: async () => makeBrowser({ status: 200, html: `<html><head><title>Error handling</title></head><body><p>${longBody}</p></body></html>` }) },
      lookup,
    })
    expect(article).toMatchObject({ status: 'captured', httpStatus: 200 })
  })

  it('aborts streaming responses over maxBytes, pins native DNS lookups against private IPs, skips oversized cache responses, and stops expired redirects', async () => {
    // 1. Streaming body exceeding maxBytes cancels the reader before buffering the full stream
    let canceled = false
    const stream = new ReadableStream({
      pull(controller) {
        controller.enqueue(new Uint8Array(600))
      },
      cancel() {
        canceled = true
      },
    })
    const oversizedFetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'image/jpeg' }),
      body: stream,
    })
    expect(await fetchPublicImageAsset('https://cdn.example/stream.jpg', {
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchImpl: oversizedFetch,
      maxBytes: 1000,
    })).toBeNull()
    expect(canceled).toBe(true)

    // 2. Native pinned transport (no fetchImpl) refuses DNS rebinding to loopback between hops
    let hops = 0
    const reboundLookup = async () => {
      hops += 1
      return hops === 1
        ? [{ address: '93.184.216.34', family: 4 }]
        : [{ address: '127.0.0.1', family: 4 }]
    }
    expect(await fetchPublicImageAsset('https://rebind.example/pic.jpg', {
      lookup: reboundLookup,
      allowLoopback: false,
      timeoutMs: 2000,
    })).toBeNull()

    // 3. attachImageResponseCache skips oversized content-length before calling response.body()
    const listeners = new Map()
    const cache = attachImageResponseCache({
      on: (ev, fn) => listeners.set(ev, fn),
      off: (ev) => listeners.delete(ev),
    }, { maxBytes: 500 })
    let bodyCalled = false
    listeners.get('response')({
      url: () => 'https://cdn.example/huge.jpg',
      status: () => 200,
      headers: () => ({ 'content-type': 'image/jpeg', 'content-length': '2000' }),
      serverAddr: async () => ({ ipAddress: '93.184.216.34' }),
      body: async () => { bodyCalled = true; return Buffer.alloc(2000) },
    })
    expect(await cache.get('https://cdn.example/huge.jpg')).toBeNull()
    expect(bodyCalled).toBe(false)
    cache.clear()

    // 4. Expired shared deadline stops redirect chains without extra hops
    let fetchCalls = 0
    const slowRedirFetch = async () => {
      fetchCalls += 1
      await new Promise((r) => setTimeout(r, 120))
      return { status: 302, headers: new Headers({ location: 'https://cdn.example/next.jpg' }) }
    }
    expect(await fetchPublicImageAsset('https://cdn.example/r0.jpg', {
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchImpl: slowRedirFetch,
      timeoutMs: 220,
    })).toBeNull()
    expect(fetchCalls).toBeLessThanOrEqual(2)
  })
})
