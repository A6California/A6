// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { renderComputedSource } from './rendererRegistry.js'
import { classifyComputedRenderError } from './renderComputed.js'
import { sanitizeSvg } from './computedObject.js'
import { extractStandaloneComputedSvg } from '../export/svgSerializer.js'

function renderSvg(source) {
  return renderComputedSource({ renderer: 'svg', rendererVersion: '1', source })
}

describe('svg computed renderer in the browser', () => {
  it('names the XML parse failure so Em can fix the source in one retry', async () => {
    const error = await renderSvg('<svg viewBox="0 0 10 10"><g><rect width="10" height="10"></g></svg>').then(() => null, (e) => e)
    expect(error?.message).toMatch(/^SVG source syntax error: XML parse failure/)
    expect(error.message).toMatch(/Close every tag and quote every attribute/)
    expect(classifyComputedRenderError(error).code).toBe('renderer_source_invalid')
  })

  it('passes well-formed markup through the parser', async () => {
    const result = await renderSvg('<svg viewBox="0 0 10 10"><g><rect width="10" height="10"/></g></svg>')
    expect(result.output).toContain('<g><rect')
  })
})

// The same payloads as computedObject.test.js, here through the DOM allowlist walk.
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

describe('SVG sanitizer bypass regressions (DOM allowlist)', () => {
  it('runs the DOM path in this environment', () => {
    expect(typeof DOMParser).toBe('function')
    expect(typeof XMLSerializer).toBe('function')
  })

  it.each(SVG_BYPASS_PAYLOADS)('%s does not survive sanitizeSvg or a standalone export', (_label, payload, forbidden) => {
    const clean = sanitizeSvg(payload)
    if (clean !== null) {
      expect(clean).not.toMatch(forbidden)
      expect(clean).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
      expect(sanitizeSvg(clean)).toBe(clean)
    }
    const exported = extractStandaloneComputedSvg({
      id: 'p', type: 'computed', x: 0, y: 0, w: 40, h: 40, rotation: 30, props: { renderer: 'svg', lastGoodOutput: payload },
    })
    expect(exported).not.toMatch(forbidden)
  })

  it('drops the prefixed XHTML script but keeps the drawing', () => {
    const clean = sanitizeSvg(SVG_BYPASS_PAYLOADS[1][1])
    expect(clean).toContain('<rect width="10" height="10"/>')
    expect(clean).not.toMatch(/h:script|alert/)
  })

  it('rejects an uppercase root, a foreign root namespace and malformed XML', () => {
    expect(sanitizeSvg('<SVG viewBox="0 0 10 10"></SVG>')).toBeNull()
    expect(sanitizeSvg('<svg xmlns="http://www.w3.org/1999/xhtml"><script>a()</script></svg>')).toBeNull()
    expect(sanitizeSvg('<svg viewBox="0 0 1 1"><g></svg>')).toBeNull()
  })

  it('removes foreign-namespace elements and every on* handler, keeps local paint and refs', () => {
    const clean = sanitizeSvg([
      '<svg viewBox="0 0 10 10" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:h="http://www.w3.org/1999/xhtml" onload="a()">',
      '<h:img src="x" onerror="b()"/><h:iframe/>',
      '<defs><linearGradient id="g"/></defs>',
      '<rect fill="url(#g)" style="stroke: url(#g); fill: url(https://evil.test/x)" onclick="c()"/>',
      '<use xlink:href="#g"/><image href="data:image/png;base64,AA"/>',
      '</svg>',
    ].join(''))
    expect(clean).not.toMatch(/h:img|iframe|onerror|onload|onclick|evil\.test/)
    expect(clean).toContain('fill="url(#g)"')
    expect(clean).toContain('stroke: url(#g)')
    expect(clean).toContain('xlink:href="#g"')
    expect(clean).toContain('href="data:image/png;base64,AA"')
  })

  it('reads &nbsp; from HTML-serialized output instead of rejecting it', () => {
    expect(sanitizeSvg('<svg viewBox="0 0 10 10"><text>a&nbsp;b</text></svg>')).toContain('<text>a\u00A0b</text>')
  })

  it('renders a hand-written SVG with a prefixed handler as a clean graphic', async () => {
    const result = await renderSvg('<svg viewBox="0 0 10 10" xmlns:x="http://www.w3.org/1999/xlink"><a x:href="javascript:a()"><rect width="10" height="10"/></a></svg>')
    expect(result.output).not.toMatch(/javascript:/)
    expect(result.output).toContain('<rect width="10" height="10"/>')
  })
})
