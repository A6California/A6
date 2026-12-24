import { describe, expect, it } from 'vitest'
import {
  A6_MERMAID_THEME_ID,
  A6_MERMAID_TOKENS,
  buildA6MermaidThemeVariables,
  buildMermaidConfig,
  needsA6ThemeUpgrade,
} from './mermaidTheme.js'
import { buildMermaidSrcDoc, pickPieSliceTextColor } from './mermaidRenderer.js'
import { EDITORIAL_ACCENTS, EDITORIAL_TONAL_RAMP } from '../layout/boardTokens.js'
import { contrastRatio, parseColor } from '../../../shared/designLint.js'

const NON_COLOR_VARS = new Set(['fontFamily', 'fontSize', 'pieStrokeWidth', 'pieOuterStrokeWidth', 'pieOpacity'])

describe('A6 Mermaid theme', () => {
  it('uses the themeable base theme with strict security, SVG text labels and crisp orthogonal routing', () => {
    const config = buildMermaidConfig()
    expect(config.theme).toBe('base')
    expect(config.securityLevel).toBe('strict')
    expect(config.htmlLabels).toBe(false)
    expect(config.flowchart.htmlLabels).toBe(false)
    expect(config.flowchart.curve).toBe('stepAfter')
    expect(config.flowchart.padding).toBeGreaterThanOrEqual(14)
    expect(config.startOnLoad).toBe(false)
  })

  it('uses borderless warm-stone figure/ground and a tonal monochrome + single Brick accent ramp', () => {
    const vars = buildA6MermaidThemeVariables()
    // Borderless nodes & clusters: border matches fill to eliminate wireframe box noise.
    expect(vars.primaryColor).toBe(A6_MERMAID_TOKENS.surface)
    expect(vars.primaryBorderColor).toBe(A6_MERMAID_TOKENS.surface)
    expect(vars.clusterBkg).toBe(A6_MERMAID_TOKENS.chrome)
    expect(vars.clusterBorder).toBe(A6_MERMAID_TOKENS.chrome)
    expect(vars.primaryTextColor).toBe(A6_MERMAID_TOKENS.text)
    expect(vars.lineColor).toBe(A6_MERMAID_TOKENS.textSecondary)
    expect(vars.edgeLabelBackground).toBe(A6_MERMAID_TOKENS.canvas)
    expect(vars.fontFamily).toMatch(/^Inter,/)

    // Pie & multi-series charts: ONE Brick hero + warm Ink-to-Stone tonal ramp, zero outer ring, full opacity.
    expect(vars.pie1).toBe(EDITORIAL_ACCENTS.brick)
    expect(vars.pie2).toBe(EDITORIAL_TONAL_RAMP[1])
    expect(vars.pieOuterStrokeWidth).toBe('0px')
    expect(vars.pieOuterStrokeColor).toBe(A6_MERMAID_TOKENS.canvas)
    expect(vars.pieOpacity).toBe('1')
    expect(vars.todayLineColor).toBe(EDITORIAL_ACCENTS.brick)
    expect(vars.activeTaskBkgColor).toBe(EDITORIAL_ACCENTS.brick)
    expect(vars.git1).toBe(EDITORIAL_ACCENTS.brick)
    expect(vars.quadrantPointFill).toBe(EDITORIAL_ACCENTS.brick)
    expect(vars.xyChart.plotColorPalette).toContain(EDITORIAL_ACCENTS.brick)
    // Never default to muted rainbow hues (Petrol/Pine) in standard charts.
    expect(vars.pie2).not.toBe(EDITORIAL_ACCENTS.petrol)
    expect(vars.pie3).not.toBe(EDITORIAL_ACCENTS.pine)
  })

  it('keeps every colour a plain hex so Mermaid can derive shades', () => {
    const vars = buildA6MermaidThemeVariables()
    for (const [key, value] of Object.entries(vars)) {
      if (NON_COLOR_VARS.has(key)) continue
      if (key === 'xyChart') {
        for (const [subKey, subVal] of Object.entries(value)) {
          if (subKey === 'plotColorPalette') {
            for (const entry of subVal.split(',').map(s => s.trim())) {
              expect(entry, `xyChart.plotColorPalette:${entry}`).toMatch(/^#[0-9A-F]{6}$/i)
            }
          } else {
            expect(subVal, `xyChart.${subKey}`).toMatch(/^#[0-9A-F]{6}$/i)
          }
        }
        continue
      }
      expect(value, key).toMatch(/^#[0-9A-F]{6}$/i)
    }
  })

  it('does not add rules that would outrank author classDef styles', () => {
    const { themeCSS } = buildMermaidConfig()
    expect(themeCSS).not.toMatch(/!important/)
    expect(themeCSS).not.toMatch(/fill|stroke/)
  })

  it('injects the config into the sandbox document without breaking out of the script', () => {
    const doc = buildMermaidSrcDoc('flowchart LR\n  A --> B', 'n1', {
      ...buildMermaidConfig(), themeCSS: '</script><script>alert(1)</script>',
    })
    expect(doc).toContain('mermaid.initialize(config)')
    expect(doc).toContain('"theme":"base"')
    expect(doc).not.toContain('</script><script>alert(1)')
    expect(doc).not.toContain("theme: 'neutral'")
  })
})

describe('A6 theme upgrade for old diagrams', () => {
  const clean = { renderer: 'mermaid', source: 'flowchart LR\n  A --> B', lastGoodOutput: '<svg viewBox="0 0 10 10"></svg>' }

  it('upgrades a clean diagram drawn before the current A6 theme', () => {
    expect(needsA6ThemeUpgrade(clean)).toBe(true)
    expect(needsA6ThemeUpgrade({ ...clean, rendererTheme: 'a6-1' })).toBe(true)
    expect(needsA6ThemeUpgrade({ ...clean, rendererTheme: 'a6-2' })).toBe(true)
  })

  it('meets WCAG AA contrast for all git branch labels and pie slices', () => {
    const vars = buildA6MermaidThemeVariables()
    expect(vars.gitBranchLabel3).toBe(A6_MERMAID_TOKENS.text)
    for (let i = 0; i < 8; i += 1) {
      const bg = parseColor(vars[`git${i}`])
      const fg = parseColor(vars[`gitBranchLabel${i}`])
      expect(contrastRatio(fg, bg), `git${i} / gitBranchLabel${i}`).toBeGreaterThanOrEqual(4.5)
    }
    for (let i = 1; i <= 12; i += 1) {
      const sliceBg = vars[`pie${i}`]
      const labelFg = pickPieSliceTextColor(sliceBg)
      expect(labelFg, `pie${i} label color`).toBeTruthy()
      expect(contrastRatio(parseColor(labelFg), parseColor(sliceBg)), `pie${i}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('stops once the diagram carries the current theme', () => {
    expect(needsA6ThemeUpgrade({ ...clean, rendererTheme: A6_MERMAID_THEME_ID })).toBe(false)
  })

  it('leaves errors, unrendered, edited and other renderers alone', () => {
    expect(needsA6ThemeUpgrade({ ...clean, renderError: 'Parse error' })).toBe(false)
    expect(needsA6ThemeUpgrade({ ...clean, lastGoodOutput: '' })).toBe(false)
    expect(needsA6ThemeUpgrade({ ...clean, sourceRevision: 2, renderedRevision: 1 })).toBe(false)
    expect(needsA6ThemeUpgrade({ ...clean, renderer: 'vega' })).toBe(false)
  })
})
