import { describe, expect, it } from 'vitest'
import { runReferenceHunt, normalizeHuntUrl } from './hunt.js'
import { isAboutTheSubject, isRoundup, isScreenGallery, namesSection, roundupLinks } from './roundup.js'

describe('isRoundup', () => {
  it('spots counted lists, ranked lists and galleries', () => {
    expect(isRoundup({ url: 'https://blog.hubspot.com/website/museum-websites', title: '18 Stunning Museum Websites You Need to See' })).toBe(true)
    expect(isRoundup({ url: 'https://founderjar.com/inspiration/museum-websites', title: 'Museum sites' })).toBe(true)
    expect(isRoundup({ url: 'https://screenrove.com/pricing-pages', title: 'SaaS Pricing Page Examples' })).toBe(true)
    expect(isRoundup({ url: 'https://x.example/blog/best-coffee-websites', title: 'Coffee' })).toBe(true)
  })

  it('leaves the real thing alone', () => {
    expect(isRoundup({ url: 'https://arken.dk/en', title: 'ARKEN Museum of Contemporary Art' })).toBe(false)
    expect(isRoundup({ url: 'https://linear.app/pricing', title: 'Pricing – Linear' })).toBe(false)
    expect(isRoundup({ url: 'https://dropcoffee.com/', title: 'Drop Coffee Roasters' })).toBe(false)
  })
})

describe('roundupLinks', () => {
  const html = `
    <a href="/about">About us</a>
    <a href="https://twitter.com/share?u=1">Tweet</a>
    <h2>1. <a href="https://www.metmuseum.org/?utm_source=hub">The Metropolitan Museum of Art</a></h2>
    <a href="https://www.metmuseum.org/visit">Plan your visit</a>
    <a href='https://louvre.fr/en'>Louvre <b>Museum</b></a>
    <a href="https://blog.hubspot.com/other">Another post</a>
    <a href="https://moma.org">Read more</a>
    <a href="https://www.figma.com/">Figma</a>`

  it('keeps featured sites in page order, one per site, without share, own-site or vendor links', () => {
    expect(roundupLinks(html, 'https://blog.hubspot.com/website/museum-websites')).toEqual([
      { href: 'https://www.metmuseum.org/', text: 'The Metropolitan Museum of Art' },
      { href: 'https://louvre.fr/en', text: 'Louvre Museum' },
    ])
  })
})

describe('roundup review fixes', () => {
  it('does not throw on a stray % in a path', () => {
    expect(() => isAboutTheSubject({ url: 'https://shop.example/50%-off-summer-sale', title: 'Sale' }, 'pricing')).not.toThrow()
  })

  it('never gives the section bonus under a blog path or for a bare "and"', () => {
    expect(namesSection('https://x.example/blog/footers', 'footer')).toBe(false)
    expect(namesSection('https://x.example/x/and', 'footer')).toBe(false)
  })

  it('keeps sites on shared hosts apart and decodes entities in links', () => {
    const html = '<a href="https://a.vercel.app/">Alpha Studio</a><a href="https://b.vercel.app/">Beta Studio</a>'
      + '<a href="https://c.framer.website/">Gamma</a><a href="https://site.example/?a=1&#38;b=2">Site Example</a>'
    expect(roundupLinks(html, 'https://list.example/best').map((link) => link.href)).toEqual([
      'https://a.vercel.app/',
      'https://b.vercel.app/',
      'https://c.framer.website/',
      'https://site.example/?a=1&b=2',
    ])
  })
})

describe('normalizeHuntUrl', () => {
  it('repairs a doubled scheme', () => {
    expect(normalizeHuntUrl('https://https//ploy.ai/blog/pricing-page-examples')).toBe('https://ploy.ai/blog/pricing-page-examples')
  })
})

describe('runReferenceHunt roundups', () => {
  const results = [
    { url: 'https://blog.hub.example/museum-websites', title: '18 Stunning Museum Websites', content: 'museum website inspiration' },
    { url: 'https://list.example/inspiration/museum-websites', title: '28 Best Museum Websites for Design', content: 'museum websites' },
    { url: 'https://arken.example/en', title: 'ARKEN Museum of Contemporary Art', content: 'museum website' },
  ]
  const pages = {
    'https://blog.hub.example/museum-websites': '<a href="https://met.example/">The Met Museum</a><a href="https://heide.example/">Heide Museum</a>',
    'https://list.example/inspiration/museum-websites': '<a href="https://petersen.example/">Petersen</a><a href="https://gibson.example/">The Gibson House</a>',
  }

  async function hunt(frame) {
    const opened = []
    const out = await runReferenceHunt({
      brief: 'museum website footers',
      queries: ['museum website'],
      frame,
      section: 'footer',
      search: async () => ({ results }),
      readPage: async (url) => pages[url] || '',
      capture: async (urls) => {
        opened.push(...urls)
        return urls.map((url) => ({ url, status: 'captured', outlinks: [] }))
      },
      limits: { minCast: 1 },
    })
    return { out, opened }
  }

  it('for a site frame, opens the sites a roundup features and keeps roundups off the keepers', async () => {
    const { out, opened } = await hunt('section')
    const keeperUrls = out.keepers.map((keeper) => keeper.url)
    expect(out.fromRoundups).toBe(4)
    expect(keeperUrls).toEqual(expect.arrayContaining(['https://met.example/', 'https://heide.example/', 'https://arken.example/en']))
    expect(keeperUrls).not.toContain('https://blog.hub.example/museum-websites')
    expect(opened).toContain('https://petersen.example/')
  })

  it('for the image frame, reads no roundup', async () => {
    const { out } = await hunt('image')
    expect(out.fromRoundups).toBe(0)
  })
})

describe('isAboutTheSubject', () => {
  it('spots guides, templates and long article slugs', () => {
    expect(isAboutTheSubject({ url: 'https://jonbishop.co/saas-pricing-page', title: 'Learn from the best · Build a Great SaaS Pricing Page' })).toBe(true)
    expect(isAboutTheSubject({ url: 'https://masurii.github.io/ModernSaaS-LandingPage-Template/pricing', title: 'Simple, Transparent Pricing' })).toBe(true)
    expect(isAboutTheSubject({ url: 'https://x.example/designing-the-new-wired-article-pages', title: 'Wired' })).toBe(true)
  })

  it('leaves real pricing and home pages alone', () => {
    expect(isAboutTheSubject({ url: 'https://gomodern.co/pricing', title: 'Modern · Pricing' })).toBe(false)
    expect(isAboutTheSubject({ url: 'https://heide.com.au/', title: 'Heide Museum of Modern Art' })).toBe(false)
    expect(isAboutTheSubject({ url: 'https://x.example/pricing-and-plans-for-teams', title: 'Plans' }, 'pricing')).toBe(false)
  })

  it('demotes template and section-gallery pages even when they end in /pricing', () => {
    expect(isAboutTheSubject({ url: 'https://paste.page/templates/pricing', title: 'Pricing Page Template' }, 'pricing')).toBe(true)
    expect(isAboutTheSubject({ url: 'https://webanatomy.ai/best-landing-pages/sections/pricing/easy-comparison', title: 'Web Anatomy' }, 'pricing')).toBe(true)
  })
})

describe('namesSection', () => {
  it('matches /pricing and /plans for a pricing hunt, and the section word otherwise', () => {
    expect(namesSection('https://linear.app/pricing', 'pricing')).toBe(true)
    expect(namesSection('https://x.example/plans', 'pricing')).toBe(true)
    expect(namesSection('https://x.example/blog/pricing-guide', 'pricing')).toBe(false)
    expect(namesSection('https://x.example/footer', 'footer')).toBe(true)
    expect(namesSection('https://x.example/pricing/teams', 'pricing')).toBe(true)
    expect(namesSection('https://x.example/pricing-and-plans', 'pricing')).toBe(true)
  })
})

describe('runReferenceHunt refill', () => {
  it('opens reserve pages past the cap when keepers come back blocked', async () => {
    const results = Array.from({ length: 12 }, (_, i) => ({
      url: `https://museum${i}.example/`,
      title: `City Museum ${i} website`,
      content: 'museum website footers',
    }))
    const opened = []
    const out = await runReferenceHunt({
      brief: 'museum website footers',
      queries: ['museum website'],
      frame: 'section',
      section: 'footer',
      search: async () => ({ results }),
      readPage: async () => '',
      capture: async (urls) => {
        opened.push(...urls)
        return urls.map((url, i) => ({ url, status: opened.length <= 8 && i < 2 ? 'blocked' : 'captured', outlinks: [] }))
      },
      limits: { minCast: 1 },
    })
    // First round opens 4 (2 blocked); the refill opens 2 + 1 more from the reserve.
    expect(out.opened.length).toBe(7)
    expect(new Set(opened).size).toBe(7)
  })
})

describe('isScreenGallery', () => {
  it('spots a UI screen gallery and leaves product pages alone', () => {
    expect(isScreenGallery({ url: 'https://mobbin.com/explore/screens/bc72d654', title: 'adidas Web Product Page containing Gallery' })).toBe(true)
    expect(isScreenGallery({ url: 'https://greats.com/products/the-royale-2-0', title: 'The Royale 2.0 - Mineral Black' })).toBe(false)
  })
})

describe('runReferenceHunt image frame', () => {
  const results = [
    { url: 'https://mobbin.example/explore/screens/1', title: 'adidas Web Product Page with sneaker photos', content: 'sneaker product photos' },
    ...['Velvet runner', 'Royale court', 'Retro trainer', 'Canvas low', 'Suede high'].map((name, k) => ({
      url: `https://shoe-${k}.example/p/1`,
      title: `${name} sneaker`,
      content: `${name} product photos`,
    })),
  ]
  const hunt = (brief) => runReferenceHunt({
    brief,
    queries: [brief],
    frame: 'image',
    search: async () => ({ results }),
    capture: async (urls) => urls.map((url) => ({ url, status: 'captured', outlinks: [] })),
    limits: { minCast: 1 },
  })

  it('keeps a UI screen gallery off a product photo board', async () => {
    const out = await hunt('sneaker product photos')
    expect(out.keepers.map((keeper) => keeper.url)).not.toContain('https://mobbin.example/explore/screens/1')
  })

  it('keeps it when the brief asks for screens', async () => {
    const out = await hunt('sneaker app screens photos')
    expect(out.keepers.map((keeper) => keeper.url)).toContain('https://mobbin.example/explore/screens/1')
  })
})
