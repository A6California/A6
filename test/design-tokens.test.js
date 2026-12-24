import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Guards docs/DESIGN_SYSTEM.md: UI stylesheets read tokens from
 * src/styles/tokens.css instead of typing values by hand.
 */

const ROOT = join(import.meta.dirname, '..')
const TOKENS = 'src/styles/tokens.css'

// App chrome: every color, size, family, weight and radius comes from a token.
const CHROME = [
  'src/App.css',
  'src/components/shell.css',
  'src/components/board-switcher.css',
  'src/components/welcome-card.css',
  'src/components/muse-panel.css',
  'src/components/em-voice.css',
  'src/components/settings/settings.css',
  'src/components/notes-pane.css',
  'src/pages/home-desk.css',
  'src/components/dictation-pill.css',
  'src/components/em-play.css',
  'src/components/ui/color-picker.css',
  'src/components/ui/DocumentScrollChrome.css',
  'src/styles/scrollbars.css',
  'src/canvas-engine/canvas-chrome.css',
  'src/canvas-engine/comments/comments.css',
]
// The user's canvas content (documents, notes, research reports) is outside the
// chrome system on purpose: A6 never restyles the user's artifacts.
const CONTENT = []

const read = (file) => readFileSync(join(ROOT, file), 'utf8')
// Comments and data URIs are not declarations we style with.
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\((["']?)data:[^)]*\)/g, 'url()')

function declarations(css, property) {
  const out = []
  const re = new RegExp(`(?:^|[;{\\s])${property}\\s*:\\s*([^;}]+)`, 'g')
  for (const m of strip(css).matchAll(re)) out.push(m[1].trim())
  return out
}

function walk(dir, exts, acc = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, exts, acc)
    else if (exts.some((ext) => name.endsWith(ext))) acc.push(full)
  }
  return acc
}

const COLOR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i

describe('design tokens', () => {
  it.each(CHROME)('%s types no literal colors', (file) => {
    const offenders = strip(read(file)).split('\n').filter((line) => COLOR_LITERAL.test(line)).map((l) => l.trim())
    expect(offenders).toEqual([])
  })

  it.each(CHROME)('%s sizes type with tokens', (file) => {
    const bad = declarations(read(file), 'font-size').filter((v) => !/^(var\(--|inherit$|1em$|100%$)/.test(v))
    expect(bad).toEqual([])
  })

  it.each(CHROME)('%s sets families with tokens', (file) => {
    const bad = declarations(read(file), 'font-family').filter((v) => !/^(var\(--font-|inherit$)/.test(v))
    expect(bad).toEqual([])
  })

  it.each(CHROME)('%s only asks for bundled weights', (file) => {
    const bad = declarations(read(file), 'font-weight').filter((v) => !/^(var\(--|inherit$|normal$|bold$|[4-7]00$)/.test(v))
    expect(bad).toEqual([])
  })

  it.each(CHROME)('%s rounds corners with tokens', (file) => {
    const bad = declarations(read(file), 'border-radius').filter((v) => !/^(var\(--|0$|50%$|inherit$)/.test(v))
    expect(bad).toEqual([])
  })

  it.each(CHROME)('%s reads role tokens, never primitives', (file) => {
    const tokensText = read(TOKENS)
    const primBlock = tokensText.slice(0, tokensText.indexOf('── Type'))
    const primitives = [...primBlock.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1])
    const text = strip(read(file))
    const leaks = primitives.filter((p) => new RegExp(`var\\(${p}[,)]`).test(text))
    expect(leaks).toEqual([])
  })

  it('every var(--token) used in src resolves to a definition', () => {
    const css = walk(join(ROOT, 'src'), ['.css'])
    const js = walk(join(ROOT, 'src'), ['.js', '.jsx'])
    const defined = new Set()
    for (const f of css) for (const m of readFileSync(f, 'utf8').matchAll(/(--[\w-]+)\s*:/g)) defined.add(m[1])
    // Custom properties set from script (style={{ '--x': … }} or setProperty('--x')).
    for (const f of js) for (const m of readFileSync(f, 'utf8').matchAll(/['"](--[\w-]+)['"]/g)) defined.add(m[1])
    const missing = []
    for (const f of [...css, ...js]) {
      const text = readFileSync(f, 'utf8')
      // var(--x, fallback) is allowed to be undefined on purpose.
      for (const m of text.matchAll(/var\((--[\w-]+)\s*\)/g)) {
        if (!defined.has(m[1])) missing.push(`${relative(ROOT, f)}: ${m[1]}`)
      }
    }
    expect([...new Set(missing)]).toEqual([])
  })

  it('the link color marks a link by color alone', async () => {
    const { contrastRatio } = await import('../src/canvas-engine/utils/colorContrast.js')
    const LINK_INK = read(TOKENS).match(/--ochre-700:\s*(#[0-9a-f]{6})/i)[1]
    // Color alone marks a link: 4.5:1 on white and on chrome paper, 3:1 against body ink.
    expect(contrastRatio(LINK_INK, '#ffffff')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(LINK_INK, '#f5f3f0')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(LINK_INK, '#1a1a1a')).toBeGreaterThanOrEqual(3)
  })

  it('tertiary ink holds WCAG AA contrast on white, canvas, and chrome surfaces', async () => {
    const { contrastRatio } = await import('../src/canvas-engine/utils/colorContrast.js')
    const tokens = read(TOKENS)
    const hex = (name) => tokens.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i'))[1].toLowerCase()
    const ink500 = hex('ink-500')
    const ink600 = hex('ink-600')
    expect(tokens).toMatch(/--text-tertiary:\s*var\(--ink-500\)/)
    expect(tokens).toMatch(/--text-placeholder:\s*var\(--ink-500\)/)
    expect(ink500).not.toBe(ink600)
    expect(contrastRatio(ink500, hex('paper-0'))).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(ink500, hex('paper-50'))).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(ink500, hex('paper-100'))).toBeGreaterThanOrEqual(4.5)
  })

  it('scrollbar end inset clears rounded corners without starving compact scrollboxes', () => {
    const tokens = read(TOKENS)
    const inset = Number(tokens.match(/--scrollbar-end-inset:\s*(\d+)px/)[1])
    expect(inset).toBeGreaterThanOrEqual(4)
    expect(inset).toBeLessThanOrEqual(6)
  })

  it('a text highlight is one lighter yellow everywhere, and ink reads better on it', async () => {
    const { contrastRatio } = await import('../src/canvas-engine/utils/colorContrast.js')
    const { TEXT_HIGHLIGHT } = await import('../src/canvas-engine/export/exportHighlightBar.js')
    const tokens = read(TOKENS)
    const hex = (name) => tokens.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i'))[1].toLowerCase()
    expect(tokens).toMatch(/--writing-highlight:\s*var\(--yellow-400\)/)
    expect(TEXT_HIGHLIGHT.background).toBe(hex('yellow-400'))
    expect(read('src/canvas-engine/canvas-engine.css')).toMatch(/\.nce-text mark:not\(\[data-color\]\)[\s\S]*?background-color:\s*var\(--writing-highlight\)/)

    const hsl = (h) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
      const max = Math.max(r, g, b); const min = Math.min(r, g, b); const l = (max + min) / 2; const d = max - min
      const hue = d === 0 ? 0 : max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4)
      return { h: hue, s: d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1)), l: l * 100 }
    }
    const [action, highlight] = [hsl(hex('yellow-500')), hsl(hex('yellow-400'))]
    // 3–4% lighter, a touch less orange, same saturation.
    expect(highlight.l - action.l).toBeGreaterThanOrEqual(3)
    expect(highlight.l - action.l).toBeLessThanOrEqual(4)
    expect(highlight.h - action.h).toBeGreaterThan(0)
    expect(highlight.h - action.h).toBeLessThanOrEqual(3)
    expect(Math.abs(highlight.s - action.s)).toBeLessThan(0.01)
    const ink = hex('ink-900')
    expect(contrastRatio(hex('yellow-400'), ink)).toBeGreaterThan(contrastRatio(hex('yellow-500'), ink))
    expect(contrastRatio(hex('yellow-400'), ink)).toBeGreaterThanOrEqual(12)
  })

  it('tokens.css is the only :root in the UI stylesheets', () => {
    for (const file of CHROME) expect(strip(read(file))).not.toMatch(/:root\s*\{/)
    expect(read(TOKENS)).toMatch(/:root\s*\{/)
  })
})
