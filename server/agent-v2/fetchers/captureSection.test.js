import jpeg from 'jpeg-js'
import { JSDOM } from 'jsdom'
import { PNG } from 'pngjs'
import { afterEach, describe, expect, it } from 'vitest'
import { normalizeCaptureTarget } from './captureCrop.js'
import { floatingLayerIds } from './capturePage.js'
import {
  alignBoxToHeading,
  collectSectionCandidates,
  unstickWithin,
  isNearBlank,
  looksBlankShot,
  looksLikeLogoImage,
  matchSectionWord,
  normalizeSectionName,
  pickSectionCandidate,
  SECTION_MIN_SCORE,
  rankImageCandidates,
  scoreSectionCandidate,
  sectionClip,
  sectionLabel,
  sectionQuery,
  sectionShotOptions,
} from './captureSection.js'

const VIEW = { width: 1440, height: 900 }
const wide = (top, height = 700) => ({ top, left: 0, width: 1440, height })

describe('capture target: section', () => {
  it('maps a named section to mode section and keeps the other modes', () => {
    expect(normalizeCaptureTarget('section', '', 'Pricing')).toEqual({ mode: 'section', name: 'pricing' })
    expect(normalizeCaptureTarget({ mode: 'section', name: 'product grid' })).toEqual({ mode: 'section', name: 'product grid' })
    expect(normalizeCaptureTarget('section', '', 'subject')).toEqual({ mode: 'subject' })
    expect(normalizeCaptureTarget('section')).toEqual({ mode: 'subject' })
    expect(normalizeCaptureTarget('subject', '', 'footer')).toEqual({ mode: 'subject' })
    expect(normalizeCaptureTarget('assets')).toEqual({ mode: 'assets' })
    expect(normalizeCaptureTarget('fold', '.hero')).toEqual({ mode: 'selector', selector: '.hero' })
    expect(normalizeCaptureTarget('nonsense')).toEqual({ mode: 'fold' })
  })

  it('cleans section names', () => {
    expect(normalizeSectionName('  Main Subject ')).toBe('')
    expect(normalizeSectionName('<b>FAQ</b>!')).toBe('b faq b')
    expect(sectionLabel('product grid')).toBe('Product grid')
  })
})

describe('section synonyms', () => {
  it('reads synonyms as whole words across ids, classes and headings', () => {
    const pricing = sectionQuery('pricing')
    expect(matchSectionWord('Compare plans', pricing.words)).toBe('plans')
    expect(matchSectionWord('pricing-table__wrap', pricing.words)).toBe('pricing')
    expect(matchSectionWord('explanation', pricing.words)).toBe('')
    expect(matchSectionWord('productGrid', sectionQuery('product grid').words)).toBe('product grid')
    expect(matchSectionWord('What our customers say', sectionQuery('reviews').words)).toBe('customers say')
    expect(matchSectionWord('desktop-only', sectionQuery('hero').words)).toBe('')
  })

  it('groups names and gives landmarks to footer and nav', () => {
    expect(sectionQuery('plans').key).toBe('pricing')
    expect(sectionQuery('footer').tags).toEqual(['FOOTER'])
    expect(sectionQuery('menu').key).toBe('nav')
    expect(sectionQuery('hero').hero).toBe(true)
    expect(sectionQuery('gallery wall').words).toEqual(['gallery wall', 'gallery', 'wall'])
  })
})

describe('section scoring', () => {
  it('prefers a heading over a class word, and skips menus and cookie dialogs', () => {
    const query = sectionQuery('pricing')
    const heading = { via: 'heading', text: 'Pricing', level: 2, box: wide(1800), attrs: 'section' }
    const attr = { via: 'attr', text: 'pricing-grid', box: wide(1900), attrs: 'pricing-grid' }
    const menu = { via: 'heading', text: 'Pricing', level: 3, inChrome: true, box: { top: 0, left: 0, width: 300, height: 40 }, attrs: '' }
    const cookie = { via: 'attr', text: 'cookie-consent plans', box: wide(0, 300), attrs: 'cookie-consent plans' }
    expect(scoreSectionCandidate(heading, query, VIEW)).toBeGreaterThan(scoreSectionCandidate(attr, query, VIEW))
    expect(scoreSectionCandidate(menu, query, VIEW)).toBe(0)
    expect(scoreSectionCandidate(cookie, query, VIEW)).toBe(0)
    expect(pickSectionCandidate([attr, menu, heading], query, VIEW).text).toBe('Pricing')
  })

  it('passes over FAQ questions, and lifts sections with prices and early sections', () => {
    const query = sectionQuery('pricing')
    const faq = { via: 'heading', text: 'Which plan is right for me?', level: 3, box: wide(5600, 400), attrs: '' }
    expect(scoreSectionCandidate(faq, query, VIEW)).toBeLessThan(SECTION_MIN_SCORE)
    const late = { via: 'heading', text: 'Plans and payment', level: 2, box: wide(5200, 600), attrs: '', index: 0 }
    const early = { via: 'heading', text: 'Plans and pricing', level: 2, box: wide(60, 200), attrs: '', index: 1 }
    expect(pickSectionCandidate([late, early], query, VIEW).index).toBe(1)
    expect(pickSectionCandidate([early, { ...late, cues: 6 }], query, VIEW).index).toBe(0)
    expect(sectionQuery('faq').cue).toBe('')
    expect(scoreSectionCandidate(faq, sectionQuery('faq'), VIEW)).toBe(0)
  })

  it('takes the last footer landmark and returns null when nothing matches', () => {
    const query = sectionQuery('footer')
    const picked = pickSectionCandidate([
      { via: 'landmark', text: 'footer', box: wide(400, 300), index: 0 },
      { via: 'landmark', text: 'footer', box: wide(5200, 300), index: 1 },
    ], query, VIEW)
    expect(picked.index).toBe(1)
    expect(pickSectionCandidate([{ via: 'heading', text: 'Our story', level: 2, box: wide(900) }], sectionQuery('pricing'), VIEW)).toBeNull()
  })

  it('only lets landmarks and the hero probe match their own groups', () => {
    const landmark = { via: 'landmark', text: 'footer', box: wide(100, 300) }
    const probe = { via: 'position', text: 'hero', box: wide(80, 700) }
    expect(scoreSectionCandidate(landmark, sectionQuery('pricing'), VIEW)).toBe(0)
    expect(scoreSectionCandidate(probe, sectionQuery('hero'), VIEW)).toBeGreaterThan(0)
    expect(scoreSectionCandidate(probe, sectionQuery('faq'), VIEW)).toBe(0)
  })
})

describe('section layers to hide', () => {
  it('hides small fixed layers, keeps the page wrapper, and keeps the top bar for nav', () => {
    const boxes = [
      { id: 'bar', position: 'fixed', top: 0, width: 1440, height: 80 },
      { id: 'cookie', position: 'fixed', top: 600, width: 400, height: 260 },
      { id: 'wrap', position: 'fixed', top: 0, width: 1440, height: 900 },
      { id: 'side', position: 'sticky', top: 0, width: 300, height: 600 },
    ]
    expect(floatingLayerIds(boxes)).toEqual(['bar', 'cookie'])
    expect(floatingLayerIds(boxes, { keepTopBar: true })).toEqual(['cookie'])
  })
})

describe('section clip', () => {
  it('spans the full content width and caps the height at 1.2 × width, top kept', () => {
    expect(sectionClip({ top: 2000, left: 120, width: 1200, height: 900 }, { width: 1440 })).toEqual({ x: 0, y: 2000, width: 1440, height: 900 })
    expect(sectionClip({ top: 500, left: 0, width: 1440, height: 4000 }, { width: 1440 })).toEqual({ x: 0, y: 500, width: 1440, height: 1728 })
    expect(sectionClip({ top: 3900, left: 0, width: 1440, height: 400 }, { width: 1440, pageHeight: 4100 }).height).toBe(200)
    expect(sectionClip({ top: 10, left: 600, width: 300, height: 400 }, { width: 1440 })).toEqual({ x: 600, y: 10, width: 300, height: 360 })
    expect(sectionClip({ top: 0, left: 0, width: 1440, height: 10 })).toBeNull()
    expect(sectionClip({ top: 60, left: 0, width: 1440, height: 200 }, { width: 1440, minAspect: 0.6 }).height).toBe(864)
  })

  it('shoots a clip that fits the window as a window clip, else a full-page clip', () => {
    const clip = { x: 0, y: 2000, width: 1440, height: 600 }
    expect(sectionShotOptions(clip, { scrollY: 2000 }).clip.y).toBe(0)
    expect(sectionShotOptions(clip, { scrollY: 2000 }).fullPage).toBeUndefined()
    expect(sectionShotOptions({ ...clip, height: 1700 }, { scrollY: 2000 })).toMatchObject({ fullPage: true, clip: { y: 2000 } })
  })
})

describe('section candidates in the page', () => {
  const saved = {}
  afterEach(() => {
    globalThis.document = saved.document
    globalThis.window = saved.window
  })

  it('widens a heading to its section and marks it', () => {
    const dom = new JSDOM(`<body>
      <header><nav><a>Pricing</a></nav></header>
      <main><section id="s1"><div class="inner"><h2>Simple pricing</h2><div class="cards"></div></div></section></main>
      <footer class="site-footer">x</footer></body>`)
    const { document } = dom.window
    const boxes = new Map([
      ['header', { top: 0, left: 0, width: 1440, height: 80 }],
      ['nav', { top: 0, left: 600, width: 400, height: 80 }],
      ['#s1', wide(1500, 800)],
      ['.inner', { top: 1500, left: 120, width: 1200, height: 800 }],
      ['h2', { top: 1520, left: 120, width: 600, height: 48 }],
      ['footer', wide(4000, 300)],
    ])
    for (const [sel, box] of boxes) {
      document.querySelector(sel).getBoundingClientRect = () => box
    }
    saved.document = globalThis.document
    saved.window = globalThis.window
    globalThis.document = document
    globalThis.window = Object.assign(dom.window, { innerHeight: 900, innerWidth: 1440 })
    Object.defineProperty(document.documentElement, 'clientWidth', { value: 1440 })
    const query = sectionQuery('pricing')
    const found = collectSectionCandidates({ ...query, view: VIEW })
    const picked = pickSectionCandidate(found, query, VIEW)
    expect(picked.via).toBe('heading')
    expect(document.querySelector(`[data-a6-sec="${picked.index}"]`).className).toBe('inner')
    const footer = sectionQuery('footer')
    const foot = pickSectionCandidate(collectSectionCandidates({ ...footer, view: VIEW }), footer, VIEW)
    expect(foot.via).toBe('landmark')
    expect(foot.tag).toBe('FOOTER')
  })
})

describe('image filter', () => {
  it('drops logos, icons, svg and strips, and keeps product photos', () => {
    expect(looksLikeLogoImage({ src: 'https://x.com/brand.svg', width: 400, height: 400 })).toBe(true)
    expect(looksLikeLogoImage({ src: 'https://x.com/a.jpg', width: 1200, height: 200 })).toBe(true)
    expect(looksLikeLogoImage({ src: 'https://x.com/img/logo-dark.png', width: 300, height: 300 })).toBe(true)
    expect(looksLikeLogoImage({ src: 'https://x.com/p.png', cls: 'payment-icons', width: 300, height: 300 })).toBe(true)
    expect(looksLikeLogoImage({ src: 'https://x.com/p.jpg', alt: 'Acme logo', width: 300, height: 300 })).toBe(true)
    expect(looksLikeLogoImage({ src: 'https://x.com/p.jpg', alt: 'Runner in the Air Max with the swoosh logo on the side', width: 800, height: 800 })).toBe(false)
    expect(looksLikeLogoImage({ src: 'https://logos.cdn.com/shoe.jpg', cls: 'banner__media', width: 1440, height: 700 })).toBe(false)
  })

  it('judges a strip by the file when its size is known: a photo cropped into a wide tile is kept', () => {
    expect(looksLikeLogoImage({ src: 'https://x.com/tile.jpg', width: 1100, height: 360, naturalWidth: 72, naturalHeight: 96 })).toBe(false)
    expect(looksLikeLogoImage({ src: 'https://x.com/rule.jpg', width: 1100, height: 360, naturalWidth: 1200, naturalHeight: 100 })).toBe(true)
    expect(looksLikeLogoImage({ src: 'https://x.com/bg.jpg', width: 1100, height: 300 })).toBe(true)
  })

  it('ranks the largest non-logo image near the content first', () => {
    const ranked = rankImageCandidates([
      { src: 'https://x.com/logo.png', area: 900_000, width: 1500, height: 600 },
      { src: 'https://x.com/side.jpg', area: 200_000, width: 400, height: 500, top: 2000, left: 0 },
      { src: 'https://x.com/main.jpg', area: 160_000, width: 400, height: 400, top: 200, left: 520, inMain: true },
    ])
    expect(ranked.map((item) => item.src)).toEqual(['https://x.com/main.jpg', 'https://x.com/side.jpg'])
  })
})

describe('blank check', () => {
  const frame = (paint) => {
    const width = 240
    const height = 150
    const data = Buffer.alloc(width * height * 4)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const v = paint(x, y)
        const i = (y * width + x) * 4
        data[i] = v
        data[i + 1] = v
        data[i + 2] = v
        data[i + 3] = 255
      }
    }
    return { width, height, data }
  }

  it('calls a black frame with a tiny spinner blank, and a page with type not blank', () => {
    expect(isNearBlank(frame(() => 0))).toBe(true)
    expect(isNearBlank(frame((x, y) => (Math.abs(x - 120) < 3 && Math.abs(y - 75) < 3 ? 255 : 0)))).toBe(true)
    expect(isNearBlank(frame((x, y) => (y > 40 && y < 60 && x > 30 && x < 200 && x % 4 < 2 ? 20 : 250)))).toBe(false)
  })

  it('does not call a minimal white page with one line of thin text and a logo blank', () => {
    const width = 1440
    const height = 900
    const data = Buffer.alloc(width * height * 4, 255)
    const ink = (x, y) => data.fill(20, (y * width + x) * 4, (y * width + x) * 4 + 3)
    // One line of 1px strokes, 300px wide and 14px tall: the sampled grid nearly misses it.
    for (let y = 440; y < 454; y += 1) for (let x = 570; x < 870; x += 5) ink(x, y)
    // A 30px logo mark at the top left.
    for (let y = 40; y < 70; y += 1) for (let x = 40; x < 70; x += 1) if ((x + y) % 7 === 0) ink(x, y)
    expect(isNearBlank({ width, height, data })).toBe(false)
    // The same page without the text line and logo is blank.
    expect(isNearBlank({ width, height, data: Buffer.alloc(width * height * 4, 255) })).toBe(true)
  })

  it('reads JPEG and PNG bytes and never calls unreadable bytes blank', () => {
    const black = frame(() => 0)
    expect(looksBlankShot(Buffer.from(jpeg.encode(black, 80).data))).toBe(true)
    const png = new PNG({ width: black.width, height: black.height })
    frame((x) => (x % 10 < 5 ? 0 : 255)).data.copy(png.data)
    expect(looksBlankShot(PNG.sync.write(png))).toBe(false)
    expect(looksBlankShot(Buffer.from('not an image'))).toBe(false)
  })
})

describe('section crop alignment', () => {
  it('starts a crop at the title just above the matched block, never mid-table', () => {
    // Slack: the pricing grid sits at 405px under its h1 at 146px.
    const grid = { top: 405, left: 80, width: 1280, height: 899 }
    expect(alignBoxToHeading(grid, 146)).toEqual({ top: 122, left: 80, width: 1280, height: 1182 })
    // No title, or one too far above (another section's), leaves the box alone.
    expect(alignBoxToHeading(grid, null)).toBe(grid)
    expect(alignBoxToHeading(grid, -2000)).toBe(grid)
    // A title inside or below the block does not move it.
    expect(alignBoxToHeading(grid, 500)).toBe(grid)
  })

  it('makes sticky layers inside the section static, so a table header does not cover the first row', () => {
    const dom = new JSDOM(`<body><section data-a6-sec="0"><div id="head" style="position: sticky; top: 64px">Plans</div><table><tr><td>Row</td></tr></table></section>
      <nav id="out" style="position: sticky; top: 0">Nav</nav></body>`)
    const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle }
    globalThis.document = dom.window.document
    globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window)
    try {
      expect(unstickWithin(0)).toBe(1)
      expect(dom.window.document.getElementById('head').style.position).toBe('static')
      expect(dom.window.document.getElementById('out').style.position).toBe('sticky')
      expect(unstickWithin(9)).toBe(0)
    } finally {
      globalThis.document = saved.document
      globalThis.getComputedStyle = saved.getComputedStyle
    }
  })
})
