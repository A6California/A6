import { describe, expect, it } from 'vitest'
import {
  SVG_RENDERER_ID,
  SVG_RENDERER_VERSION,
  applyComputedSourceEdit,
  applyRenderFailure,
  applyRenderSuccess,
  createComputedShapeData,
  createDefaultComputedProps,
  fitComputedSizeToOutput,
  getSvgNaturalSize,
  extractSvgText,
  isComputedDirty,
  sanitizeSvg,
} from './computedObject.js'

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>'

describe('computed object contract', () => {
  it('extracts only rendered SVG text for diagnostic receipts', () => {
    expect(extractSvgText('<svg><text><tspan>01 · ARRIVE</tspan></text><rect/><text>BEGIN <tspan>AGAIN</tspan></text></svg>'))
      .toBe('01 · ARRIVE BEGIN AGAIN')
  })

  it('keeps one durable identity and last-good output across edits and failures', () => {
    const shape = createComputedShapeData({ id: 'computed-1', source: 'A-->B' })
    const rendered = applyRenderSuccess(shape.props, { svg: SVG })
    const edited = applyComputedSourceEdit(rendered, { source: 'A-->C' })
    const failed = applyRenderFailure(edited, { error: 'Parse error' })
    expect(shape).toMatchObject({ id: 'computed-1', type: 'computed' })
    expect(isComputedDirty(edited)).toBe(true)
    expect(failed.lastGoodOutput).toBe(SVG)
    expect(failed.renderError).toBe('Parse error')
    expect(failed.lastGoodOutputHash).toMatch(/^fnv1a:/)
  })

  it('sanitizes executable SVG while retaining safe local references', () => {
    const clean = sanitizeSvg('<svg onclick="evil()"><script>x</script><foreignObject>x</foreignObject><use href="#arrow"/></svg>')
    expect(clean).not.toMatch(/script|onclick|foreignObject/i)
    expect(clean).toContain('href="#arrow"')
  })
})

describe('computed natural size', () => {
  it('reads the Mermaid viewBox, not width="100%"', () => {
    const svg = '<svg id="a6mmd" width="100%" style="max-width: 305.5px;" viewBox="-8 -8 305.5 490"><g/></svg>'
    expect(getSvgNaturalSize(svg)).toEqual({ w: 305.5, h: 490 })
    expect(fitComputedSizeToOutput(svg)).toEqual({ w: 306, h: 490 })
  })

  it('falls back to numeric width/height and clamps tiny or huge output', () => {
    expect(getSvgNaturalSize('<svg width="40" height="20px"></svg>')).toEqual({ w: 40, h: 20 })
    expect(fitComputedSizeToOutput('<svg width="40" height="20"></svg>')).toEqual({ w: 120, h: 60 })
    expect(fitComputedSizeToOutput('<svg viewBox="0 0 5760 200"></svg>')).toEqual({ w: 2880, h: 100 })
    expect(getSvgNaturalSize('<div></div>')).toBeNull()
  })

  it('records the theme a render used, and old objects normalize to none', () => {
    expect(createDefaultComputedProps({ source: 'x' }).rendererTheme).toBeNull()
    const ok = applyRenderSuccess(createDefaultComputedProps({ source: 'x' }), { svg: '<svg></svg>', rendererTheme: 'a6-1' })
    expect(ok.rendererTheme).toBe('a6-1')
  })
})

describe('hand-written SVG contract', () => {
  it('names the svg renderer and keeps its own default version', () => {
    expect(SVG_RENDERER_ID).toBe('svg')
    expect(SVG_RENDERER_VERSION).toBe('1')
    expect(createDefaultComputedProps({ renderer: 'svg', source: '<svg/>' }).rendererVersion).toBe('1')
    expect(createDefaultComputedProps({ source: 'A-->B' })).toMatchObject({ renderer: 'mermaid', rendererVersion: '11.6.0' })
    expect(createDefaultComputedProps({ renderer: 'svg', rendererVersion: '2' }).rendererVersion).toBe('2')
  })

  it('adds the SVG namespace when the root has none, and leaves an existing one alone', () => {
    expect(sanitizeSvg('<svg viewBox="0 0 10 10"><rect/></svg>'))
      .toBe('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect/></svg>')
    expect(sanitizeSvg('<svg>x</svg>')).toBe('<svg xmlns="http://www.w3.org/2000/svg">x</svg>')
    const already = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>'
    expect(sanitizeSvg(already)).toBe(already)
    expect(sanitizeSvg(sanitizeSvg('<svg viewBox="0 0 1 1"></svg>'))).toMatch(/^<svg xmlns="[^"]+" viewBox/)
  })

  it('strips network-fetching CSS from style blocks and style attributes', () => {
    const clean = sanitizeSvg([
      '<svg viewBox="0 0 10 10">',
      '<style>@import url("https://evil.test/a.css"); .a { fill: url(#grad); background: url(//cdn.test/x.png) }</style>',
      '<rect style="fill: url(\'http://evil.test/p.svg#g\'); stroke: red" />',
      '<rect style="fill: url(#local)" />',
      '</svg>',
    ].join(''))
    expect(clean).not.toMatch(/@import|evil\.test|cdn\.test/)
    expect(clean).toContain('fill: url(#grad)')
    expect(clean).toContain('fill: url(#local)')
    expect(clean).toContain('stroke: red')
  })

  it('still strips executable content, handlers and remote references', () => {
    const clean = sanitizeSvg([
      '<svg viewBox="0 0 10 10" onload="x()">',
      '<script>alert(1)</script><iframe src="https://x.test"></iframe><foreignObject><div/></foreignObject>',
      '<a href="javascript:alert(1)"><text>a</text></a>',
      '<image href="https://x.test/p.png"/><image href="data:image/png;base64,AA"/>',
      '<rect style="width: expression(alert(1))"/>',
      '</svg>',
    ].join(''))
    expect(clean).not.toMatch(/script|iframe|foreignObject|onload|javascript:|x\.test|expression/i)
    expect(clean).toContain('href="data:image/png;base64,AA"')
  })

  it('prefers explicit numeric width/height over the viewBox only when asked (hand-written SVG)', () => {
    const explicit = { preferExplicit: true }
    expect(getSvgNaturalSize('<svg width="80" height="80" viewBox="0 0 24 24"></svg>', explicit)).toEqual({ w: 80, h: 80 })
    expect(getSvgNaturalSize('<svg width="640px" height="400" viewBox="0 0 640 400"></svg>', explicit)).toEqual({ w: 640, h: 400 })
    expect(getSvgNaturalSize('<svg width="100%" height="200" viewBox="0 0 300 150"></svg>', explicit)).toEqual({ w: 300, h: 150 })
    expect(getSvgNaturalSize('<svg width="12em" height="4em" viewBox="0 0 30 10"></svg>', explicit)).toEqual({ w: 30, h: 10 })
  })

  it('keeps the viewBox first by default, so a Mermaid content fit is never undone', () => {
    // fitSvgToContent widens the viewBox and leaves width/height as Mermaid wrote them.
    expect(getSvgNaturalSize('<svg width="80" height="80" viewBox="0 0 24 24"></svg>')).toEqual({ w: 24, h: 24 })
    expect(getSvgNaturalSize('<svg width="300" height="200" viewBox="-12 -8 330 216"></svg>')).toEqual({ w: 330, h: 216 })
    expect(getSvgNaturalSize('<svg width="40" height="20"></svg>')).toEqual({ w: 40, h: 20 })
  })

  it('fits hand-written SVG with its aspect kept and a 24 px floor', () => {
    const icon = '<svg width="80" height="80" viewBox="0 0 24 24"></svg>'
    expect(fitComputedSizeToOutput(icon, { renderer: 'svg' })).toEqual({ w: 80, h: 80 })
    // Mermaid reads the 24-unit viewBox and its 120x60 floor would distort the square icon.
    expect(fitComputedSizeToOutput(icon)).toEqual({ w: 120, h: 60 })
    expect(fitComputedSizeToOutput('<svg viewBox="0 0 12 12"></svg>', { renderer: 'svg' })).toEqual({ w: 24, h: 24 })
    expect(fitComputedSizeToOutput('<svg viewBox="0 0 40 10"></svg>', { renderer: 'svg' })).toEqual({ w: 96, h: 24 })
    expect(fitComputedSizeToOutput('<svg viewBox="0 0 5760 2880"></svg>', { renderer: 'svg' })).toEqual({ w: 2880, h: 1440 })
    expect(fitComputedSizeToOutput('<svg viewBox="0 0 10000 1"></svg>', { renderer: 'svg' })).toEqual({ w: 2880, h: 1 })
    expect(fitComputedSizeToOutput('<svg></svg>', { renderer: 'svg' })).toBeNull()
  })
})

/**
 * Security review: each payload once survived the regex sanitizer into a
 * standalone Copy as SVG / Download SVG. In Node the regex fallback runs; the
 * DOM allowlist walk is proven in rendererRegistry.dom.test.js.
 */
const SVG_BYPASS_PAYLOADS = [
  ['closing tag with a space', '<svg viewBox="0 0 10 10"><script>alert(1)</script ><rect width="10" height="10"/></svg>', /script|alert/i],
  ['namespace-prefixed XHTML script', '<svg xmlns:h="http://www.w3.org/1999/xhtml" viewBox="0 0 10 10"><h:script>alert(1)</h:script><rect width="10" height="10"/></svg>', /script|alert/i],
  ['prefixed xlink href', '<svg xmlns:x="http://www.w3.org/1999/xlink" viewBox="0 0 10 10"><a x:href="javascript:alert(1)"><text>a</text></a><image x:href="https://evil.test/p.png" width="4" height="4"/></svg>', /javascript:|evil\.test/i],
  ['set / animate / discard', '<svg viewBox="0 0 10 10"><a href="#k"><set attributeName="href" to="javascript:alert(1)"/><animate attributeName="href" values="javascript:alert(2)"/><text>a</text></a><discard begin="0s"/><animateTransform attributeName="transform"/></svg>', /<set\b|<animate|<discard|javascript:/i],
  ['url() with no slashes', '<svg viewBox="0 0 10 10"><style>.a { fill: url(https:evil.test/p.svg#g) }</style><rect class="a" style="fill: url(https:evil.test/q.svg)"/></svg>', /evil\.test/i],
  ['CSS-escaped @import', '<svg viewBox="0 0 10 10"><style>@\\69mport "https://evil.test/a.css"; .a { fill: red }</style><rect class="a" style="fill: u\\72l(https://evil.test/b.svg)"/></svg>', /mport|evil\.test/i],
  ['presentation attribute url()', '<svg viewBox="0 0 10 10"><rect fill="url(https://evil.test/f.svg#p)" filter="url(https://evil.test/x.svg#f)" mask="url(https://evil.test/m.svg#m)" cursor="url(https://evil.test/c.svg), auto" clip-path="url(&apos;https://evil.test/c.svg#c&apos;)" marker-end="url(//evil.test/m.svg#e)" width="10" height="10"/></svg>', /evil\.test/i],
  ['uppercase <SVG> root', '<SVG viewBox="0 0 10 10"><script>alert(1)</script></SVG>', /./],
]

describe('SVG sanitizer bypass regressions (Node fallback)', () => {
  it.each(SVG_BYPASS_PAYLOADS)('%s does not survive sanitizeSvg', (_label, payload, forbidden) => {
    const clean = sanitizeSvg(payload)
    if (clean !== null) {
      expect(clean).not.toMatch(forbidden)
      expect(clean).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
    }
  })

  it('rejects an uppercase root outright', () => {
    expect(sanitizeSvg('<SVG viewBox="0 0 10 10"></SVG>')).toBeNull()
    expect(sanitizeSvg('<Svg viewBox="0 0 10 10"></Svg>')).toBeNull()
  })

  it('rejects documents that declare an XHTML or MathML namespace, or hide one behind an entity', () => {
    expect(sanitizeSvg('<svg xmlns:h="http://www.w3.org/1999/xhtml"><h:img src="x" onerror="a()"/></svg>')).toBeNull()
    expect(sanitizeSvg('<svg><g xmlns="http://www.w3.org/1998/Math/MathML"/></svg>')).toBeNull()
    expect(sanitizeSvg('<svg xmlns:h="http://www.w3.org/1999/&#120;html"></svg>')).toBeNull()
  })

  it('keeps local url(#…) paint, local href and inline raster images', () => {
    const clean = sanitizeSvg([
      '<svg viewBox="0 0 10 10" xmlns:xlink="http://www.w3.org/1999/xlink">',
      '<defs><linearGradient id="g"/><marker id="m"/></defs>',
      '<rect fill="url(#g)" marker-end="url(#m)" style="stroke: url(\'#g\')"/>',
      '<use xlink:href="#g"/><image href="data:image/webp;base64,AA"/><image href="data:image/svg+xml,%3Csvg%3E"/>',
      '</svg>',
    ].join(''))
    expect(clean).toContain('fill="url(#g)"')
    expect(clean).toContain('marker-end="url(#m)"')
    expect(clean).toContain("stroke: url('#g')")
    expect(clean).toContain('xlink:href="#g"')
    expect(clean).toContain('href="data:image/webp;base64,AA"')
    expect(clean).not.toContain('image/svg+xml')
  })

  it('strips at-rules with their blocks and leaves the rest of the stylesheet', () => {
    const clean = sanitizeSvg('<svg viewBox="0 0 1 1"><style>@media print { .a { fill: red } } @font-face { src: url(x.woff) } .b { fill: blue }</style></svg>')
    expect(clean).not.toMatch(/@|media|font-face|woff/)
    expect(clean).toContain('.b { fill: blue }')
  })

  it('removes event handlers whatever their prefix or case, and leaves look-alike attributes', () => {
    const clean = sanitizeSvg('<svg viewBox="0 0 1 1"><rect x:onclick="a()" ONLOAD="b()" orient="auto" horizontal="1"/></svg>')
    expect(clean).not.toMatch(/onclick|onload/i)
    expect(clean).toContain('orient="auto"')
    expect(clean).toContain('horizontal="1"')
  })

  it('is idempotent', () => {
    for (const [, payload] of SVG_BYPASS_PAYLOADS) {
      const once = sanitizeSvg(payload)
      if (once) expect(sanitizeSvg(once)).toBe(once)
    }
  })
})
