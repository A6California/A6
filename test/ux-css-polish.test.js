import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contrastRatio } from '../src/canvas-engine/utils/colorContrast.js'

const ROOT = join(import.meta.dirname, '..')
const readCss = (rel) => readFileSync(join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

function parseTokens(css) {
  const map = new Map()
  for (const m of css.matchAll(/(--[\w-]+)\s*:\s*([^;}]+);/g)) {
    map.set(m[1], m[2].trim())
  }
  return map
}

const TOKENS = parseTokens(readCss('src/styles/tokens.css'))

function resolveValue(raw, seen = new Set()) {
  if (!raw) return ''
  let val = raw.replace(/\s*!important\s*$/i, '').trim()
  const match = val.match(/^var\(\s*(--[\w-]+)(?:\s*,\s*([^)]+))?\s*\)$/)
  if (!match) return val
  const [, name, fallback] = match
  if (seen.has(name)) return fallback?.trim() || ''
  seen.add(name)
  if (TOKENS.has(name)) return resolveValue(TOKENS.get(name), seen)
  return fallback ? resolveValue(fallback, seen) : ''
}

function parseRules(css, context = []) {
  const rules = []
  let i = 0
  while (i < css.length) {
    while (i < css.length && /\s/.test(css[i])) i += 1
    if (i >= css.length) break
    const brace = css.indexOf('{', i)
    if (brace === -1) break
    const prelude = css.slice(i, brace).trim().replace(/\s+/g, ' ')
    let depth = 1
    let j = brace + 1
    while (j < css.length && depth > 0) {
      if (css[j] === '{') depth += 1
      else if (css[j] === '}') depth -= 1
      j += 1
    }
    const body = css.slice(brace + 1, j - 1)
    if (prelude.startsWith('@media') || prelude.startsWith('@supports')) {
      rules.push(...parseRules(body, [...context, prelude]))
    } else if (prelude.startsWith('@keyframes')) {
      const inner = parseRules(body, [...context, prelude])
      rules.push({ selector: prelude, body, decls: [], start: i, context, keyframes: inner })
    } else {
      const decls = body
        .split(';')
        .map((chunk) => chunk.trim())
        .filter(Boolean)
        .map((chunk) => {
          const colon = chunk.indexOf(':')
          if (colon === -1) return null
          return {
            prop: chunk.slice(0, colon).trim().toLowerCase(),
            value: chunk.slice(colon + 1).trim(),
          }
        })
        .filter(Boolean)
      const selectors = prelude.split(',').map((s) => s.trim()).filter(Boolean)
      rules.push({ selector: prelude, selectors, body, decls, start: i, context })
    }
    i = j
  }
  return rules
}

function getDecl(rule, prop) {
  const lower = prop.toLowerCase()
  const matches = rule.decls.filter((d) => d.prop === lower)
  return matches.length ? matches[matches.length - 1].value : null
}

function findRules(rules, predicate, { topLevelOnly = false } = {}) {
  return rules.filter((r) => {
    if (topLevelOnly && r.context.length > 0) return false
    return predicate(r)
  })
}

function lastDecl(rules, selectorTest, prop, opts) {
  const matching = findRules(rules, (r) => r.selectors?.some(selectorTest) && getDecl(r, prop) !== null, opts)
  if (!matching.length) return { rule: null, value: null }
  const rule = matching[matching.length - 1]
  return { rule, value: getDecl(rule, prop) }
}

const CHROME_BG = resolveValue('var(--surface-chrome)')
const WHITE = '#ffffff'

describe('UX-149: writing.css ordered lists and scrollable wide tables', () => {
  const rules = parseRules(readCss('src/components/writing/writing.css'))

  it('sets ordered-list padding-left and padding-inline-start between 24px and 28px', () => {
    const isOl = (s) => /\.text-document-content(?:\s+\.ProseMirror)?\s+ol$/.test(s)
    const padLeft = lastDecl(rules, isOl, 'padding-left', { topLevelOnly: true })
    const padStart = lastDecl(rules, isOl, 'padding-inline-start', { topLevelOnly: true })
    expect(padLeft.value).toBeTruthy()
    expect(padStart.value).toBeTruthy()
    const leftPx = parseFloat(padLeft.value)
    const startPx = parseFloat(padStart.value)
    expect(leftPx).toBeGreaterThanOrEqual(24)
    expect(leftPx).toBeLessThanOrEqual(28)
    expect(startPx).toBeGreaterThanOrEqual(24)
    expect(startPx).toBeLessThanOrEqual(28)
  })

  it('places ol > li > p 4px padding-left after the list paragraph padding reset and sets border-box', () => {
    const resetRule = rules.find(
      (r) => r.selectors?.some((s) => s.includes('ul:not([data-type="taskList"]) > li > p'))
        && r.selectors?.some((s) => s.includes('ol > li > p'))
        && /^0\b/.test(getDecl(r, 'padding') || ''),
    )
    expect(resetRule).toBeTruthy()
    expect(getDecl(resetRule, 'box-sizing')).toMatch(/^border-box\b/)

    const gapRule = rules.find(
      (r) => r.selectors?.some((s) => s.endsWith('ol > li > p'))
        && !r.selectors?.some((s) => s.includes('ul:'))
        && /4px\s*!important/i.test(getDecl(r, 'padding-left') || ''),
    )
    expect(gapRule).toBeTruthy()
    expect(gapRule.start).toBeGreaterThan(resetRule.start)
  })

  it('makes tables horizontally scrollable for both .text-document-content and .ProseMirror', () => {
    const tableRule = rules.find(
      (r) => r.selectors?.includes('.text-document-content table')
        && r.selectors?.includes('.text-document-content .ProseMirror table'),
    )
    expect(tableRule).toBeTruthy()
    expect(getDecl(tableRule, 'display')).toBe('block')
    expect(getDecl(tableRule, 'max-width')).toBe('100%')
    expect(getDecl(tableRule, 'overflow-x')).toBe('auto')
  })
})

describe('UX-150: writing.css contrast and dark-card token support', () => {
  const rules = parseRules(readCss('src/components/writing/writing.css'))

  it('raises .a6-doc-meta and .a6-cite-sep contrast to >= 4.5:1 on white', () => {
    const meta = lastDecl(rules, (s) => s.endsWith('.a6-doc-meta'), 'color')
    const sep = lastDecl(rules, (s) => s.endsWith('.a6-cite-sep'), 'color')
    expect(contrastRatio(resolveValue(meta.value), WHITE)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(resolveValue(sep.value), WHITE)).toBeGreaterThanOrEqual(4.5)
  })

  it('uses var(--nce-doc-fg, ...) for research docs and checked task items', () => {
    const research = lastDecl(rules, (s) => s === '.text-document-content.a6-research-doc', 'color')
    const checked = lastDecl(rules, (s) => s.includes('[data-checked="true"]'), 'color')
    expect(research.value).toMatch(/var\(\s*--nce-doc-fg\s*,/)
    expect(checked.value).toMatch(/var\(\s*--nce-doc-fg\s*,/)
  })

  it('forces explicit dark ink on default yellow <mark> with >= 10:1 contrast', () => {
    const mark = lastDecl(rules, (s) => s.includes('mark:not([data-color])'), 'color')
    const bg = lastDecl(rules, (s) => s.includes('mark:not([data-color])'), 'background-color')
    expect(mark.value).toBeTruthy()
    expect(mark.value).not.toBe('inherit')
    expect(contrastRatio(resolveValue(mark.value), resolveValue(bg.value))).toBeGreaterThanOrEqual(10)
  })
})

describe('UX-151: em-connect.css width, contrast, error color, and focus ring', () => {
  const rules = parseRules(readCss('src/components/em-connect.css'))

  it('constrains .em-connect__key--compact to settings control width', () => {
    const w = lastDecl(rules, (s) => s === '.em-connect__key--compact', 'width')
    const maxW = lastDecl(rules, (s) => s === '.em-connect__key--compact', 'max-width')
    expect(w.value).toBe('100%')
    expect(maxW.value).toBe('var(--settings-control-w, 240px)')
  })

  it('uses --status-error for .em-connect__meta--error with >= 4.5:1 contrast', () => {
    const err = lastDecl(rules, (s) => s === '.em-connect__meta--error', 'color')
    expect(err.value).toBe('var(--status-error)')
    expect(contrastRatio(resolveValue(err.value), CHROME_BG)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(resolveValue(err.value), WHITE)).toBeGreaterThanOrEqual(4.5)
  })

  it('adds :focus-visible ring to .em-connect__inline', () => {
    const focus = lastDecl(rules, (s) => s === '.em-connect__inline:focus-visible', 'box-shadow')
    expect(focus.value).toBe('var(--focus-ring)')
  })

  it('raises quiet text on --surface-chrome to --text-secondary (>= 4.5:1)', () => {
    for (const sel of ['.em-connect__meta', '.em-connect__or', '.em-connect__tag']) {
      const col = lastDecl(rules, (s) => s === sel, 'color')
      expect(col.value, sel).toBe('var(--text-secondary)')
      expect(contrastRatio(resolveValue(col.value), CHROME_BG), sel).toBeGreaterThanOrEqual(4.5)
    }
  })
})

describe('UX-152: nux-tour.css transform, narrow clamp, hit area, and reduced motion', () => {
  const rules = parseRules(readCss('src/components/nux-tour.css'))

  it('preserves translateX offset during nux-tour-in keyframes via --nux-tx', () => {
    expect(lastDecl(rules, (s) => s === '.nux-tour', '--nux-tx').value).toBe('0px')
    expect(lastDecl(rules, (s) => s === '.nux-tour', 'transform').value).toBe('translateX(var(--nux-tx, 0px))')
    expect(lastDecl(rules, (s) => s === '.nux-tour--above-toolbar', '--nux-tx').value).toBe('-50%')
    const kf = rules.find((r) => r.selector === '@keyframes nux-tour-in')
    expect(kf).toBeTruthy()
    const fromTransform = getDecl(kf.keyframes.find((k) => k.selector === 'from'), 'transform')
    const toTransform = getDecl(kf.keyframes.find((k) => k.selector === 'to'), 'transform')
    expect(fromTransform).toContain('var(--nux-tx')
    expect(toTransform).toContain('var(--nux-tx')
  })

  it('clamps .nux-tour--beside-sidebar on viewports <= 700px', () => {
    const narrow = rules.find(
      (r) => r.context.some((c) => c.includes('max-width: 700px'))
        && r.selectors?.includes('.nux-tour--beside-sidebar')
        && getDecl(r, 'left')?.includes('clamp('),
    )
    expect(narrow).toBeTruthy()
  })

  it('expands .nux-tour__dot hit area and renders visual pill via ::before', () => {
    const dotHeight = parseFloat(lastDecl(rules, (s) => s === '.nux-tour__dot', 'height').value)
    expect(dotHeight).toBeGreaterThanOrEqual(20)
    expect(lastDecl(rules, (s) => s === '.nux-tour__dot::before', 'width').value).toBe('6px')
    expect(lastDecl(rules, (s) => s === '.nux-tour__dot--active::before', 'width').value).toBe('16px')
  })

  it('disables animation and transition under prefers-reduced-motion: reduce', () => {
    const reduced = rules.filter((r) => r.context.some((c) => c.includes('prefers-reduced-motion: reduce')))
    expect(reduced.some((r) => r.selectors?.includes('.nux-tour') && getDecl(r, 'animation') === 'none')).toBe(true)
    expect(reduced.some((r) => r.selectors?.includes('.nux-tour') && getDecl(r, 'transition') === 'none')).toBe(true)
  })
})

describe('UX-153: home-desk.css ellipsis, focus rings, and keycap contrast', () => {
  const rules = parseRules(readCss('src/pages/home-desk.css'))

  it('switches .desk-card__title to display: block so ellipsis works', () => {
    expect(lastDecl(rules, (s) => s === '.desk-card__title', 'display').value).toBe('block')
    expect(lastDecl(rules, (s) => s === '.desk-card__title', 'white-space').value).toBe('nowrap')
    expect(lastDecl(rules, (s) => s === '.desk-card__title', 'overflow').value).toBe('hidden')
    expect(lastDecl(rules, (s) => s === '.desk-card__title', 'text-overflow').value).toBe('ellipsis')
  })

  it('adds :focus-visible rings to clear, next tip, and hide welcome buttons', () => {
    for (const sel of [
      '.desk-search__clear:focus-visible',
      '.desk-tip__next:focus-visible',
      '.desk-welcome__hide:focus-visible',
    ]) {
      expect(lastDecl(rules, (s) => s === sel, 'box-shadow').value, sel).toBe('var(--focus-ring)')
    }
  })

  it('raises .desk-search__key contrast to --text-secondary (>= 4.5:1)', () => {
    const col = lastDecl(rules, (s) => s === '.desk-search__key', 'color')
    expect(col.value).toBe('var(--text-secondary)')
    expect(contrastRatio(resolveValue(col.value), CHROME_BG)).toBeGreaterThanOrEqual(4.5)
  })
})

describe('UX-154: comments, color-picker, and bug-report overflow and focus polish', () => {
  it('constrains .nce-comment-composer and adds :focus-visible to .nce-comment-card__link', () => {
    const rules = parseRules(readCss('src/canvas-engine/comments/comments.css'))
    expect(lastDecl(rules, (s) => s === '.nce-comment-composer', 'max-width').value).toBe('calc(100% - 24px)')
    expect(lastDecl(rules, (s) => s === '.nce-comment-card__link:focus-visible', 'box-shadow').value).toBe('var(--focus-ring)')
  })

  it('bounds .a6-cp-popover and wraps the recent colors footer row', () => {
    const rules = parseRules(readCss('src/components/ui/color-picker.css'))
    expect(lastDecl(rules, (s) => s === '.a6-cp-popover', 'box-sizing').value).toBe('border-box')
    expect(lastDecl(rules, (s) => s === '.a6-cp-popover', 'max-height').value).toBe('calc(100vh - 24px)')
    expect(lastDecl(rules, (s) => s === '.a6-cp-popover', 'overflow-y').value).toBe('auto')
    expect(lastDecl(rules, (s) => s === '.a6-cp__recent', 'flex-wrap').value).toBe('wrap')
    expect(lastDecl(rules, (s) => s === '.a6-cp__recent-list', 'flex-wrap').value).toBe('wrap')
  })

  it('bounds .bug-report height with scrolling and wraps severity chips', () => {
    const rules = parseRules(readCss('src/components/bug-report.css'))
    const maxH = lastDecl(rules, (s) => s === '.bug-report', 'max-height').value
    expect(maxH).toContain('100vh - 32px')
    expect(lastDecl(rules, (s) => s === '.bug-report', 'overflow-y').value).toBe('auto')
    expect(lastDecl(rules, (s) => s === '.bug-report__chips', 'flex-wrap').value).toBe('wrap')
  })
})
