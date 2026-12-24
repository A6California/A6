import { describe, expect, it } from 'vitest'
import {
  buildMermaidSrcDoc,
  ensurePieSliceContrast,
  pickPieSliceTextColor,
  preferSvgTextLabels,
} from './mermaidRenderer.js'
import { A6_MERMAID_TOKENS, buildA6MermaidThemeVariables } from './mermaidTheme.js'
import { sanitizeSvg } from './computedObject.js'
import { contrastRatio, parseColor } from '../../../shared/designLint.js'

describe('preferSvgTextLabels', () => {
  it('strips quotes on safe flowchart and graph labels', () => {
    expect(preferSvgTextLabels('flowchart LR\n  A["Hello world"]')).toBe('flowchart LR\n  A[Hello world]')
    expect(preferSvgTextLabels('graph TD\n  A["Node 1"]')).toBe('graph TD\n  A[Node 1]')
    expect(preferSvgTextLabels('flowchart TB\n  A["01 · ARRIVE — Sea Ranch"]')).toBe('flowchart TB\n  A[01 · ARRIVE — Sea Ranch]')
  })

  it('respects leading comments, init directives, and YAML frontmatter without mutating them', () => {
    const withComments = [
      '\uFEFF%% note ["Keep me"]',
      '%%{init: {"themeVariables": {"arr": ["Stay"]}}}%%',
      'flowchart LR',
      '  %% inline comment ["Keep comment"]',
      '  A["Safe label"] --> B["end"]',
    ].join('\n')
    expect(preferSvgTextLabels(withComments)).toBe([
      '\uFEFF%% note ["Keep me"]',
      '%%{init: {"themeVariables": {"arr": ["Stay"]}}}%%',
      'flowchart LR',
      '  %% inline comment ["Keep comment"]',
      '  A[Safe label] --> B["end"]',
    ].join('\n'))

    const withMultilineInit = [
      '%%{init:',
      '  {"labels": ["Keep"]}',
      '}%%',
      'graph LR',
      '  A["Clean"]',
    ].join('\n')
    expect(preferSvgTextLabels(withMultilineInit)).toBe([
      '%%{init:',
      '  {"labels": ["Keep"]}',
      '}%%',
      'graph LR',
      '  A[Clean]',
    ].join('\n'))

    const withFrontmatter = [
      '---',
      'title: ["Keep frontmatter"]',
      '---',
      'flowchart TD',
      '  A["Unquote"]',
    ].join('\n')
    expect(preferSvgTextLabels(withFrontmatter)).toBe([
      '---',
      'title: ["Keep frontmatter"]',
      '---',
      'flowchart TD',
      '  A[Unquote]',
    ].join('\n'))
  })

  it('leaves non-flowchart diagrams unchanged', () => {
    const cases = [
      'xychart-beta\n  x-axis ["Jan", "Feb"]',
      'xychart-beta\n  x-axis ["Jan"]',
      'pie title T\n  "A" : 1',
      'gitGraph\n  commit id: "init"',
      'sequenceDiagram\n  A->>B: ["Hello"]',
      'classDiagram\n  class A["Label"]',
      'stateDiagram-v2\n  [*] --> A["Start"]',
    ]
    for (const source of cases) {
      expect(preferSvgTextLabels(source), source).toBe(source)
    }
  })

  it('keeps quotes on reserved Mermaid keywords (case-insensitive exact match)', () => {
    const keywords = ['end', 'END', 'subgraph', 'direction', 'classDef', 'class', 'style', 'linkStyle', 'click', 'interpolate']
    for (const kw of keywords) {
      const source = `flowchart LR\n  A["${kw}"]`
      expect(preferSvgTextLabels(source), kw).toBe(source)
    }
  })

  it('keeps quotes on hazardous characters, sequences, and edge cases', () => {
    const labels = [
      'a; b',
      '50% %% note',
      '#1',
      'a --> b',
      'a --- b',
      'a ==> b',
      'a -. b',
      'a -- b',
      'k: v',
      'a|b',
      '(x)',
      '[x]',
      '{x}',
      '<x>',
      ' lead',
      'trail ',
      '',
      '`md`',
    ]
    for (const label of labels) {
      const source = `flowchart LR\n  A["${label}"]`
      expect(preferSvgTextLabels(source), JSON.stringify(label)).toBe(source)
    }
  })

  it('preserves non-flowchart quotes in buildMermaidSrcDoc', () => {
    const doc = buildMermaidSrcDoc('xychart-beta\n  x-axis ["Jan"]', 'n1')
    expect(doc).toContain(JSON.stringify('xychart-beta\n  x-axis ["Jan"]'))
  })
})

describe('ensurePieSliceContrast and pickPieSliceTextColor', () => {
  it('picks high-contrast light or dark ink for all 12 A6 pie slices', () => {
    const vars = buildA6MermaidThemeVariables()
    const expectedLight = new Set([1, 2, 3, 9])
    for (let i = 1; i <= 12; i += 1) {
      const bg = vars[`pie${i}`]
      const expected = expectedLight.has(i) ? A6_MERMAID_TOKENS.canvas : A6_MERMAID_TOKENS.text
      expect(pickPieSliceTextColor(bg), `pie${i}`).toBe(expected)
      expect(contrastRatio(parseColor(expected), parseColor(bg)), `pie${i} contrast`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('returns null for unparseable colors', () => {
    expect(pickPieSliceTextColor('not-a-color')).toBeNull()
    expect(pickPieSliceTextColor('')).toBeNull()
  })

  it('recolors every slice text element with fill and inline style for pie1..pie12', () => {
    const vars = buildA6MermaidThemeVariables()
    const paths = []
    const texts = []
    for (let i = 1; i <= 12; i += 1) {
      paths.push(`<path d="M0 0" fill="${vars[`pie${i}`]}" class="pieCircle"></path>`)
      texts.push('<text transform="translate(10,10)" class="slice" style="text-anchor: middle;">8%</text>')
    }
    const svg = `<svg viewBox="0 0 400 400"><g>${paths.join('')}${texts.join('')}</g></svg>`
    const out = ensurePieSliceContrast(svg)
    const matches = [...out.matchAll(/<text\b[^>]*class="slice"[^>]*>/g)]
    expect(matches).toHaveLength(12)
    for (let i = 1; i <= 12; i += 1) {
      const expected = pickPieSliceTextColor(vars[`pie${i}`])
      expect(matches[i - 1][0], `pie${i} tag`).toContain(`fill="${expected}"`)
      expect(matches[i - 1][0], `pie${i} style`).toContain(`fill: ${expected}`)
    }
    const sanitized = sanitizeSvg(out)
    expect(sanitized).toBeTruthy()
    for (let i = 1; i <= 12; i += 1) {
      const expected = pickPieSliceTextColor(vars[`pie${i}`])
      expect(sanitized).toContain(`fill: ${expected}`)
    }
  })

  it('handles attribute order variations, rgb() style fills, empty style attrs, and existing fill styles', () => {
    const svg = [
      '<svg viewBox="0 0 200 200"><g>',
      '<path class="pieCircle" fill="#B4361C"></path>',
      '<path class="pieCircle" style="fill: rgb(140, 134, 126);"></path>',
      '<path d="M0 0" fill="#F2EFE9" class="pieCircle"></path>',
      '<text class="slice" style="">50%</text>',
      '<text class="slice" style="text-anchor: middle; fill: #FDFCFB;">25%</text>',
      '<text class="slice" fill="#FDFCFB">25%</text>',
      '</g></svg>',
    ].join('')
    const out = ensurePieSliceContrast(svg)
    const tags = [...out.matchAll(/<text\b[^>]*>/g)].map((m) => m[0])
    expect(tags[0]).toContain(`fill="${A6_MERMAID_TOKENS.canvas}"`)
    expect(tags[0]).toContain(`style="fill: ${A6_MERMAID_TOKENS.canvas}"`)
    expect(tags[0].match(/\bstyle=/g)).toHaveLength(1)
    expect(tags[1]).toContain(`fill="${A6_MERMAID_TOKENS.text}"`)
    expect(tags[1]).toContain(`style="text-anchor: middle; fill: ${A6_MERMAID_TOKENS.text};"`)
    expect(tags[1]).not.toContain('#FDFCFB')
    expect(tags[2]).toContain(`fill="${A6_MERMAID_TOKENS.text}"`)
    expect(tags[2]).toContain(`style="fill: ${A6_MERMAID_TOKENS.text}"`)
    expect(sanitizeSvg(out)).toBeTruthy()
  })

  it('returns non-pie SVGs unchanged', () => {
    const svg = '<svg viewBox="0 0 100 100"><rect width="100" height="100" fill="#111111"/></svg>'
    expect(ensurePieSliceContrast(svg)).toBe(svg)
  })
})
