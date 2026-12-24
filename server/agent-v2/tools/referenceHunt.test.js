import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CAPABILITY, resolveIdentityCapabilityAccess } from '../access/capabilityPolicy.js'
import { EXTRA_IMAGES } from '../memory/boardGlance.js'
import { getCoreToolsForUser } from './index.js'
import { handler, huntSummary, pickPicture, swapLine } from './referenceHunt.js'
import { initVault } from '../../../src/commands/init.js'
import jpeg from 'jpeg-js'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

/**
 * A JPEG with real detail (dark bars on light), so it passes the blank check,
 * and a dark block placed by `seed`, so each page's picture is its own.
 */
function shotOf(width, height, seed = 0) {
  const data = Buffer.alloc(width * height * 4, 235)
  const bx = (seed * 97) % (width - 160)
  const by = (seed * 53) % (height - 160)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const bar = (x >> 5) % 3 === 0 && (y >> 4) % 2 === 0
      const block = x >= bx && x < bx + 160 && y >= by && y < by + 160
      if (bar || block) data.fill(block ? 10 : 40, (y * width + x) * 4, (y * width + x) * 4 + 3)
    }
  }
  return Buffer.from(jpeg.encode({ width, height, data }, 70).data)
}

const seedOf = (url) => [...String(url)].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) % 1009, 7)
const shots = new Map()
/** One picture per page, cached. */
function shot(url, width = 720, height = 450) {
  const key = `${url} ${width}x${height}`
  if (!shots.has(key)) shots.set(key, shotOf(width, height, seedOf(url)))
  return shots.get(key)
}
const square = (url) => shot(url, 600, 600)

function results() {
  return [
    { url: 'https://stock.example/sheet', title: 'Paper still life on cotton' },
    { url: 'https://desk.example/morning', title: 'Still life desk study' },
    { url: 'https://press.example/quiet', title: 'Quiet paper editorial' },
    { url: 'https://dawn.example/light', title: 'Quiet morning light' },
    { url: 'https://ink.example/type', title: 'Metal type specimen' },
    ...Array.from({ length: 12 }, (_, index) => ({
      url: `https://notes${index}.example/n`,
      title: `Notes alpha ${index}`,
      content: 'paper',
    })),
  ]
}

describe('reference_hunt', () => {
  const clean = []
  afterEach(async () => {
    await Promise.all(clean.splice(0).map((path) => rm(path, { recursive: true, force: true })))
  })

  async function vault() {
    const root = await mkdtemp(join(tmpdir(), 'a6-hunt-'))
    clean.push(root)
    const dir = join(root, 'vault')
    const ctx = { env: { ...process.env, A6_APPDATA: join(root, 'appdata'), HOME: root }, platform: 'linux' }
    await initVault(dir, ctx)
    return { dir, ctx }
  }

  it('stays off until Capture pages is on', async () => {
    const base = resolveIdentityCapabilityAccess({ userEmail: 'local', userId: 'local' })
    const names = (access) => getCoreToolsForUser({ capabilityAccess: access }).map((tool) => tool.function.name)
    expect(names(base)).not.toContain('reference_hunt')
    expect(names({ ...base, [CAPABILITY.CAPTURE_PAGES]: true })).toContain('reference_hunt')
    expect(await handler({ brief: 'quiet paper', queries: ['quiet paper'] }, { capturePages: false })).toMatchObject({
      code: 'CAPTURE_PAGES_OFF',
    })
  })

  it('places grouped keepers and does not open a URL search did not return', async () => {
    const { dir, ctx } = await vault()
    const opened = []
    const batches = []
    const result = await handler({
      brief: 'quiet paper still life type',
      queries: ['quiet paper still life'],
      prefer: ['https://evil.example/guessed'],
      title: 'Quiet paper',
    }, {
      ...ctx,
      vaultRoot: dir,
      capturePages: true,
      huntLimits: { minCast: 15, maxPages: 8 },
      search: async () => ({ results: results() }),
      capture: async (urls) => {
        opened.push(...urls)
        return urls.map((url) => ({
          url,
          finalUrl: url,
          status: 'captured',
          outlinks: [],
          crops: [{ kind: 'subject', section: 'Subject', sourceUrl: url, bytes: shot(url) }],
        }))
      },
      getStoreState: () => ({ shapes: {}, currentPageId: 'page-1' }),
      clientBridge: {
        applyCanvasBatch: async (batch) => {
          batches.push(batch)
          return {
            confirmed: true,
            applied: batch.operations.length,
            createdIds: batch.operations.map((op) => op.params?.config?.id).filter(Boolean),
            success: true,
          }
        },
        navigate: async () => ({ ok: true }),
      },
    })
    expect(opened).not.toContain('https://evil.example/guessed')
    expect(opened.every((url) => results().some((row) => row.url === url))).toBe(true)
    expect(result.placed).toBe(true)
    expect(result.ask).toMatch(/More like these/)
    expect(result.keepers.map((item) => item.role)).toEqual(['safe', 'safe', 'safe', 'stretch', 'surprise'])
    const labels = batches[0].operations
      .filter((op) => op.params?.config?.meta?.role === 'tray-section-label')
      .map((op) => op.params.config.content)
    expect(labels.some((label) => label.toUpperCase().startsWith('NEAR MISSES'))).toBe(true)
    expect(labels.some((label) => label.toUpperCase().startsWith('SUBJECTS · 5'))).toBe(true)
    // One uniform grid: every keeper picture has the same cell and its why line as caption.
    const keeperImages = batches[0].operations
      .filter((op) => op.params?.type === 'image' && op.params.config.meta?.section === 'Subjects')
    expect(keeperImages).toHaveLength(5)
    expect(new Set(keeperImages.map((op) => `${op.params.config.w}x${op.params.config.h}`)).size).toBe(1)
    // The caption names the source first, then a short why; the full why stays in the result.
    const captions = keeperImages.map((op) => op.params.config.matteCaption)
    expect(captions.map((caption) => caption.split(' · ')[0])).toEqual(result.keepers.map((item) => item.site))
    // The caption says what the picture shows (the page title), not the scoring words.
    expect(captions[0]).toBe('Stock · Paper still life on cotton')
    expect(captions.every((caption) => caption.length <= 100)).toBe(true)
    expect(result.keepers.every((item) => item.why.length > 0)).toBe(true)
    expect(keeperImages.every((op) => op.params.config.matteFrame === true && op.params.config.fit === 'cover')).toBe(true)
    expect(batches[0].operations.some((op) => op.params?.type === 'note')).toBe(false)
    expect(result.frame).toEqual({ frame: 'section', section: 'subject' })
    expect(result.summary).toMatch(/More like these/)
    expect(result.delivered).toEqual({ subject: 5, image: 0, page: 0, 'full-page': 0, none: 0 })
    expect(result.keepers.every((item) => item.picture === 'subject')).toBe(true)
    expect(result.summary).toMatch(/Placed 5 keepers; 5 hold the frame/)
    expect(result.summary).toMatch(/the main subject of each page\), plus \d near miss/)
  })

  // A6-654: a keeper whose page gave no crop used to land as a page screenshot
  // or a bare note while the summary still said "Placed 5 keepers".
  it('uses the page image when there is no crop, and names keepers that landed without one', async () => {
    const { dir, ctx } = await vault()
    const batches = []
    const kindFor = (url) => {
      if (url.includes('desk.example')) return 'hero'
      if (url.includes('press.example')) return 'fold'
      if (url.includes('stock.example') || url.includes('ink.example')) return 'crop'
      // dawn.example and every near miss time out, so there is nothing to swap in.
      return 'timeout'
    }
    const result = await handler({
      brief: 'quiet paper still life type',
      queries: ['quiet paper still life'],
      title: 'Quiet paper',
    }, {
      ...ctx,
      vaultRoot: dir,
      capturePages: true,
      huntLimits: { minCast: 15, maxPages: 8 },
      search: async () => ({ results: results() }),
      capture: async (urls) => urls.map((url) => {
        const kind = kindFor(url)
        if (kind === 'timeout') return { url, status: 'timeout', reason: 'page' }
        return {
          url,
          finalUrl: url,
          status: 'captured',
          outlinks: [],
          fold: shot(url),
          crops: kind === 'crop' ? [{ kind: 'subject', section: 'Subject', sourceUrl: url, bytes: shot(url) }] : [],
          heroes: kind === 'hero' ? [{ src: `${url}/hero.png`, mime: 'image/png', bytes: square(url) }] : [],
        }
      }),
      getStoreState: () => ({ shapes: {}, currentPageId: 'page-1' }),
      clientBridge: {
        applyCanvasBatch: async (batch) => {
          batches.push(batch)
          return {
            confirmed: true,
            createdIds: batch.operations.map((op) => op.params?.config?.id).filter(Boolean),
          }
        },
      },
    })
    const byUrl = Object.fromEntries(result.keepers.map((item) => [item.url, item.picture]))
    for (const [url, picture] of Object.entries(byUrl)) {
      const expected = { crop: 'subject', hero: 'image', fold: 'page', timeout: 'none' }[kindFor(url)]
      expect(picture, url).toBe(expected)
    }
    expect(Object.values(byUrl)).toEqual(expect.arrayContaining(['image', 'page', 'none']))
    expect(result.delivered.image).toBeGreaterThan(0)
    expect(result.summary).not.toMatch(/Every keeper/)
    expect(result.summary).toMatch(/1 keeper has no picture \(named in the tray footer\): https:\/\/dawn\.example/)
    // No sticky for the bare keeper: one small footer line names it.
    expect(batches[0].operations.some((op) => op.params?.type === 'note')).toBe(false)
    const hint = batches[0].operations.find((op) => op.params?.config?.meta?.role === 'tray-hint')
    expect(hint.params.config.content).toMatch(/^No picture: Dawn\. /)
    expect(result.summary).toMatch(/Off frame \(shown as the first screen\): https:\/\/press\.example/)
    expect(result.summary).toMatch(/Off frame \(shown as the page image\): https:\/\/desk\.example/)
    expect(result.summary).toMatch(/Placed 5 keepers; 2 hold the frame/)
    expect(result.summary).toMatch(/Glance at the tray/)
    expect(result.summary).not.toMatch(/near miss|Swapped/)
    expect(result.swaps).toEqual([])
    // Off-frame keepers sit in their own smaller row, fitted whole, never under the frame's label.
    const off = batches[0].operations.filter((op) => op.params?.type === 'image' && op.params.config.meta?.section === 'Off frame')
    expect(off).toHaveLength(2)
    expect(off.every((op) => op.params.config.fit === 'contain')).toBe(true)
    expect(off.map((op) => op.params.config.matteCaption)).toEqual(expect.arrayContaining(['Press · shown as the first screen']))
    const heroImage = batches[0].operations.find((op) => op.params?.config?.meta?.page?.imageUrl?.endsWith('/hero.png'))
    expect(heroImage).toBeTruthy()
  })

  it('does not say the tray is on the board when the board did not confirm it', () => {
    const summary = huntSummary({ placed: false, keepers: [], ask: 'More like these, or less like that?' }, {})
    expect(summary).toMatch(/did not confirm/)
    expect(summary).not.toMatch(/Placed/)
  })

  it('picks a crop, then the page image, then the page screenshot', () => {
    const page = (assets) => ({ status: 'captured', assets: { crops: [], heroes: [], fold: null, ...assets } })
    expect(pickPicture(page({ crops: [{ href: 'c' }], heroes: [{ href: 'h' }], fold: 'f' })).picture).toBe('subject')
    expect(pickPicture(page({ heroes: [{ href: 'h', src: 'https://x/h.png' }], fold: 'f' }))).toMatchObject({ picture: 'image', src: 'h', kind: 'asset' })
    expect(pickPicture(page({ fold: 'f' }))).toMatchObject({ picture: 'page', kind: 'fold' })
    expect(pickPicture(page({}))).toMatchObject({ picture: 'none', reason: 'no-picture' })
    expect(pickPicture({ status: 'timeout' })).toMatchObject({ picture: 'none', reason: 'not-opened' })
    expect(pickPicture(undefined)).toMatchObject({ picture: 'none', reason: 'not-opened' })
  })

  async function hunt(args, pageFor) {
    const { dir, ctx } = await vault()
    const batches = []
    const calls = []
    const result = await handler({ brief: 'quiet paper still life type', queries: ['quiet paper still life'], ...args }, {
      ...ctx,
      vaultRoot: dir,
      capturePages: true,
      huntLimits: { minCast: 15, maxPages: 8 },
      search: async () => ({ results: results() }),
      capture: async (urls, options) => {
        calls.push(options)
        return urls.map((url) => ({ url, finalUrl: url, status: 'captured', outlinks: [], ...pageFor(url) }))
      },
      getStoreState: () => ({ shapes: {}, currentPageId: 'page-1' }),
      clientBridge: {
        applyCanvasBatch: async (batch) => {
          batches.push(batch)
          return { confirmed: true, createdIds: batch.operations.map((op) => op.params?.config?.id).filter(Boolean) }
        },
      },
    })
    const images = (batches[0]?.operations || []).filter((op) => op.params?.type === 'image')
    return { result, calls, images }
  }

  const cells = (images, section) => images
    .filter((op) => op.params.config.meta?.section === section)
    .map((op) => ({ w: op.params.config.w, h: op.params.config.h }))

  it('holds the window frame: captures the first screen and names a keeper that fell back', async () => {
    const { result, calls, images } = await hunt({ frame: 'window' }, (url) => {
      if (url.includes('notes')) return { status: 'timeout' }
      return url.includes('desk.example')
        ? { crops: [{ kind: 'subject', section: 'Subject', sourceUrl: url, bytes: shot(url) }] }
        : { fold: shot(url), crops: [{ kind: 'subject', section: 'Subject', sourceUrl: url, bytes: shot(url) }] }
    })
    expect(calls.every((options) => options.target === 'fold')).toBe(true)
    expect(result.frame).toEqual({ frame: 'window', section: null })
    const desk = result.keepers.find((item) => item.url.includes('desk.example'))
    expect(desk).toMatchObject({ picture: 'subject', held: false, shows: 'section' })
    expect(result.keepers.filter((item) => item.held)).toHaveLength(4)
    expect(result.summary).toMatch(/the first screen of each site/)
    expect(result.summary).toMatch(/Placed 5 keepers; 4 hold the frame \(the first screen of each site\)/)
    expect(result.summary).toMatch(/Off frame \(shown as a crop of the page subject\): https:\/\/desk\.example/)
    const websites = cells(images, 'Websites')
    expect(websites).toHaveLength(4)
    expect(new Set(websites.map((cell) => `${cell.w}x${cell.h}`)).size).toBe(1)
    expect((websites[0].h - 50) / websites[0].w).toBeCloseTo(940 / 1440, 1)
    expect(cells(images, 'Off frame')).toHaveLength(1)
    const shown = images.filter((op) => op.params.config.meta?.section === 'Websites')
    expect(shown.every((op) => op.params.config.fit === 'cover')).toBe(true)
  })

  it('holds the full-page frame: every page becomes a strip of the same shape', async () => {
    const { result, images } = await hunt({ frame: 'full-page' }, (url) => ({
      fold: shot(url),
      full: url.includes('stock.example') ? shot(url, 400, 500) : shot(url, 400, 1600),
    }))
    expect(result.keepers.every((item) => item.picture === 'full-page' && item.held)).toBe(true)
    expect(result.delivered['full-page']).toBe(5)
    expect(result.summary).toMatch(/Placed 5 keepers; 5 hold the frame/)
    const strips = cells(images, 'Full pages')
    expect(new Set(strips.map((cell) => `${cell.w}x${cell.h}`)).size).toBe(1)
    expect((strips[0].h - 50) / strips[0].w).toBeCloseTo(2.5, 1)
    const near = cells(images, 'Near misses')
    expect(near.length).toBeGreaterThan(0)
    expect(near[0].w).toBeLessThan(strips[0].w)
  })

  it('holds the image frame: asks for image files and shows the first one', async () => {
    const { result, calls, images } = await hunt({ frame: 'image' }, (url) => ({
      fold: shot(url),
      images: [{ bytes: square(url), mime: 'image/jpeg', imageUrl: `${url}/shot.jpg`, kind: 'img' }],
      assetOnly: true,
    }))
    expect(calls.every((options) => options.target === 'assets' && options.assetLimit === 2)).toBe(true)
    expect(result.keepers.every((item) => item.picture === 'image' && item.held)).toBe(true)
    const shown = images.filter((op) => op.params.config.meta?.section === 'Images')
    expect(shown.every((op) => op.params.config.meta.page.imageUrl.endsWith('/shot.jpg'))).toBe(true)
    expect(new Set(shown.map((op) => `${op.params.config.w}x${op.params.config.h}`)).size).toBe(1)
  })

  it('swaps out a keeper that shows the same image as another, and captions with the alt text', async () => {
    const { result, images } = await hunt({ frame: 'image' }, (url) => ({
      fold: shot(url),
      // desk.example shows the very same photo as stock.example.
      images: [{
        bytes: square(url.includes('desk.example') ? 'https://stock.example/sheet' : url),
        mime: 'image/jpeg',
        imageUrl: `${url}/shot.jpg`,
        kind: 'img',
        alt: url.includes('stock.example') ? 'Folded cotton paper on a linen table' : '',
      }],
    }))
    expect(result.swaps.map((swap) => [swap.out.url, swap.reason])).toEqual([['https://desk.example/morning', 'duplicate']])
    expect(result.keepers.map((item) => item.url)).not.toContain('https://desk.example/morning')
    expect(result.keepers.every((item) => item.held)).toBe(true)
    const captions = images.filter((op) => op.params.config.meta?.section === 'Images').map((op) => op.params.config.matteCaption)
    expect(captions[0]).toBe('Stock · Folded cotton paper on a linen table')
  })

  it('does not swap in a near miss that redirects to a site already on the board', async () => {
    const { result } = await hunt({ frame: 'window' }, (url) => {
      if (url.includes('desk.example')) return { fold: shot(url), blank: true }
      // The first near miss lands on stock.example after a redirect.
      if (url.includes('notes1.example')) return { fold: shot(url), finalUrl: 'https://stock.example/notes' }
      return { fold: shot(url) }
    })
    const swap = result.swaps.find((item) => item.out.url === 'https://desk.example/morning')
    expect(swap.in.url).not.toBe('https://notes1.example/n')
    expect(result.keepers.map((item) => item.url)).not.toContain('https://notes1.example/n')
  })

  it('passes a named section through to the capture', async () => {
    const { result, calls } = await hunt({ frame: 'section', section: 'Pricing' }, (url) => ({
      crops: [{ kind: 'subject', section: 'Subject', sourceUrl: url, bytes: shot(url) }],
    }))
    expect(calls.every((options) => options.target === 'section' && options.section === 'pricing')).toBe(true)
    expect(result.summary).toMatch(/the pricing section of each page/)
  })

  it('picks the picture by frame and says when it fell back', () => {
    const page = (assets) => ({ status: 'captured', assets: { crops: [], heroes: [], files: [], fold: null, ...assets } })
    const all = page({ crops: [{ href: 'c' }], heroes: [{ href: 'h' }], files: [{ href: 'f' }], fold: 'w', full: 's' })
    expect(pickPicture(all, null, 'window')).toMatchObject({ picture: 'page', src: 'w', held: true })
    expect(pickPicture(all, null, 'full-page')).toMatchObject({ picture: 'full-page', src: 's', held: true })
    expect(pickPicture(all, null, 'section')).toMatchObject({ picture: 'subject', src: 'c', held: true })
    expect(pickPicture(all, null, 'image')).toMatchObject({ picture: 'image', src: 'f', held: true })
    expect(pickPicture(page({ heroes: [{ href: 'h' }] }), null, 'image')).toMatchObject({ src: 'h', held: true })
    expect(pickPicture(page({ fold: 'w' }), null, 'full-page')).toMatchObject({ picture: 'page', held: false, shows: 'window' })
    expect(pickPicture(page({ crops: [{ href: 'c' }] }), null, 'window')).toMatchObject({ picture: 'subject', held: false })
    expect(pickPicture(page({}), null, 'image')).toMatchObject({ picture: 'none', held: false })
  })
  it('swaps a password page and a blank page for near misses that hold the frame, and says so in one line', async () => {
    const blank = Buffer.from(jpeg.encode({ width: 720, height: 450, data: Buffer.alloc(720 * 450 * 4, 0) }, 80).data)
    const { result, images } = await hunt({ frame: 'window' }, (url) => {
      if (url.includes('desk.example')) return { fold: shot(url), facts: { title: 'Desk – Password', visibleText: 'Enter store using password' } }
      if (url.includes('press.example')) return { fold: blank, blank: true }
      return { fold: shot(url) }
    })
    expect(result.swaps.map((swap) => swap.out.url)).toEqual(['https://desk.example/morning', 'https://press.example/quiet'])
    expect(result.swaps.map((swap) => swap.reason)).toEqual(['wall', 'blank-page'])
    expect(result.keepers).toHaveLength(5)
    expect(result.keepers.every((item) => item.held)).toBe(true)
    expect(result.keepers.map((item) => item.url)).not.toContain('https://desk.example/morning')
    // A promoted near miss takes the slot's role, not "near".
    expect(result.keepers.map((item) => item.role)).toEqual(['safe', 'safe', 'safe', 'stretch', 'surprise'])
    expect(result.summary).toMatch(/Swapped 2 pages that did not show a clean first screen: Still life desk study, Press \(in their place: Notes/)
    expect(result.summary).toMatch(/Placed 5 keepers; 5 hold the frame/)
    expect(cells(images, 'Websites')).toHaveLength(5)
    expect(cells(images, 'Near misses').length).toBeLessThanOrEqual(3)
  })

  it('says "plus near misses" only when some were placed', () => {
    const base = { placed: true, frame: { frame: 'window' }, ask: 'More?', keepers: [{ url: 'a', held: true, picture: 'page' }] }
    expect(huntSummary({ ...base, nearMisses: [] }, {})).toBe('Placed 1 keeper; 1 holds the frame (the first screen of each site). More?')
    expect(huntSummary({ ...base, nearMisses: [{ url: 'b', picture: 'page' }] }, {})).toMatch(/site\), plus 1 near miss\./)
    expect(swapLine([], { frame: 'section', section: 'pricing' })).toBe('')
    expect(swapLine([{ out: { url: 'x', site: 'Notion' }, in: { url: 'y', site: 'Miro' } }], { frame: 'section', section: 'pricing' }))
      .toBe('Swapped 1 page that did not show the pricing section: Notion (in their place: Miro).')
    // Another page of the same site is named by its path.
    expect(swapLine([{
      out: { url: 'https://airtable.com/integrations/salesforce', site: 'Airtable' },
      in: { url: 'https://airtable.com/pricing', site: 'Airtable' },
      sameSite: true,
    }], { frame: 'section', section: 'pricing' }))
      .toBe('Swapped 1 page that did not show the pricing section: Airtable (in their place: Airtable /pricing).')
  })

  it('never claims the frame for a keeper that missed the section', () => {
    const summary = huntSummary({
      placed: true,
      frame: { frame: 'section', section: 'pricing' },
      ask: 'More?',
      keepers: [
        { url: 'https://a', held: true, picture: 'subject', shows: 'section' },
        { url: 'https://b', held: false, picture: 'subject', shows: 'section', check: 'not-found' },
      ],
      nearMisses: [],
    }, {})
    expect(summary).toMatch(/^Placed 2 keepers; 1 holds the frame \(the pricing section of each page\)\. Off frame \(the section was not found on the page\): https:\/\/b\./)
    expect(summary).not.toMatch(/Every keeper|These keepers show|of 2 hold/)
    expect(summary).toMatch(/offer another round/)
  })

  it('supports count up to 9, place: false inspection, failed/unopened reporting, and telemetry', async () => {
    const { dir, ctx } = await vault()
    const telemetry = []
    let boardTouched = false
    const names = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliet', 'Kilo', 'Lima', 'Mike', 'November', 'Oscar', 'Papa', 'Quebec']
    const manyResults = names.map((name, i) => ({
      url: `https://brand${i}.example/products/tote-${i}`,
      title: `${name} Canvas Tote`,
      content: 'Japanese canvas tote product.',
    }))
    const result = await handler({
      brief: 'Japanese canvas tote bag',
      queries: ['Japanese canvas tote'],
      frame: 'image',
      count: 9,
      place: false,
    }, {
      ...ctx,
      vaultRoot: dir,
      capturePages: true,
      recordCaptureTelemetry: async (row) => telemetry.push(row),
      search: async () => ({ results: manyResults }),
      capture: async (urls) => urls.map((url) => (
        url.includes('brand0')
          ? { url, finalUrl: url, status: 'blocked', reason: 'http-403', httpStatus: 403, outlinks: [] }
          : { url, finalUrl: url, status: 'captured', outlinks: [], images: [{ bytes: square(url), mime: 'image/jpeg', imageUrl: `${url}/img.jpg`, kind: 'img', alt: `Tote photo ${url}` }] }
      )),
      clientBridge: {
        applyCanvasBatch: async () => { boardTouched = true; return {} },
      },
    })
    expect(boardTouched).toBe(false)
    expect(result.placed).toBe(false)
    expect(result.inspectedOnly).toBe(true)
    expect(result.keepers).toHaveLength(9)
    expect(result.keepers.every((k) => typeof k.asset === 'string' && k.asset.startsWith('a6-asset://'))).toBe(true)
    expect(result.failed).toEqual([
      expect.objectContaining({ url: 'https://brand0.example/products/tote-0', status: 'blocked', reason: 'http-403', httpStatus: 403 }),
    ])
    expect(result.unopened.length).toBeGreaterThan(0)
    expect(result[EXTRA_IMAGES].length).toBeGreaterThan(0)
    expect(telemetry).toHaveLength(1)
    expect(telemetry[0]).toMatchObject({ kind: 'reference_hunt', placed: false })
  })
})
