/**
 * Copy as SVG must always be a well-formed XML document. A browser forgives
 * broken markup inside an <img>-free HTML page, but an .svg file opened on
 * its own (Finder, Preview, Figma, a browser tab) is parsed as strict XML:
 * one stray quote inside a style attribute and nothing draws at all. This
 * runs every shape type and every font stack through a strict XML parser.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { JSDOM } from 'jsdom'
import { useCanvasStore } from '../core/store.js'
import { BENCH_FIXTURES } from '../bench/fixtures.js'
import { serializeSelectionAsSvg } from './svgSerializer.js'

const { DOMParser } = new JSDOM('').window

function parseStrict(svg) {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
  const error = doc.getElementsByTagName('parsererror')[0]
  return { doc, error: error ? error.textContent : '' }
}

const FONT_CASES = ['serif', 'sans', 'mono'].flatMap((fontFamily, i) => [
  {
    id: `note-${fontFamily}`, type: 'note', x: 40 + i * 240, y: 900, w: 200, h: 160,
    props: { content: `Note in ${fontFamily}`, color: 'yellow', fontFamily },
  },
  {
    id: `sticky-${fontFamily}`, type: 'note', x: 40 + i * 240, y: 1100, w: 200, h: 200,
    props: { content: 'Sticky & "quotes" <tags>', color: 'pink', variant: 'sticky', fontFamily },
  },
  {
    id: `text-${fontFamily}`, type: 'text', x: 40 + i * 240, y: 1340, w: 200, h: 40,
    props: { content: `Text in ${fontFamily}`, fontSize: 18, fontFamily },
  },
  {
    id: `doc-${fontFamily}`, type: 'document', x: 40 + i * 240, y: 1400, w: 200, h: 200,
    props: { content: '<h2>Doc</h2><p>Body <code>x</code></p><pre>y</pre>', font: fontFamily },
  },
  {
    id: `label-${fontFamily}`, type: 'primitive', x: 40 + i * 240, y: 1640, w: 160, h: 80,
    props: { geo: 'rectangle', label: 'Label', labelFontFamily: fontFamily, fill: '#7BB3D6' },
  },
])

describe('Copy as SVG is well-formed XML', () => {
  beforeEach(() => {
    const shapes = {}
    for (const shape of [...BENCH_FIXTURES, ...FONT_CASES]) shapes[shape.id] = { ...shape }
    useCanvasStore.setState({ shapes, selectedIds: new Set() })
  })

  it('parses every bench shape and every font stack with a strict XML parser', () => {
    const ids = Object.keys(useCanvasStore.getState().shapes)
    const svg = serializeSelectionAsSvg(ids)
    expect(svg.length).toBeGreaterThan(1000)
    const { doc, error } = parseStrict(svg)
    expect(error).toBe('')
    expect(doc.documentElement.nodeName).toBe('svg')
  })

  it.each(FONT_CASES.map(s => [s.id]))('parses %s on its own', (id) => {
    const { error } = parseStrict(serializeSelectionAsSvg([id]))
    expect(error).toBe('')
  })
})
