import { describe, expect, it } from 'vitest'
import {
  HUNT_LIMITS,
  acceptQueries,
  clampHuntLimits,
  coreTokens,
  briefTokens,
  captionSnippet,
  isJunkCandidate,
  isSocialProfile,
  runReferenceHunt,
  selectReferenceBoard,
  shortWhy,
  siteName,
  siteOf,
  weighBySubject,
} from './hunt.js'

const BRIEF = 'quiet paper still life type'

function row(url, title, snippet = '', from = 'search') {
  return { url, title, snippet, from }
}

function boardCandidates() {
  const fillers = Array.from({ length: 12 }, (_, index) => row(
    `https://notes${index}.example/n`,
    `Notes alpha ${index}`,
    'paper',
  ))
  return [
    row('https://press.example/quiet', 'Quiet paper editorial'),
    row('https://press.example/weekly', 'Quiet paper editorial issue'),
    row('https://stock.example/sheet', 'Paper still life on cotton'),
    row('https://desk.example/morning', 'Still life desk study'),
    row('https://dawn.example/light', 'Quiet morning light'),
    row('https://ink.example/type', 'Metal type specimen', '', 'link'),
    ...fillers,
  ]
}

describe('reference hunt limits', () => {
  it('refuses URLs in queries and will not raise the hard caps', () => {
    expect(acceptQueries(['https://example.com/guess']).error).toMatch(/not URLs/)
    expect(acceptQueries(['quiet paper', 'quiet paper', '  ']).queries).toEqual(['quiet paper'])
    const caps = clampHuntLimits({ maxCandidates: 100, maxPages: 40, maxMs: 999999, maxSearchCalls: 0 })
    expect(caps.maxCandidates).toBe(HUNT_LIMITS.maxCandidates)
    expect(caps.maxPages).toBe(HUNT_LIMITS.maxPages)
    expect(caps.maxMs).toBe(HUNT_LIMITS.maxMs)
    expect(caps.maxSearchCalls).toBe(1)
  })
})

describe('selectReferenceBoard', () => {
  it('keeps a range, drops a near-duplicate, and groups by the lesson', () => {
    const board = selectReferenceBoard({ brief: BRIEF, candidates: boardCandidates() })
    expect(board.cast).toBeGreaterThanOrEqual(15)
    expect(board.cast).toBeLessThanOrEqual(25)
    expect(board.keepers.map((item) => item.role)).toEqual(['safe', 'safe', 'safe', 'stretch', 'surprise'])
    expect(board.keepers.map((item) => item.group)).toEqual(['Life', 'Life', 'Paper', 'Quiet', 'Specimen'])
    expect(board.keepers.find((item) => item.role === 'surprise').url).toBe('https://ink.example/type')
    expect(board.nearMisses.some((item) => item.url === 'https://press.example/weekly')).toBe(false)
    expect(board.nearMisses.every((item) => item.group === 'Near misses')).toBe(true)
    // The reserve holds further on-brief pages, never a site already kept or near.
    const sites = new Set(board.keepers.concat(board.nearMisses).map((item) => new URL(item.url).hostname))
    expect(board.reserve.every((item) => !sites.has(new URL(item.url).hostname))).toBe(true)
    expect(board.keepers.every((item) => item.why.split('\n').length === 1)).toBe(true)
    expect(board.ask).toBe('More like these, or less like that?')
    const opened = new Set(board.keepers.concat(board.nearMisses).map((item) => item.url))
    expect(opened.has('https://evil.example/guessed')).toBe(false)
  })

  it('reweights a direction and does not add a URL that was not found', () => {
    const board = selectReferenceBoard({
      brief: BRIEF,
      candidates: boardCandidates(),
      direction: 'more like still life, less like editorial',
      prefer: ['https://evil.example/guessed'],
      avoid: ['https://press.example/quiet'],
    })
    expect(board.keepers.concat(board.nearMisses).some((item) => item.url.includes('evil.example'))).toBe(false)
    expect(board.keepers.some((item) => item.url === 'https://press.example/quiet')).toBe(false)
  })
})

describe('reference hunt candidates', () => {
  const COFFEE = 'independent coffee roasters homepages'

  it('leaves out utility pages and consent vendors by path, link text and host', () => {
    const junk = [
      row('https://onyxcoffeelab.com/pages/subscribe', 'Subscribe & Save on your coffee'),
      row('https://condenast.com/privacy-policy', 'Privacy Policy'),
      row('https://cookiebot.com/en/what-is-behind-powered-by-cookiebot', ''),
      row('https://www.onetrust.com/products/cookie-consent', 'Cookie consent'),
      row('https://shop.example/cart', 'Your bag'),
      row('https://shop.example/account/login', 'Coffee account'),
      row('https://roaster.example/careers', 'Work with coffee people'),
      row('https://roaster.example/about', 'Sign in'),
      row('https://roaster.example/give', 'Donate'),
      row('https://roaster.example/sitemap.xml', 'Coffee sitemap'),
      row('https://facebook.com/HarpersMagazine', 'Harper\'s Magazine', '', 'link'),
      row('https://www.instagram.com/harpersmagazine', '', '', 'link'),
    ]
    for (const candidate of junk) expect(isJunkCandidate(candidate), candidate.url).toBe(true)
    const fine = [
      row('https://onyxcoffeelab.com', 'Onyx Coffee Lab'),
      row('https://shop.example/espresso', 'Espresso'),
      row('https://mag.example/2020/05/the-terms-we-use-for-coffee-roasting-today', 'The words of roasting'),
      row('https://saas.example/pricing', 'Plans & Pricing'),
    ]
    for (const candidate of fine) expect(isJunkCandidate(candidate), candidate.url).toBe(false)
  })

  it('keeps a page whose utility word is a brief word or part of a real name', () => {
    const cases = [
      ['login page design', row('https://dribbble.com/tags/login', 'Login')],
      ['login page design', row('https://ui.example/login-page-design', 'Login page design')],
      ['french press coffee makers', row('https://shop.example/products/french-press', 'Bodum')],
      ['cookie recipes for the holidays', row('https://bake.example/2024/cookie-recipes', 'Holiday cookies')],
      ['coffee subscription boxes', row('https://roaster.example/collections/subscription', 'Coffee')],
      ['coffee brewing gear', row('https://brew.example/guides/french-press', 'French Press Coffee')],
      ['university book covers', row('https://mitpress.mit.edu/books', 'MIT Press')],
    ]
    for (const [brief, candidate] of cases) {
      expect(isJunkCandidate(candidate, briefTokens(brief)), `${brief}: ${candidate.url}`).toBe(false)
    }
    // Without the brief word, a bare utility page is still left out.
    expect(isJunkCandidate(row('https://dribbble.com/login', 'Login'), briefTokens('mobile app onboarding'))).toBe(true)
    expect(isJunkCandidate(row('https://shop.example/pages/subscribe', 'Subscribe'), briefTokens('coffee'))).toBe(true)
    expect(isJunkCandidate(row('https://news.example/press', 'Press'), briefTokens('coffee'))).toBe(true)
    expect(isJunkCandidate(row('https://shop.example/privacy-policy', 'Privacy Policy'), briefTokens('coffee'))).toBe(true)
  })

  it('treats app stores and social profiles as junk, never a whole brand', () => {
    const tokens = briefTokens('pricing pages of modern SaaS tools')
    expect(isJunkCandidate(row('https://x.com/pricing', 'X Premium pricing'), tokens)).toBe(false)
    expect(isJunkCandidate(row('https://apple.com/iphone', 'iPhone'), tokens)).toBe(false)
    expect(isJunkCandidate(row('https://www.spotify.com/us/premium', 'Spotify Premium plans'), tokens)).toBe(false)
    expect(isJunkCandidate(row('https://apps.apple.com/us/app/notion/id1232780281', 'Notion on the App Store'), tokens)).toBe(true)
    expect(isJunkCandidate(row('https://open.spotify.com/artist/123', 'Artist'), tokens)).toBe(true)
    expect(isJunkCandidate(row('https://x.com/notionhq', 'Notion'), tokens)).toBe(true)
    expect(isJunkCandidate(row('https://linkedin.com/company/notion', 'Notion'), tokens)).toBe(true)
    expect(isJunkCandidate(row('https://youtube.com/@notion', 'Notion'), tokens)).toBe(true)
    expect(isSocialProfile('https://pinterest.com/pin/123')).toBe(false)
  })

  it('needs a followed link to name the brief, and keeps one page per site', () => {
    const board = selectReferenceBoard({
      brief: COFFEE,
      candidates: [
        row('https://onyxcoffeelab.com', 'Onyx Coffee Lab — Independent coffee roasters'),
        row('https://www.onyxcoffeelab.com/collections/coffee', 'Coffee roasters shop | Onyx Coffee Lab'),
        row('https://passengercoffee.com', 'Passenger Coffee | Independent roasters'),
        row('https://coava.co.uk', 'Coava Coffee Roasters'),
        row('https://shop.coava.co.uk/beans', 'Coava independent coffee beans'),
        row('https://airtable.com/lp/try', 'Try it now', '', 'link'),
        row('https://blog.example/coffee-roasters-guide', 'A guide', '', 'link'),
      ],
    })
    const all = board.keepers.concat(board.nearMisses)
    const sites = all.map((item) => siteOf(item.url))
    expect(new Set(sites).size).toBe(sites.length)
    expect(all.some((item) => item.url.includes('airtable'))).toBe(false)
    expect(all.some((item) => item.url.includes('blog.example'))).toBe(true)
    expect(board.repeats).toBe(2)
  })

  it('never makes a page with no brief word the surprise or stretch, and says the board is short', () => {
    const board = selectReferenceBoard({
      brief: COFFEE,
      candidates: [
        row('https://onyxcoffeelab.com', 'Onyx Coffee Lab — Independent coffee roasters'),
        row('https://passengercoffee.com', 'Passenger Coffee | Independent roasters'),
        row('https://weather.example', 'Weather today'),
        row('https://news.example', 'Headlines'),
      ],
    })
    expect(board.keepers.map((item) => item.role)).toEqual(['safe', 'safe'])
    expect(board.keepers.every((item) => item.score > 0)).toBe(true)
    expect(board.nearMisses).toEqual([])
    expect(board.short).toBe(true)
  })

  it('fills the stretch from the thinnest on-brief page when every page names several brief words', () => {
    const sites = ['onyx', 'passenger', 'coava', 'verve', 'colonna', 'counterculture']
    const board = selectReferenceBoard({
      brief: COFFEE,
      candidates: sites.map((name, index) => row(
        `https://${name}coffee.com`,
        index < 4 ? `${name} independent coffee roasters` : `${name} coffee roasters`,
      )),
    })
    expect(board.keepers.map((item) => item.role)).toEqual(['safe', 'safe', 'safe', 'stretch', 'surprise'])
    expect(board.keepers.every((item) => item.score > 0)).toBe(true)
    expect(board.short).toBe(false)
  })

  it('names the site and keeps the caption why short', () => {
    expect(siteName('Onyx Coffee Lab — Independent coffee roasters, Arkansas', 'https://onyxcoffeelab.com/')).toBe('Onyx Coffee Lab')
    expect(siteName('Pricing | Webflow', 'https://webflow.com/pricing')).toBe('Webflow')
    expect(siteName('Airtable Pricing | Plans for teams of all sizes', 'https://airtable.com/pricing')).toBe('Airtable')
    expect(siteName('Snow Fall: The Avalanche at Tunnel Creek - The New York Times', 'https://nytimes.com/x')).toBe('The New York Times')
    expect(siteName('', 'https://www.cookiebot.com/en')).toBe('Cookiebot')
    expect(siteName('Slack pricing plans | Slack', 'https://slack.com/pricing')).toBe('Slack')
    expect(siteOf('https://www.newyorker.com/a')).toBe(siteOf('https://newyorker.com/b'))
    expect(siteOf('https://shop.coava.co.uk/x')).toBe('coava.co.uk')
    expect(shortWhy('safe', ['independent', 'coffee', 'roasters'])).toBe('Safe fit: independent, coffee, roasters')
    expect(shortWhy('near', ['coffee'])).toBe('Near miss')
    expect(shortWhy('stretch', ['extraordinarily', 'unbelievably', 'overwhelmingly', 'incomprehensibly']).length).toBeLessThanOrEqual(60)
    const board = selectReferenceBoard({ brief: BRIEF, candidates: boardCandidates() })
    for (const item of board.keepers.concat(board.nearMisses)) {
      expect(item.site).toBeTruthy()
      expect(item.shortWhy.length).toBeLessThanOrEqual(60)
      expect(item.why.length).toBeGreaterThan(0)
    }
  })
})

describe('runReferenceHunt', () => {
  it('opens only search URLs and links from those pages, and stops on the clock', async () => {
    const opened = []
    let clock = 0
    const result = await runReferenceHunt({
      brief: BRIEF,
      queries: ['quiet paper still life', 'editorial paper'],
      search: async () => ({
        results: boardCandidates().filter((item) => item.from === 'search').map((item) => ({
          url: item.url,
          title: item.title,
          content: item.snippet,
        })),
      }),
      capture: async (urls) => {
        opened.push(...urls)
        return urls.map((url) => ({
          url,
          finalUrl: url,
          status: 'captured',
          outlinks: url.endsWith('/quiet')
            ? [
              { href: 'https://ink.example/type', text: 'Metal type specimen' },
              { href: 'https://cookiebot.com/en/what-is-behind', text: 'Powered by Cookiebot' },
              { href: 'https://press.example/privacy', text: 'Privacy' },
              { href: 'https://shop.example/gifts', text: 'Gift cards' },
            ]
            : [],
          crops: [{ kind: 'subject', section: 'Subject', sourceUrl: url, bytes: Buffer.from('crop') }],
        }))
      },
      limits: { minCast: 20, maxPages: 8, maxMs: 5_000 },
      now: () => clock,
    })
    expect(result.error).toBeUndefined()
    expect(result.keepers.find((item) => item.role === 'surprise').url).toBe('https://ink.example/type')
    expect(opened).toContain('https://ink.example/type')
    expect(opened.some((url) => /cookiebot|privacy|gifts/.test(url))).toBe(false)
    expect(opened.every((url) => url.startsWith('https://'))).toBe(true)
    expect(opened).not.toContain('https://evil.example/guessed')
    expect(new Set(opened).size).toBeLessThanOrEqual(8)

    clock = 0
    const stopped = await runReferenceHunt({
      brief: BRIEF,
      queries: ['quiet paper'],
      search: async () => {
        clock = 10_000
        return { results: [{ url: 'https://press.example/quiet', title: 'Quiet paper editorial' }] }
      },
      capture: async () => {
        throw new Error('should not capture after the clock')
      },
      limits: { maxMs: 1_000, minCast: 1 },
      now: () => clock,
    })
    expect(stopped.opened).toEqual([])
    expect(stopped.keepers.length).toBeGreaterThan(0)
  })

  it('does not fetch a preferred URL that search did not return', async () => {
    const opened = []
    await runReferenceHunt({
      brief: BRIEF,
      queries: ['quiet paper still life'],
      prefer: ['https://evil.example/guessed'],
      search: async () => ({
        results: [{ url: 'https://stock.example/sheet', title: 'Paper still life on cotton' }],
      }),
      capture: async (urls) => {
        opened.push(...urls)
        return urls.map((url) => ({ url, finalUrl: url, status: 'captured', outlinks: [] }))
      },
      limits: { minCast: 1, maxPages: 4 },
    })
    expect(opened).toEqual(['https://stock.example/sheet'])
  })

  // A6-654: following links on a thin cast used up the page cap, so a keeper
  // could land without ever being opened.
  it('leaves room in the page cap to open every keeper', async () => {
    const opened = []
    const result = await runReferenceHunt({
      brief: BRIEF,
      queries: ['quiet paper still life'],
      search: async () => {
        const all = boardCandidates()
        const fillers = all.filter((item) => item.url.includes('notes'))
        const strong = all.filter((item) => !fillers.includes(item) && item.url !== 'https://press.example/weekly')
        return { results: [...fillers, ...strong] }
      },
      capture: async (urls) => {
        opened.push(...urls)
        return urls.map((url) => ({ url, finalUrl: url, status: 'captured', outlinks: [] }))
      },
      limits: { minCast: 20, maxPages: 8 },
    })
    expect(result.thin).toBe(true)
    expect(opened.length).toBeLessThanOrEqual(8)
    for (const keeper of result.keepers) expect(opened).toContain(keeper.url)
  })
})

describe('runReferenceHunt frame', () => {
  async function targets(args) {
    const calls = []
    const out = await runReferenceHunt({
      brief: BRIEF,
      queries: [BRIEF],
      search: async () => ({ results: boardCandidates() }),
      capture: async (urls, options) => {
        calls.push(options)
        return urls.map((url) => ({ url, status: 'captured', outlinks: [] }))
      },
      ...args,
    })
    return { calls, out }
  }

  it('captures every page in the one frame it was given', async () => {
    const plain = await targets({})
    expect(plain.calls.length).toBeGreaterThan(0)
    expect(plain.calls.every((options) => options.target === 'subject' && !options.section)).toBe(true)
    expect(plain.out.frame).toEqual({ frame: 'section', section: 'subject' })
    const windowed = await targets({ frame: 'window' })
    expect(windowed.calls.every((options) => options.target === 'fold')).toBe(true)
    const images = await targets({ frame: 'image' })
    expect(images.calls.every((options) => options.target === 'assets' && options.assetLimit === 2)).toBe(true)
    const named = await targets({ frame: 'section', section: 'Hero' })
    expect(named.calls.every((options) => options.target === 'section' && options.section === 'hero')).toBe(true)
  })
})

describe('picture-level relevance and same-site pages', () => {
  const PRICING = 'pricing pages of modern SaaS tools'
  const field = () => [
    row('https://linear.app/pricing', 'Pricing – Linear', 'Plans for modern teams.'),
    row('https://notion.com/pricing', 'Notion Pricing Plans', 'Compare plans.'),
    row('https://figma.com/pricing', 'Figma pricing: plans for every team', 'Design tools pricing.'),
    row('https://slack.com/pricing', 'Slack pricing plans', 'Compare Slack pricing.'),
    row('https://airtable.com/pricing', 'Airtable Pricing', 'Compare Airtable plans and pricing.'),
    row('https://airtable.com/integrations/salesforce', 'Salesforce: leverage CRM data across teams and tools', '', 'link'),
    row('https://loom.com/pricing', 'Loom Pricing', 'Video messaging tools pricing pages.'),
  ]

  it('finds the subject word most titles share, weighing words by how many pages carry them', () => {
    const tokens = ['pricing', 'pages', 'modern', 'saas', 'tools']
    const scored = field().map((item) => ({ ...item, hits: tokens.filter((t) => `${item.title} ${item.snippet}`.toLowerCase().includes(t)), score: 3 }))
    expect(coreTokens(scored, tokens)).toEqual(['pricing'])
    const weighed = weighBySubject(scored, tokens)
    const side = weighed.find((item) => item.url.includes('integrations'))
    expect(side).toMatchObject({ offCore: true, score: 1.5 })
    expect(weighed.filter((item) => item.offCore)).toHaveLength(1)
    // A small field has no subject word: nothing is demoted.
    expect(coreTokens(scored.slice(0, 3), tokens)).toEqual([])
  })

  it('does not keep a page that names only a side word over pages that name the subject', () => {
    const board = selectReferenceBoard({ brief: PRICING, candidates: field() })
    const urls = board.keepers.map((item) => item.url)
    expect(urls).not.toContain('https://airtable.com/integrations/salesforce')
    expect(urls.filter((url) => url.includes('airtable.com'))).toHaveLength(1)
  })

  it("keeps a keeper's other pages of the same site as siblings to swap to", () => {
    const board = selectReferenceBoard({ brief: PRICING, candidates: field(), limits: { maxKeepers: 5 } })
    const keptSites = new Set(board.keepers.map((item) => siteOf(item.url)))
    expect(board.siblings.length).toBeGreaterThan(0)
    for (const sibling of board.siblings) {
      expect(keptSites.has(siteOf(sibling.url))).toBe(true)
      expect(board.keepers.some((item) => item.url === sibling.url)).toBe(false)
    }
  })
})

describe('caption snippet', () => {
  it('says what the picture shows, not the brief words', () => {
    expect(captionSnippet({ title: 'Capri Triple White | Koio', url: 'https://koio.co/products/capri', site: 'Koio' })).toBe('Capri Triple White')
    expect(captionSnippet({ title: 'Onyx Coffee Lab — Independent roasters', url: 'https://onyxcoffeelab.com', site: 'Onyx Coffee Lab' })).toBe('Independent roasters')
    expect(captionSnippet({ title: 'Pricing | Slack', url: 'https://slack.com/pricing', site: 'Slack' })).toBe('Pricing')
    // Alt text wins when it says something.
    expect(captionSnippet({ title: 'Shop | Koio', url: 'https://koio.co/x', site: 'Koio', alt: 'White leather sneaker, side view' })).toBe('White leather sneaker, side view')
    // A title that only names the site gives nothing to add.
    expect(captionSnippet({ title: 'Koio', url: 'https://koio.co', site: 'Koio' })).toBe('')
    expect(captionSnippet({ title: 'An extraordinarily long page title that goes on and on about shoes | Koio', url: 'https://koio.co', site: 'Koio' }).length).toBeLessThanOrEqual(44)
  })
})

describe('product path scoring and count scaling', () => {
  it('prefers real product pages over store homepages when frame is image', async () => {
    const candidates = [
      { url: 'https://045usmc.com/en', title: '045 USMC Japanese Canvas Bags', content: 'Japanese canvas tote bag shop.' },
      { url: 'https://hosono-jp.com/en', title: 'Hosono Japanese Canvas Bags', content: 'Japanese canvas tote bag shop.' },
      { url: 'https://meyame.jp/en/products/big-tote', title: 'Big Tote | MEYAME', content: 'Japanese canvas tote bag.' },
      { url: 'https://niceness.jp/en/products/l-lesh-3', title: 'L.LESH 3 | NICENESS', content: 'Japanese canvas tote bag.' },
      { url: 'https://ichizawa-kyoto.com/products/h-13', title: 'H-13 | Ichizawa', content: 'Japanese canvas tote bag.' },
      { url: 'https://cohana.shop/products/45-026', title: 'Tool Tote | Cohana', content: 'Japanese canvas tote bag.' },
      { url: 'https://nakagawa-masashichi.jp/shop/g/g4547639699022/', title: 'Partition Tote | Nakagawa', content: 'Japanese canvas tote bag.' },
    ]
    const result = await runReferenceHunt({
      brief: 'Japanese canvas tote bag product shots',
      queries: ['Japanese canvas tote bag'],
      frame: 'image',
      search: async () => ({ results: candidates }),
      capture: async (urls) => urls.map((url) => ({ url, finalUrl: url, status: 'captured', outlinks: [] })),
      limits: { minCast: 5, maxPages: 8 },
    })
    const keeperUrls = result.keepers.map((k) => k.url)
    expect(keeperUrls).toEqual(expect.arrayContaining([
      'https://meyame.jp/en/products/big-tote',
      'https://niceness.jp/en/products/l-lesh-3',
      'https://ichizawa-kyoto.com/products/h-13',
      'https://cohana.shop/products/45-026',
      'https://nakagawa-masashichi.jp/shop/g/g4547639699022',
    ]))
    expect(keeperUrls).not.toContain('https://045usmc.com/en')
    expect(keeperUrls).not.toContain('https://hosono-jp.com/en')
  })

  it('scales up to count 9 keepers and exposes unopenedCandidates', async () => {
    const names = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliet', 'Kilo', 'Lima', 'Mike', 'November']
    const candidates = names.map((name, i) => ({
      url: `https://maker${i}.example/products/bag-${i}`,
      title: `${name} Japanese canvas tote bag`,
      content: 'Japanese canvas tote bag product.',
    }))
    const result = await runReferenceHunt({
      brief: 'Japanese canvas tote bag product',
      queries: ['Japanese canvas bag'],
      frame: 'image',
      count: 9,
      search: async () => ({ results: candidates }),
      capture: async (urls) => urls.map((url) => ({ url, finalUrl: url, status: 'captured', outlinks: [] })),
    })
    expect(result.keepers).toHaveLength(9)
    expect(result.unopenedCandidates.length).toBeGreaterThan(0)
    expect(result.unopenedCandidates.every((c) => !result.opened.includes(c.url))).toBe(true)

    const capped = await runReferenceHunt({
      brief: 'Japanese canvas tote bag product',
      queries: ['Japanese canvas bag'],
      frame: 'image',
      count: 9,
      limits: { maxKeepers: 4, maxPages: 6 },
      search: async () => ({ results: candidates }),
      capture: async (urls) => urls.map((url) => ({ url, finalUrl: url, status: 'captured', outlinks: [] })),
    })
    expect(capped.keepers).toHaveLength(4)
    expect(capped.opened.length).toBeLessThanOrEqual(6)
  })
})
