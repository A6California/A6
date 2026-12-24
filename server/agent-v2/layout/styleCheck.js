/**
 * Self-check for pages drawn from a style card.
 *
 * Scores what was drawn against the card on the layout rubric's dimensions
 * (fit, hierarchy, motifs, series, palette), in the same 0-4 scale as the
 * layout judge. It reads the planned shapes, so it is free and runs before
 * anything lands. Every finding names its page and a fix in block terms, so
 * Em can revise the content and recompose rather than nudge shapes.
 */

import { pageFurniture } from './composePage.js'

export const STYLE_CHECK_DIMENSIONS = ['fitAndDensity', 'typeAndHierarchy', 'motifs', 'series', 'palette']
// Same bar as the layout rubric: a good total, nothing weak, fit at least good.
const PASS = { total: 15, floor: 2, fit: 3 }

const lower = value => String(value || '').trim().toLowerCase()

function paletteSet(card) {
  const p = card.palette || {}
  return new Set([p.paper, p.ink, p.muted, p.surface, p.rule, ...(p.accents || [])].map(lower).filter(Boolean))
}

/** The page frame and everything inside it, through any layout boxes. */
function pageOps(ops, frameId) {
  const ids = new Set([frameId])
  for (const op of ops) if (ids.has(op.params?.config?.parentId)) ids.add(op.params.config.id)
  return ops.filter(op => ids.has(op.params?.config?.id))
}

const byRole = (ops, role) => ops.filter(op => op.params?.config?.meta?.role === role)
const fontSize = op => Number(op?.params?.config?.fontSize) || 0

/**
 * @param {object} args
 * @param {object} args.card     style card the pages were drawn from
 * @param {object} args.result   composeSeries result ({ ops, pages, warnings })
 * @param {{w:number,h:number}} args.size  page size
 * @param {boolean} [args.footerGiven]  whether a footer wordmark was supplied
 */
export function checkStyledPages({ card, result, size, footerGiven = false }) {
  const ops = result?.ops || []
  const pages = result?.pages || []
  const findings = []
  const add = (page, dimension, severity, issue, fix) => findings.push({ page, dimension, severity, issue, fix })
  const short = Math.min(size?.w || 880, size?.h || 1100)
  const furniture = pageFurniture(card)
  const colours = paletteSet(card)
  const displayScale = Number(card.type?.display?.scale) || 3
  const warningsFor = n => (result?.warnings || []).filter(w => w.startsWith(`Page ${n}:`))

  const titleSizes = []
  pages.forEach((pg, i) => {
    const n = i + 1
    const mine = pageOps(ops, pg.frameId)
    const title = byRole(mine, 'title')[0]
    const bodyOp = [...byRole(mine, 'lede'), ...byRole(mine, 'list'), ...byRole(mine, 'inline'), ...byRole(mine, 'column-items'), ...byRole(mine, 'grid-text')][0]
    if (title) titleSizes.push({ n, size: fontSize(title) })

    // Fit and density: the page should look composed, neither empty nor crammed.
    if (pg.fill < 0.4) add(n, 'fitAndDensity', 'warning', `Page is mostly empty (${Math.round(pg.fill * 100)}% used).`, 'Add a lede, an emphasis line or a list, or merge it with the next page.')
    if (warningsFor(n).some(w => /smaller type|overflows/i.test(w))) add(n, 'fitAndDensity', 'error', 'Page is too dense: its type had to shrink to fit.', 'Cut items to about 4 short lines per list, or split the page in two.')

    // Type and hierarchy: body readable at this format; title clearly leads.
    const body = fontSize(bodyOp)
    if (body && body < short * 0.016) add(n, 'typeAndHierarchy', 'error', `Body type is ${body}px, too small to read on a ${size.w}×${size.h} page.`, 'Shorten the copy so the page can use full-size type.')
    if (title && body && fontSize(title) < body * Math.min(2.2, displayScale * 0.6)) add(n, 'typeAndHierarchy', 'warning', 'The title barely stands out from the body.', 'Shorten the title to a few words so it can set larger.')
    if (title && String(title.params.config.content || '').length > 60) add(n, 'typeAndHierarchy', 'warning', 'The title is long for this style.', 'Keep the title under about 8 words; move the rest into a lede.')

    // Motifs: the card's own furniture appears on every page.
    if (furniture.counter && pages.length > 1 && !byRole(mine, 'page-counter').length) add(n, 'motifs', 'warning', 'The style numbers its pages but this one has no counter.', 'Recompose the pages together as one series.')
    const icons = byRole(mine, 'icon').map(op => op.params.config.icon)
    if (icons.length > 1 && new Set(icons).size < icons.length) add(n, 'motifs', 'warning', 'Column icons repeat.', 'Give each column its own icon from the icon set.')

    // Palette: every solid colour drawn is one of the card's. Translucent
  // tints are derived from those tokens, so only opaque hex is checked.
    const off = mine
      .flatMap(op => [op.params.config.color, op.params.config.fill, op.params.config.stroke, op.params.config.background])
      .map(lower)
      .filter(c => /^#[0-9a-f]{3,8}$/.test(c) && !colours.has(c))
    if (off.length) add(n, 'palette', 'warning', `Uses colours outside the style: ${[...new Set(off)].slice(0, 3).join(', ')}.`, 'Remove custom colours so the card palette applies.')
  })

  if (furniture.footer && !footerGiven) add(null, 'motifs', 'warning', 'The style signs each page with a footer wordmark, but none was given.', 'Pass "footer" (a short name or handle) to composeStyledPages.')

  // Series: one type size across the set, so it reads as one piece.
  if (titleSizes.length > 1) {
    const sizes = titleSizes.map(t => t.size).sort((a, b) => a - b)
    const common = sizes[Math.floor(sizes.length / 2)]
    for (const t of titleSizes) {
      if (t.size < common * 0.92) add(t.n, 'series', 'warning', 'This page sets smaller type than the rest of the series.', 'Trim this page to match the others.')
    }
  }

  const scores = Object.fromEntries(STYLE_CHECK_DIMENSIONS.map(dim => {
    const mine = findings.filter(f => f.dimension === dim)
    const errors = mine.filter(f => f.severity === 'error').length
    const warns = mine.length - errors
    return [dim, Math.max(0, 4 - errors * 2 - Math.min(2, warns))]
  }))
  const total = Object.values(scores).reduce((sum, s) => sum + s, 0)
  const ok = total >= PASS.total
    && Object.values(scores).every(s => s >= PASS.floor)
    && scores.fitAndDensity >= PASS.fit
    && !findings.some(f => f.severity === 'error')
  return { ok, total, max: STYLE_CHECK_DIMENSIONS.length * 4, scores, findings: findings.slice(0, 12) }
}

export function styleCheckSummary(check) {
  if (!check) return ''
  if (check.ok && !check.findings.length) return ` Style check: ${check.total}/${check.max}, clean.`
  const items = check.findings.slice(0, 4).map(f => `${f.page ? `page ${f.page} ` : ''}${f.issue}`)
  return ` Style check: ${check.total}/${check.max}${check.ok ? '' : ', needs a fix'}. ${items.join(' ')}`
}
