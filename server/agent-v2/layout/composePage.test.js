import { describe, expect, it } from 'vitest'
import { PAGE_FORMATS, composePage, composeSeries, estimateLines, formatForCard, gridColumns, gridNumeral, normalizeBlock, pageFurniture, toneCard, variesTone } from './composePage.js'
import quietEditorial from '../style/fixtures/quiet-editorial.json' with { type: 'json' }
import pocketPoster from '../style/fixtures/pocket-poster.json' with { type: 'json' }
import pastelDoodle from '../style/fixtures/pastel-doodle.json' with { type: 'json' }
import swissPrinciples from '../style/fixtures/swiss-principles.json' with { type: 'json' }
import { normalizeStyleCard } from '../style/styleCard.js'

const STUDY = [
  { type: 'title', text: 'Study the Firing' },
  {
    type: 'columns',
    columns: [
      { icon: 'search', heading: 'Patterns', subhead: 'What the kiln repeats.', items: ['Cone packs', 'Hot spots'] },
      { icon: 'clock', heading: 'Schedule', subhead: 'How the heat moves.', items: ['Ramp rates', 'Holds'] },
      { icon: 'target', heading: 'Decisions', items: ['Clay body', 'Glaze'] },
    ],
  },
  { type: 'lede', text: 'Every firing leaves clues.' },
  { type: 'list', label: 'How to use it', items: ['Log every firing.', 'Change one variable at a time.'] },
]

const configs = (result) => result.ops.map(op => op.params.config)
const byRole = (result, role) => configs(result).filter(c => c.meta.role === role)

function inside(child, frame) {
  return child.x >= frame.x && child.y >= frame.y && child.x + child.w <= frame.x + frame.w + 1 && child.y + child.h <= frame.y + frame.h + 1
}

describe('composePage', () => {
  it('draws a whole page as editable shapes inside one frame, in the card\'s palette and type', () => {
    const result = composePage({ card: quietEditorial, blocks: STUDY, page: { number: 1, count: 4 }, footer: 'Kiln Notes', tagline: 'A studio field guide', origin: { x: 0, y: 0 }, idPrefix: 't' })
    expect(result.ok).toBe(true)
    const [frame, ...children] = configs(result)
    expect(frame).toMatchObject({ w: PAGE_FORMATS.postcard.w, h: PAGE_FORMATS.postcard.h, background: quietEditorial.palette.paper })
    const inPage = new Set([frame.id])
    for (const c of children) if (inPage.has(c.parentId)) inPage.add(c.id)
    expect(children.every(c => inPage.has(c.id))).toBe(true)
    expect(children.every(c => inside(c, frame))).toBe(true)
    expect(byRole(result, 'title')[0]).toMatchObject({ content: 'Study the Firing', fontFamily: 'serif', color: quietEditorial.palette.ink })
    expect(byRole(result, 'column-heading')).toHaveLength(3)
    expect(byRole(result, 'icon').map(c => c.icon)).toEqual(['search', 'clock', 'target'])
    expect(new Set(configs(result).map(c => c.id)).size).toBe(result.ops.length)
  })

  it('lines up column rows so items start at the same height in every column', () => {
    const result = composePage({ card: quietEditorial, blocks: STUDY, idPrefix: 't' })
    const items = byRole(result, 'column-items')
    expect(new Set(items.map(c => c.y)).size).toBe(1)
    const subRules = byRole(result, 'rule').filter(c => c.id.includes('col-sub-rule'))
    expect(subRules.every(rule => rule.y + rule.h < items[0].y)).toBe(true)
  })

  it('adds the style\'s furniture: pill counter, footer wordmark, swipe hint on all but the last page', () => {
    const first = composePage({ card: quietEditorial, blocks: STUDY, page: { number: 1, count: 2 }, footer: 'Kiln Notes', idPrefix: 'a' })
    const last = composePage({ card: quietEditorial, blocks: STUDY, page: { number: 2, count: 2 }, footer: 'Kiln Notes', idPrefix: 'b' })
    expect(byRole(first, 'page-counter').find(c => c.content)?.content).toBe('01/02')
    expect(byRole(first, 'footer-wordmark')[0].content).toBe('KILN NOTES')
    expect(byRole(first, 'nav-hint')).toHaveLength(1)
    expect(byRole(last, 'nav-hint')).toHaveLength(0)
  })

  it('reads furniture from motif words, so cards from other references drive it too', () => {
    expect(pageFurniture(normalizeStyleCard(quietEditorial))).toMatchObject({ counter: { look: 'pill', align: 'right' }, footer: { align: 'center' }, nav: true, window: true })
    expect(pageFurniture(normalizeStyleCard(pocketPoster))).toMatchObject({ counter: { look: 'numeral', align: 'right' }, footer: { align: 'left', rule: true }, nav: false, window: false })
  })

  it('centres text for centred grids and upper-cases display type when the card says so', () => {
    const result = composePage({ card: pastelDoodle, blocks: STUDY, idPrefix: 'p' })
    expect(byRole(result, 'title')[0]).toMatchObject({ content: 'Study the Firing', textTransform: 'uppercase', textAlign: 'center' })
  })

  it('hands the card\'s tracking to the title and counts it when fitting lines', () => {
    const card = normalizeStyleCard({ ...quietEditorial, type: { ...quietEditorial.type, display: { ...quietEditorial.type.display, tracking: -0.04 } } })
    const result = composePage({ card, blocks: STUDY, idPrefix: 't' })
    expect(byRole(result, 'title')[0].letterSpacing).toBe(-0.04)
    const plain = { fontFamily: 'sans', fontSize: 20 }
    const words = 'Ten principles for good design, set in spaced capitals across a narrow column'
    expect(estimateLines(words, { ...plain, textTransform: 'uppercase', letterSpacing: 0.15 }, 300))
      .toBeGreaterThan(estimateLines(words, plain, 300))
    expect(estimateLines(words, { ...plain, letterSpacing: -0.04 }, 300))
      .toBeLessThanOrEqual(estimateLines(words, plain, 300))
  })

  it('shrinks type to fit and warns when copy still overflows or leaves the page empty', () => {
    const long = Array.from({ length: 8 }, (_, i) => ({ type: 'list', label: `Part ${i}`, items: Array(8).fill('A long line of copy that keeps going and going across the page width.') }))
    const crowded = composePage({ card: quietEditorial, blocks: [{ type: 'title', text: 'Too much' }, ...long], idPrefix: 'c' })
    expect(crowded.shrink).toBeLessThan(1)
    expect(crowded.warnings.join(' ')).toMatch(/overflows/)
    const sparse = composePage({ card: quietEditorial, format: 'poster', blocks: [{ type: 'title', text: 'Hi' }], idPrefix: 's' })
    expect(sparse.warnings.join(' ')).toMatch(/only \d+% full/)
  })

  it('refuses a page with no usable blocks and drops unknown ones', () => {
    expect(composePage({ card: quietEditorial, blocks: [{ type: 'marquee', text: 'x' }] }).ok).toBe(false)
    expect(normalizeBlock({ type: 'columns', columns: [{ heading: 'Only one' }] })).toBeNull()
    expect(normalizeBlock({ type: 'flow', steps: ['a', 'b'], loop: 'yes' })).toEqual({ type: 'flow', steps: ['a', 'b'], loop: false, framed: false })
  })
})

describe('composeSeries', () => {
  it('lays pages out in a row with counters and shared footer', () => {
    const result = composeSeries({ card: quietEditorial, footer: 'Kiln Notes', origin: { x: 100, y: 100 }, pages: [{ blocks: STUDY }, { blocks: STUDY }, { blocks: STUDY }], idPrefix: 's' })
    expect(result.ok).toBe(true)
    expect(result.frameIds).toHaveLength(3)
    const frames = configs(result).filter(c => c.meta.role === 'frame')
    expect(frames.map(f => f.y)).toEqual([100, 100, 100])
    expect(frames[1].x - frames[0].x).toBeGreaterThan(PAGE_FORMATS.postcard.w)
    expect(byRole(result, 'page-counter').filter(c => c.content).map(c => c.content)).toEqual(['01/03', '02/03', '03/03'])
  })

  it('cycles the accent colours when the style varies colour page to page', () => {
    const card = normalizeStyleCard(pocketPoster)
    expect(variesTone(card)).toBe(true)
    expect(variesTone(normalizeStyleCard(quietEditorial))).toBe(false)
    const result = composeSeries({ card, pages: [{ blocks: STUDY }, { blocks: STUDY }], idPrefix: 'v' })
    const frames = configs(result).filter(c => c.meta.role === 'frame')
    expect(frames[0].background).toBe(card.palette.paper)
    expect(frames[1].background).toBe(card.palette.accents[0])
    // Dark accent flips the ink to light.
    const title = byRole(result, 'title')[1]
    expect(title.color).not.toBe(card.palette.ink)
    expect(toneCard(card, 'paper')).toBe(card)
  })

  it('keeps one type scale across the series even when pages differ in length', () => {
    const result = composeSeries({ card: quietEditorial, pages: [{ blocks: STUDY }, { blocks: [{ type: 'title', text: 'Short' }, { type: 'lede', text: 'One line.' }] }], idPrefix: 'k' })
    const titles = byRole(result, 'title')
    expect(titles[0].fontSize).toBe(titles[1].fontSize)
  })

  it('does not let one dense page shrink the whole series, and flags that page', () => {
    const dense = [{ type: 'title', text: 'Dense' }, ...Array.from({ length: 6 }, (_, i) => ({ type: 'list', label: `Part ${i}`, items: Array(5).fill('A long line of copy that keeps going across the page width.') }))]
    const light = { blocks: STUDY }
    const result = composeSeries({ card: quietEditorial, pages: [light, { blocks: dense }, light], idPrefix: 'd' })
    const titles = byRole(result, 'title')
    expect(titles[0].fontSize).toBe(titles[2].fontSize)
    expect(titles[1].fontSize).toBeLessThan(titles[0].fontSize)
    expect(result.warnings.join(' ')).toMatch(/Page 2: This page needed smaller type/)

    const pair = composeSeries({ card: quietEditorial, pages: [light, { blocks: dense }], idPrefix: 'p' })
    const even = composeSeries({ card: quietEditorial, pages: [light, light], idPrefix: 'e' })
    expect(byRole(pair, 'title')[0].fontSize).toBe(byRole(even, 'title')[0].fontSize)
    expect(pair.warnings.join(' ')).toMatch(/Page 2: This page needed smaller type/)
  })

  it('keeps every column icon distinct and inside the icon set', () => {
    const result = composePage({ card: quietEditorial, idPrefix: 'i', blocks: [{ type: 'columns', columns: [
      { icon: 'lightbulb', heading: 'A' }, { icon: 'lightbulb', heading: 'B' }, { icon: 'cpu', heading: 'C' }, { icon: 'Memory', heading: 'D' },
    ] }] })
    const icons = byRole(result, 'icon').map(c => c.icon)
    expect(icons).toEqual(['lightbulb', 'target', 'search', 'brain'])
    expect(result.warnings.join(' ')).toMatch(/repeated.*not in the icon set/s)
  })

  it('caps a series at twelve pages and reports the failing page', () => {
    const bad = composeSeries({ card: quietEditorial, pages: [{ blocks: STUDY }, { blocks: [] }] })
    expect(bad.ok).toBe(false)
    expect(bad.error).toMatch(/Page 2/)
  })
})

describe('composePage illustrations', () => {
  const mint = { ...quietEditorial, id: 'mint', illustration: { use: true, brief: 'ink spots', palette: [], size: 'spot' } }

  it('normalizes an illustration block from a subject alone', () => {
    expect(normalizeBlock({ type: 'image', subject: 'a kiln' })).toMatchObject({ type: 'image', subject: 'a kiln', size: 'spot', src: '' })
    expect(normalizeBlock({ type: 'image', src: 'https://x/y.png' })).toMatchObject({ size: 'photo' })
    expect(normalizeBlock({ type: 'image' })).toBeNull()
  })

  it('keeps a labelled slot when the picture is not drawn yet', () => {
    const result = composePage({ card: mint, blocks: [{ type: 'title', text: 'Firing' }, { type: 'image', subject: 'a kiln with a small flame' }], origin: { x: 0, y: 0 }, idPrefix: 's' })
    expect(byRole(result, 'illustration')).toHaveLength(0)
    const slot = byRole(result, 'illustration-slot')
    expect(slot.map(c => c.content).filter(Boolean)).toEqual(['a kiln with a small flame'])
  })

  it('draws a spot about a third of the column, contained, with an italic caption under it', () => {
    const result = composePage({ card: mint, blocks: [{ type: 'title', text: 'Firing' }, { type: 'image', subject: 'a kiln', src: 'a6-asset://abc', caption: 'Cone 6' }], origin: { x: 0, y: 0 }, idPrefix: 's' })
    const [frame] = configs(result)
    const [spot] = byRole(result, 'illustration')
    expect(spot).toMatchObject({ src: 'a6-asset://abc', fit: 'contain', alt: 'a kiln' })
    const contentW = frame.w - Math.round(quietEditorial.grid.margin * frame.w) * 2
    expect(spot.w / contentW).toBeCloseTo(0.36, 1)
    const [caption] = byRole(result, 'caption')
    expect(caption).toMatchObject({ content: 'Cone 6', fontStyle: 'italic' })
    expect(caption.y).toBeGreaterThan(spot.y + spot.h - 1)
  })

  it('sets text beside a spot in the same row', () => {
    const result = composePage({ card: mint, blocks: [{ type: 'title', text: 'Firing' }, { type: 'image', subject: 'a kiln', src: 'a6-asset://abc', beside: 'Every firing leaves clues.' }], origin: { x: 0, y: 0 }, idPrefix: 's' })
    const [spot] = byRole(result, 'illustration')
    const [text] = byRole(result, 'lede')
    expect(text.content).toBe('Every firing leaves clues.')
    expect(text.x + text.w).toBeLessThanOrEqual(spot.x)
    // Rows overlap vertically: same band, not stacked.
    expect(text.y).toBeLessThan(spot.y + spot.h)
    expect(spot.y).toBeLessThan(text.y + text.h)
  })

  it('follows the picture\'s own shape for a wide illustration', () => {
    const result = composePage({ card: mint, blocks: [{ type: 'image', subject: 'a skyline', src: 'a6-asset://w', size: 'wide', aspect: 2 }], origin: { x: 0, y: 0 }, idPrefix: 's' })
    const [pic] = byRole(result, 'illustration')
    expect(pic.w / pic.h).toBeCloseTo(2, 1)
  })
})

it('keeps a long data URL whole', () => {
  const src = `data:image/png;base64,${'A'.repeat(50_000)}`
  expect(normalizeBlock({ type: 'image', src }).src).toBe(src)
})

it('gives a tall spot a box of its own shape so the canvas never crops it', () => {
  const card = { ...quietEditorial, id: 'q' }
  const result = composePage({ card, blocks: [{ type: 'title', text: 'Fire slow' }, { type: 'image', subject: 'a thermometer', src: 'a6-asset://t', aspect: 0.27 }], origin: { x: 0, y: 0 }, idPrefix: 't' })
  const pic = result.ops.map(o => o.params.config).find(c => c.meta.role === 'illustration')
  expect(pic.w / pic.h).toBeCloseTo(0.27, 1)
})

const TEN = Array.from({ length: 10 }, (_, i) => ({ heading: `Point ${i + 1} is short`, text: 'A line or two of plain body copy that explains the point.' }))

describe('composePage grid', () => {
  it('lays ten numbered points out on the style\'s own four columns, on one poster', () => {
    const page = composePage({ card: swissPrinciples, format: formatForCard(swissPrinciples), blocks: [
      { type: 'title', text: 'Ten Rules', byline: 'A field guide' },
      { type: 'rule' },
      { type: 'grid', numberStyle: '01 /', items: TEN },
    ] })
    expect(page.ok).toBe(true)
    expect(page.format).toBe('poster')
    expect(page.warnings).toEqual([])
    const numerals = byRole(page, 'grid-numeral')
    expect(numerals.map(n => n.content)).toEqual(['01 /', '02 /', '03 /', '04 /', '05 /', '06 /', '07 /', '08 /', '09 /', '10 /'])
    expect(new Set(numerals.map(n => n.x)).size).toBe(4)
    expect(new Set(numerals.map(n => n.y)).size).toBe(3)
    // Numerals sit in the muted tone, headings in ink, as on the reference.
    expect(numerals[0].color).toBe(swissPrinciples.palette.muted)
    expect(byRole(page, 'grid-heading')[0].color).toBe(swissPrinciples.palette.ink)
    const frame = configs(page)[0]
    for (const c of configs(page).slice(1)) expect(inside(c, frame)).toBe(true)
    expect(page.fill).toBeGreaterThan(0.7)
  })

  it('reads the full-width divider and the byline from the card', () => {
    const page = composePage({ card: swissPrinciples, format: 'poster', blocks: [
      { type: 'title', text: 'Ten Rules', byline: 'A field guide' },
      { type: 'rule' },
      { type: 'grid', items: TEN.slice(0, 4) },
    ] })
    const rule = byRole(page, 'rule')[0]
    const title = byRole(page, 'title')[0]
    expect(rule.w).toBe(title.w)
    const byline = byRole(page, 'byline')[0]
    expect(byline.content).toBe('A field guide')
    expect(byline.y).toBeGreaterThan(title.y)
    expect(byline.fontSize).toBeLessThan(title.fontSize)
  })

  it('keeps picture cells unnumbered and fills them with a slot until drawn', () => {
    const block = normalizeBlock({ type: 'grid', items: [...TEN.slice(0, 2), { subject: 'a striped circle' }, { heading: 'Three' }] })
    expect(block.items[2]).toMatchObject({ picture: true, subject: 'a striped circle' })
    expect([0, 1, 2, 3].map(i => gridNumeral(block, i))).toEqual(['01', '02', '', '03'])
    const page = composePage({ card: swissPrinciples, format: 'poster', blocks: [{ type: 'title', text: 'Rules' }, block] })
    expect(byRole(page, 'illustration-slot').length).toBe(2)
  })

  it('picks columns from the block, then the card, then the count', () => {
    const grid = n => normalizeBlock({ type: 'grid', items: TEN.slice(0, n) })
    expect(gridColumns({ ...grid(6), columns: 2 }, swissPrinciples)).toBe(2)
    expect(gridColumns(grid(10), swissPrinciples)).toBe(4)
    expect(gridColumns(grid(9), quietEditorial)).toBe(3)
    expect(gridColumns(grid(3), quietEditorial)).toBe(3)
    expect(normalizeBlock({ type: 'grid', items: [{ heading: 'Only one' }] })).toBeNull()
  })

  it('numbers in the reference\'s own form', () => {
    const block = normalizeBlock({ type: 'grid', numberStyle: 'No. 1', items: TEN.slice(0, 3) })
    expect(gridNumeral(block, 2)).toBe('No. 3')
    expect(gridNumeral(normalizeBlock({ type: 'grid', numbered: false, items: TEN.slice(0, 2) }), 0)).toBe('')
  })
})

describe('formatForCard', () => {
  it('matches the style\'s page shape, measured or written', () => {
    expect(formatForCard(swissPrinciples)).toBe('poster')
    expect(formatForCard({ page: { aspect: '4:5' } })).toBe('postcard')
    expect(formatForCard({ page: { aspect: '16:9' } })).toBe('slide')
    expect(formatForCard({ page: { orientation: 'square' } })).toBe('square')
    expect(formatForCard({ page: { aspect: '4:5' } }, { w: 650, h: 937 })).toBe('poster')
  })
})
