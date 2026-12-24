// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { boardPictureSvg } from '../../components/BoardPicture.jsx'
import { inertHtmlBody } from './inertHtml.js'
import { inlineSafeSvg } from './inlineSafeSvg.js'

const note = (props) => ({ id: 'n', type: 'note', x: 0, y: 0, w: 200, h: 160, props: { content: 'hello', ...props } })

describe('inlineSafeSvg', () => {
  it('keeps a normal thumbnail', () => {
    const svg = inlineSafeSvg(boardPictureSvg([
      note({ color: 'yellow' }),
      { id: 'i', type: 'image', x: 300, y: 0, w: 100, h: 100, props: { src: `a6-asset://${'a'.repeat(64)}` } },
    ]))
    expect(svg).toContain('<rect')
    expect(svg).toContain('hello')
    expect(svg).toContain(`/a6-asset/${'a'.repeat(64)}`)
  })

  it('shows no picture when a stored value breaks out of an attribute', () => {
    const hostile = '#fff"><img src=x onerror=steal()><rect fill="'
    // The renderer quotes the value now, so it stays inside the attribute.
    const quoted = inlineSafeSvg(boardPictureSvg([{ id: 'f', type: 'frame', x: 0, y: 0, w: 300, h: 300, props: { background: hostile } }, note({ color: hostile })]))
    const drawn = new DOMParser().parseFromString(quoted, 'image/svg+xml')
    expect(drawn.querySelector('img')).toBeNull()
    expect([...drawn.querySelectorAll('*')].flatMap((el) => [...el.attributes].map((attr) => attr.name)).filter((name) => name.startsWith('on'))).toEqual([])
    // And a picture that did break out is not well-formed, so nothing is shown.
    expect(inlineSafeSvg(`<svg xmlns="http://www.w3.org/2000/svg"><rect fill="${hostile}"/></svg>`)).toBe('')
  })

  it('drops script, handlers, links and outside loads from a well-formed picture', () => {
    const svg = inlineSafeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="steal()">'
      + '<script>steal()</script><rect width="5" height="5" onclick="steal()" style="background:url(https://evil.example)" fill="url(https://evil.example/x)"/>'
      + '<rect width="5" height="5" fill="#fff" clip-path="url(#clip-1)"/>'
      + '<a xlink:href="javascript:steal()"><text>t</text></a>'
      + '<foreignObject><img xmlns="http://www.w3.org/1999/xhtml" src="x" onerror="steal()"/></foreignObject>'
      + '<image href="javascript:steal()"/><image href="/a6-asset/abc"/><use href="https://evil.example/x.svg#a"/>'
      + '<animate attributeName="href" to="javascript:steal()"/></svg>',
    )
    expect(svg).not.toMatch(/steal|script|foreignObject|<a\b|<use|animate|evil\.example|style=/)
    expect(svg).toContain('clip-path="url(#clip-1)"')
    expect(svg).toContain('href="/a6-asset/abc"')
  })

  it('returns nothing for text that is not a picture', () => {
    expect(inlineSafeSvg('')).toBe('')
    expect(inlineSafeSvg('<html><body onload="steal()"></body></html>')).toBe('')
    expect(inlineSafeSvg('not xml <')).toBe('')
  })
})

describe('inertHtmlBody', () => {
  it('reads text without attaching anything to the page', () => {
    const body = inertHtmlBody('<h1>Title</h1><p>one <img src="x" onerror="steal()"> two</p>')
    expect(body.querySelector('h1').textContent).toBe('Title')
    expect(body.textContent).toContain('one')
    expect(body.ownerDocument).not.toBe(document)
    expect(body.ownerDocument.defaultView).toBeNull()
  })
})
