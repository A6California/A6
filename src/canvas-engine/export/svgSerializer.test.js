import { beforeEach, describe, expect, it } from 'vitest'
import { useCanvasStore } from '../core/store.js'
import { primitiveLabelColor } from '../utils/colorContrast.js'
import {
  extractStandaloneComputedSvg,
  serializeSelectionAsSvg,
  serializeSelectionForSvgExport,
  toXhtmlFragment,
} from './svgSerializer.js'

describe('serializeSelectionAsSvg', () => {
  beforeEach(() => {
    useCanvasStore.setState({
      shapes: {},
      selectedIds: new Set(),
    })
  })

  it('serializes selected frames with children and rendered text typography', () => {
    useCanvasStore.setState({
      shapes: {
        'layout-frame': {
          id: 'layout-frame',
          type: 'frame',
          x: 100,
          y: 100,
          w: 600,
          h: 400,
          props: { label: 'Layout', background: '#F7F5EF' },
          meta: { source: 'layout:briefing-poster', role: 'frame' },
        },
        'layout-title': {
          id: 'layout-title',
          type: 'text',
          parentId: 'layout-frame',
          x: 140,
          y: 150,
          w: 320,
          h: 90,
          props: {
            content: 'Atlas Beta Strategy',
            fontSize: 28,
            fontWeight: 700,
            fontStyle: 'italic',
            lineHeight: 1.2,
            letterSpacing: -0.03,
            textTransform: 'uppercase',
            fixedHeight: true,
          },
          meta: { source: 'layout:briefing-poster', role: 'title', slotId: 'title' },
        },
      },
    })

    const svg = serializeSelectionAsSvg(['layout-frame'])

    expect(svg).toContain('Atlas Beta Strategy')
    expect(svg).toContain('font-size: 28px')
    expect(svg).toContain('font-weight: 700')
    expect(svg).toContain('font-style: italic')
    expect(svg).toContain('line-height: 1.2')
    expect(svg).toContain('letter-spacing: -0.03em')
    expect(svg).toContain('text-transform: uppercase')
    expect(svg).toContain('overflow: hidden')
  })

  it('draws a layout box with its own border and corners (A6-587)', () => {
    useCanvasStore.setState({
      shapes: {
        box: {
          id: 'box',
          type: 'frame',
          x: 0,
          y: 0,
          w: 300,
          h: 80,
          props: { label: '', background: '#FFFFFF', stroke: '#BDB5AF', strokeWidth: 1, borderRadius: 8 },
        },
        plain: { id: 'plain', type: 'frame', x: 400, y: 0, w: 100, h: 100, props: { label: '', background: '#FFFFFF' } },
      },
    })

    const svg = serializeSelectionAsSvg(['box'])
    expect(svg).toContain('stroke="#BDB5AF" stroke-width="1" rx="8"')
    expect(serializeSelectionAsSvg(['plain'])).toContain('stroke="rgba(0,0,0,0.12)" stroke-width="1" rx="4"')
  })

  it('paints text highlights yellow so export does not drop them', () => {
    useCanvasStore.setState({
      shapes: {
        t1: {
          id: 't1',
          type: 'text',
          x: 0,
          y: 0,
          w: 220,
          h: 48,
          props: {
            content: 'say yes',
            htmlContent: '<p>say <mark style="background-color:#ffffff;color:#1a1a1a">yes</mark></p>',
          },
        },
      },
    })
    const svg = serializeSelectionAsSvg(['t1'])
    expect(svg).toContain('background-color:#f6d45a')
    expect(svg).not.toMatch(/background-color:\s*#ffffff/i)
    expect(svg).toContain('padding-bottom: 0.28em')
  })

  it('preserves explicit multicolor <mark data-color> tints while keeping bare marks yellow', () => {
    useCanvasStore.setState({
      shapes: {
        t2: {
          id: 't2',
          type: 'text',
          x: 0,
          y: 0,
          w: 300,
          h: 64,
          props: {
            content: 'claim and evidence',
            htmlContent: '<p><mark>claim</mark> and <mark data-color="#cfe8ff" style="background-color:#cfe8ff;color:#1a1a1a">evidence</mark></p>',
          },
        },
      },
    })
    const svg = serializeSelectionAsSvg(['t2'])
    expect(svg).toContain('background-color:#f6d45a')
    expect(svg).toContain('background-color:#cfe8ff')
  })

  it('reverses text ink to white when exporting dark <mark data-color> highlights', () => {
    useCanvasStore.setState({
      shapes: {
        t3: {
          id: 't3',
          type: 'text',
          x: 0,
          y: 0,
          w: 300,
          h: 64,
          props: {
            content: 'hybrid work',
            htmlContent: '<p><mark data-color="#18181b" style="background-color:#18181b;color:#ffffff">hybrid work</mark></p>',
          },
        },
      },
    })
    const svg = serializeSelectionAsSvg(['t3'])
    expect(svg).toContain('background-color:#18181b;color:#ffffff')
  })

  it('paints white paper-card highlights with the shared writing yellow, not inverted black', () => {
    useCanvasStore.setState({
      shapes: {
        card: {
          id: 'card',
          type: 'note',
          x: 0,
          y: 0,
          w: 240,
          h: 160,
          props: {
            variant: 'card',
            color: '#FFFFFF',
            content: 'Key line',
            htmlContent: '<p><mark>Key line</mark></p>',
          },
        },
      },
    })
    const svg = serializeSelectionAsSvg(['card'])
    expect(svg).toContain('background-color:#f6d45a')
    expect(svg).not.toContain('background-color:#1a1a1a')
  })

  it('exports document shapes with unified Bear Notes typography, highlights, font, and color', () => {
    useCanvasStore.setState({
      shapes: {
        doc: {
          id: 'doc',
          type: 'document',
          x: 0,
          y: 0,
          w: 440,
          h: 360,
          props: {
            title: 'Plan',
            fontFamily: 'serif',
            color: '#FDFCFB',
            content: '<h1>Plan</h1><p>Ship <mark>Friday</mark></p><blockquote><p>Keep it calm</p></blockquote>',
          },
        },
      },
    })
    const svg = serializeSelectionAsSvg(['doc'])
    expect(svg).toContain('font-size: 16px')
    expect(svg).toContain("Georgia, 'Times New Roman', serif")
    expect(svg).toContain('background: #FDFCFB')
    expect(svg).toContain('background-color:#f6d45a')
    expect(svg).toContain('border-left:2.5px solid #df5003')
    expect(svg).toContain('font-size:28px')
    expect(svg).toContain('border-radius: 2px; padding: 28px 44px 28px 56px')
    expect(svg).toContain("stroke='%23ffffff'")
  })

  it('keeps a selected straight line in the same export as a note', () => {
    useCanvasStore.setState({
      shapes: {
        note: {
          id: 'note',
          type: 'note',
          x: 40,
          y: 40,
          w: 180,
          h: 120,
          props: { content: 'Share me', variant: 'card', color: '#F5CA49' },
        },
        line: {
          id: 'line',
          type: 'line',
          x: 220,
          y: 90,
          w: 160,
          h: 8,
          props: {
            points: [{ x: 4, y: 4 }, { x: 156, y: 4 }],
            spline: 'line',
            color: '#2A2928',
            strokeWidth: 2,
          },
        },
      },
    })
    const svg = serializeSelectionAsSvg(['note', 'line'])
    expect(svg).toContain('Share me')
    expect(svg).toContain('stroke="#2A2928"')
    expect(svg).toMatch(/<path d="M /)
  })

  it('paints lines in zIndex order with the shapes they cross', () => {
    const note = {
      id: 'note',
      type: 'note',
      x: 40,
      y: 40,
      w: 180,
      h: 120,
      props: { content: 'Over or under', variant: 'sticky', color: '#F5CA49' },
    }
    const line = {
      id: 'line',
      type: 'line',
      x: 0,
      y: 96,
      w: 260,
      h: 8,
      props: { points: [{ x: 0, y: 4 }, { x: 260, y: 4 }], spline: 'line', color: '#E61414', strokeWidth: 2 },
    }
    const order = () => {
      const svg = serializeSelectionAsSvg(['note', 'line'])
      return { line: svg.indexOf('stroke="#E61414"'), note: svg.indexOf('Over or under') }
    }

    useCanvasStore.setState({ shapes: { note: { ...note, zIndex: 2 }, line: { ...line, zIndex: 1 } } })
    const back = order()
    expect(back.line).toBeGreaterThan(-1)
    expect(back.line).toBeLessThan(back.note)

    useCanvasStore.setState({ shapes: { note: { ...note, zIndex: 1 }, line: { ...line, zIndex: 2 } } })
    const front = order()
    expect(front.line).toBeGreaterThan(front.note)
  })

  it('exports primitive labels with the same size-aware tonal color as canvas', () => {
    useCanvasStore.setState({
      shapes: {
        'tonal-squircle': {
          id: 'tonal-squircle',
          type: 'primitive',
          x: 40,
          y: 60,
          w: 240,
          h: 160,
          props: {
            geo: 'squircle',
            fill: '#1877F2',
            stroke: 'none',
            label: 'Tonal shape',
            labelFontSize: 28,
          },
        },
      },
    })

    const expected = primitiveLabelColor('#1877F2', false, 'none', {
      fontSize: 28,
      fontWeight: 500,
    })
    const svg = serializeSelectionAsSvg(['tonal-squircle'])

    expect(svg).toContain(`font-size="28"`)
    expect(svg).toContain(`fill="${expected}"`)
    expect(svg).not.toContain('fill="rgba(255,255,255,0.92)"')
  })

  it('exports a pill with a perfect capsule radius', () => {
    useCanvasStore.setState({
      shapes: {
        'pill-1': {
          id: 'pill-1',
          type: 'primitive',
          x: 10,
          y: 20,
          w: 160,
          h: 64,
          props: { geo: 'pill', fill: '#7BB3D6', stroke: 'none' },
        },
      },
    })
    const svg = serializeSelectionAsSvg(['pill-1'])
    expect(svg).toContain('rx="32"')
    expect(svg).toContain('ry="32"')
    expect(svg).toContain('stroke="none"')
  })

  it('exports an icon primitive as Lucide paths', () => {
    useCanvasStore.setState({
      shapes: {
        'icon-1': {
          id: 'icon-1',
          type: 'primitive',
          x: 0,
          y: 0,
          w: 80,
          h: 80,
          props: { geo: 'icon', icon: 'lightbulb', fill: '#2A2928' },
        },
      },
    })
    const svg = serializeSelectionAsSvg(['icon-1'])
    expect(svg).toContain('<path')
    expect(svg).toContain('stroke="#2A2928"')
  })

  describe('XHTML foreignObject sanitization (review_layout capture)', () => {
    it('rewrites HTML void tags and entities into XML-safe markup', () => {
      const withBreaks = toXhtmlFragment('<p>line1<br>line2</p>')
      expect(withBreaks).toMatch(/<br\s*\/>/)
      expect(withBreaks).not.toMatch(/<br(?!\s*\/)/)

      expect(toXhtmlFragment('A&nbsp;B')).not.toContain('&nbsp;')
      expect(toXhtmlFragment('A & B')).toContain('&amp;')
      expect(toXhtmlFragment('<hr><p>x</p>')).toMatch(/<hr\b[^>]*\/>/)
    })

    it('serializes magazine-style rich htmlContent without XML-breaking markup', async () => {
      useCanvasStore.setState({
        shapes: {
          'layout-frame': {
            id: 'layout-frame',
            type: 'frame',
            x: 100,
            y: 100,
            w: 1200,
            h: 760,
            props: { label: 'How to Do Evals', background: '#F7F5EF' },
            meta: { source: 'layout:magazine-3col', role: 'frame' },
          },
          'layout-body': {
            id: 'layout-body',
            type: 'text',
            parentId: 'layout-frame',
            x: 140,
            y: 220,
            w: 340,
            h: 520,
            props: {
              content: 'The eval lifecycle',
              htmlContent:
                '<p><strong>The eval lifecycle</strong></p>' +
                '<p>You wouldn\'t ship code without tests, so why ship skills without evals?</p>' +
                '<p>1. Define success<br>2. Prompt set + negatives<br>3. Deterministic + LLM judge</p>' +
                '<p>Source: philschmid.de/testing-skills &amp; notes</p>' +
                '<p>Spacing&nbsp;matters</p>',
              fontSize: 14,
              fixedHeight: true,
            },
            meta: { source: 'layout:magazine-3col', role: 'body', slotId: 'body' },
          },
        },
      })

      const svg = serializeSelectionAsSvg(['layout-frame'])

      expect(svg).toContain('The eval lifecycle')
      expect(svg).toContain('Define success')
      // Strict XML loaders (browser Image() for SVG blobs) reject these.
      expect(svg).not.toMatch(/<br(?!\s*\/)/)
      expect(svg).not.toContain('&nbsp;')

      let DOMParser
      try {
        ({ DOMParser } = await import('@xmldom/xmldom'))
      } catch {
        return
      }
      const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
      expect(doc.getElementsByTagName('parsererror')).toHaveLength(0)
      expect(doc.documentElement?.nodeName?.toLowerCase()).toBe('svg')

    })
  })

  describe('mindnode shapes', () => {
    const mindnode = (id, { x = 0, y = 0, parentId = null, frameId = null, content = '', mapId = 'map-1', fill, ...meta } = {}) => ({
      id,
      type: 'mindnode',
      x,
      y,
      w: 168,
      h: 44,
      ...(frameId ? { parentId: frameId } : {}),
      props: fill ? { content, fill } : { content },
      meta: {
        mindmap: {
          mapId,
          parentId,
          order: 1000,
          pinned: false,
          author: 'human',
          ghost: false,
          collapsed: false,
          ...meta,
        },
      },
    })

    it('serializes a mindnode as a white rounded rect with its label', () => {
      useCanvasStore.setState({
        shapes: { root: mindnode('root', { x: 100, y: 100, content: 'Central idea' }) },
      })

      const svg = serializeSelectionAsSvg(['root'], { includeBackground: false })

      expect(svg).toContain('rx="10"')
      expect(svg).toContain('fill="#FFFFFF"')
      expect(svg).toContain('Central idea')
    })

    it('uses props.fill for the node background when set', () => {
      useCanvasStore.setState({
        shapes: { root: mindnode('root', { content: 'Tinted', fill: '#FFE9A8' }) },
      })

      const svg = serializeSelectionAsSvg(['root'])

      expect(svg).toContain('fill="#FFE9A8"')
      expect(svg).not.toContain('fill="#FFFFFF"')
    })

    it('draws the parent→child edge when both nodes are exported', () => {
      useCanvasStore.setState({
        shapes: {
          root: mindnode('root', { x: 0, y: 0, content: 'Root' }),
          child: mindnode('child', { x: 260, y: 80, parentId: 'root', content: 'Child' }),
        },
      })

      const svg = serializeSelectionAsSvg(['root', 'child'], { includeBackground: false })

      expect(svg).toContain('stroke="rgba(0,0,0,0.24)"')
      // Cubic bezier from the root's right-middle to the child's left-middle
      // (page coords — the edge group carries the export-offset translate).
      expect(svg).toContain('M 168 22 C')
      expect(svg).toContain('Root')
      expect(svg).toContain('Child')
    })

    it('follows the map grow direction, matching the canvas curve', () => {
      useCanvasStore.setState({
        shapes: {
          root: mindnode('root', { x: 0, y: 300, content: 'Root', direction: 'up' }),
          child: mindnode('child', { x: 200, y: 160, parentId: 'root', content: 'Child' }),
        },
      })

      const svg = serializeSelectionAsSvg(['root', 'child'], { includeBackground: false })

      // Roots: leaves the root's top-middle, enters the child's bottom-middle.
      expect(svg).toContain('M 84 300 C')
      expect(svg).toContain('284 204"')
    })

    it('omits the edge when the parent is not in the export set', () => {
      useCanvasStore.setState({
        shapes: {
          root: mindnode('root', { x: 0, y: 0, content: 'Root' }),
          child: mindnode('child', { x: 260, y: 80, parentId: 'root', content: 'Child' }),
        },
      })

      const svg = serializeSelectionAsSvg(['child'], { includeBackground: false })

      expect(svg).toContain('Child')
      expect(svg).not.toContain('stroke="rgba(0,0,0,0.24)"')
    })

    it('skips nodes and edges hidden under a collapsed ancestor', () => {
      useCanvasStore.setState({
        shapes: {
          root: mindnode('root', { x: 0, y: 0, content: 'Root', collapsed: true }),
          child: mindnode('child', { x: 260, y: 80, parentId: 'root', content: 'Hidden child' }),
        },
      })

      const svg = serializeSelectionAsSvg(['root', 'child'], { includeBackground: false })

      expect(svg).toContain('Root')
      expect(svg).not.toContain('Hidden child')
      expect(svg).not.toContain('stroke="rgba(0,0,0,0.24)"')
    })

    it('renders mind edges above arrows, matching the live layer order', () => {
      useCanvasStore.setState({
        shapes: {
          root: mindnode('root', { x: 0, y: 0, content: 'Root' }),
          child: mindnode('child', { x: 260, y: 80, parentId: 'root', content: 'Child' }),
          a1: {
            id: 'a1',
            type: 'arrow',
            x: 0,
            y: 200,
            w: 100,
            h: 1,
            props: { startX: 0, startY: 0, endX: 100, endY: 0, color: '#FF0000' },
          },
        },
      })

      const svg = serializeSelectionAsSvg(['root', 'child', 'a1'], { includeBackground: false })

      const arrowIdx = svg.indexOf('stroke="#FF0000"')
      const edgeIdx = svg.indexOf('stroke="rgba(0,0,0,0.24)"')
      expect(arrowIdx).toBeGreaterThan(-1)
      expect(edgeIdx).toBeGreaterThan(arrowIdx)
    })

    it('draws arrows contained in an exported frame above the frame fill', () => {
      useCanvasStore.setState({
        shapes: {
          f1: {
            id: 'f1',
            type: 'frame',
            x: 0,
            y: 0,
            w: 600,
            h: 300,
            props: { label: 'Frame', background: '#FFFFFF' },
          },
          n1: {
            id: 'n1',
            type: 'note',
            parentId: 'f1',
            x: 40,
            y: 80,
            w: 80,
            h: 60,
            props: { content: 'A' },
          },
          n2: {
            id: 'n2',
            type: 'note',
            parentId: 'f1',
            x: 320,
            y: 80,
            w: 80,
            h: 60,
            props: { content: 'B' },
          },
          a1: {
            id: 'a1',
            type: 'arrow',
            parentId: 'f1',
            x: 40,
            y: 80,
            w: 360,
            h: 60,
            props: {
              startBinding: { shapeId: 'n1' },
              endBinding: { shapeId: 'n2' },
              color: '#112233',
            },
          },
        },
      })

      const svg = serializeSelectionAsSvg(['f1'], { includeBackground: false })
      const fillIdx = svg.indexOf('fill="#FFFFFF"')
      const clipIdx = svg.indexOf('frame-clip-f1')
      const arrowIdx = svg.indexOf('stroke="#112233"')
      expect(arrowIdx).toBeGreaterThan(-1)
      expect(arrowIdx).toBeGreaterThan(clipIdx)
      expect(arrowIdx).toBeGreaterThan(fillIdx)
    })

    it('draws edges for nodes contained in an exported frame, inside the frame clip', () => {
      useCanvasStore.setState({
        shapes: {
          f1: {
            id: 'f1',
            type: 'frame',
            x: 0,
            y: 0,
            w: 600,
            h: 300,
            props: { label: 'Map frame', background: '#F7F5EF' },
          },
          root: mindnode('root', { x: 40, y: 40, frameId: 'f1', content: 'Framed root' }),
          child: mindnode('child', { x: 300, y: 120, frameId: 'f1', parentId: 'root', content: 'Framed child' }),
        },
      })

      const svg = serializeSelectionAsSvg(['f1'], { includeBackground: false })

      const edgeMatches = svg.match(/stroke="rgba\(0,0,0,0\.24\)"/g) ?? []
      expect(edgeMatches).toHaveLength(1)
      // Above the frame background, i.e. emitted after the frame's clip opens.
      expect(svg.indexOf('stroke="rgba(0,0,0,0.24)"')).toBeGreaterThan(svg.indexOf('frame-clip-f1'))
      expect(svg).toContain('Framed root')
      expect(svg).toContain('Framed child')
    })

    it('draws a frame-crossing edge exactly once, at the top level', () => {
      useCanvasStore.setState({
        shapes: {
          f1: {
            id: 'f1',
            type: 'frame',
            x: 200,
            y: 0,
            w: 600,
            h: 300,
            props: { label: 'Frame', background: '#FFFFFF' },
          },
          root: mindnode('root', { x: -220, y: 100, content: 'Outside root' }),
          child: mindnode('child', { x: 260, y: 100, frameId: 'f1', parentId: 'root', content: 'Inside child' }),
        },
      })

      const svg = serializeSelectionAsSvg(['f1', 'root'], { includeBackground: false })

      const edgeMatches = svg.match(/stroke="rgba\(0,0,0,0\.24\)"/g) ?? []
      expect(edgeMatches).toHaveLength(1)
      expect(svg).toContain('Outside root')
      expect(svg).toContain('Inside child')
    })

    it('embeds computed last-known-good SVG as an image', () => {
      useCanvasStore.setState({
        shapes: {
          'computed-1': {
            id: 'computed-1',
            type: 'computed',
            x: 10,
            y: 20,
            w: 200,
            h: 100,
            props: {
              lastGoodOutput: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
            },
          },
        },
      })

      const svg = serializeSelectionAsSvg(['computed-1'], { includeBackground: false })
      expect(svg).toContain('data:image/svg+xml')
      expect(svg).toContain('<image')
    })

    it('draws asked-for Em nodes plain and keeps the dashed look for ghosts', () => {
      useCanvasStore.setState({
        shapes: {
          root: mindnode('root', { x: 0, y: 0, content: 'Root' }),
          child: mindnode('child', { x: 260, y: 80, parentId: 'root', content: 'Asked for', author: 'muse' }),
        },
      })
      const plain = serializeSelectionAsSvg(['root', 'child'], { includeBackground: false })
      expect(plain).not.toContain('stroke="#B39ED6"')

      useCanvasStore.setState({
        shapes: {
          root: mindnode('root', { x: 0, y: 0, content: 'Root' }),
          child: mindnode('child', { x: 260, y: 80, parentId: 'root', content: 'Suggested', author: 'muse', ghost: true }),
        },
      })
      const ghost = serializeSelectionAsSvg(['root', 'child'], { includeBackground: false })
      expect(ghost).toContain('fill="#FBF9FE"')
      expect(ghost).toContain('stroke="#B39ED6"')
    })
  })
})

describe('copy as SVG for a single computed shape', () => {
  const ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 24 24"><path d="M2 12h20"/></svg>'
  const computed = (id, props, extra = {}) => ({
    id, type: 'computed', x: 40, y: 60, w: 80, h: 80, props: { renderer: 'svg', ...props }, ...extra,
  })

  beforeEach(() => {
    useCanvasStore.setState({ shapes: {}, selectedIds: new Set() })
  })

  it('returns the vector itself, with no image wrapper, backdrop or padding', () => {
    useCanvasStore.setState({ shapes: { icon: computed('icon', { lastGoodOutput: ICON }) } })
    const svg = serializeSelectionForSvgExport(new Set(['icon']))
    expect(svg).toBe('<svg width="80" height="80" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M2 12h20"/></svg>')
    expect(svg).not.toContain('<image')
    expect(svg).not.toContain('data:image/svg+xml')
    expect(svg).not.toContain('fill="white"')
  })

  it('lands at the resized shape size and keeps the drawn viewBox', () => {
    const svg = extractStandaloneComputedSvg(computed('icon', { lastGoodOutput: ICON }, { w: 240.5, h: 120 }))
    expect(svg).toMatch(/^<svg width="240.5" height="120" /)
    expect(svg).toContain('viewBox="0 0 24 24"')
    expect(svg.match(/\swidth=/g)).toHaveLength(1)
  })

  it('adds a viewBox from the natural size so a resize scales instead of crops', () => {
    const svg = extractStandaloneComputedSvg(computed('icon', {
      lastGoodOutput: '<svg width="40" height="20"><rect width="40" height="20"/></svg>',
    }, { w: 80, h: 40 }))
    expect(svg).toBe('<svg width="80" height="40" viewBox="0 0 40 20" xmlns="http://www.w3.org/2000/svg"><rect width="40" height="20"/></svg>')
  })

  it('replaces Mermaid\'s width="100%" and max-width cap with the shape size', () => {
    const svg = extractStandaloneComputedSvg(computed('flow', {
      renderer: 'mermaid',
      lastGoodOutput: '<svg id="a6mmd" width="100%" xmlns="http://www.w3.org/2000/svg" style="max-width: 305.5px; background: white" viewBox="-8 -8 305.5 490"><g/></svg>',
    }, { w: 306, h: 490 }))
    expect(svg).toMatch(/^<svg width="306" height="490" id="a6mmd"/)
    expect(svg).not.toContain('100%')
    expect(svg).not.toContain('max-width')
    expect(svg).toContain('style="background: white"')
    expect(svg).toContain('viewBox="-8 -8 305.5 490"')
  })

  it('grows a rotated export to the rotated bounding box so no corner is clipped', () => {
    const svg = extractStandaloneComputedSvg(computed('icon', { lastGoodOutput: ICON }, { rotation: 45 }))
    // 80×80 turned 45° fills 80·√2 ≈ 113.137 on each side.
    expect(svg).toBe([
      '<svg xmlns="http://www.w3.org/2000/svg" width="113.137" height="113.137" viewBox="0 0 113.137 113.137">',
      '<g transform="rotate(45, 56.569, 56.569)">',
      '<svg x="16.569" y="16.569" width="80" height="80" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M2 12h20"/></svg>',
      '</g></svg>',
    ].join(''))
  })

  it('swaps the sides of a quarter-turned wide shape and keeps it centred', () => {
    const svg = extractStandaloneComputedSvg(computed('wide', { lastGoodOutput: ICON }, { w: 200, h: 100, rotation: 90 }))
    expect(svg).toMatch(/^<svg xmlns="[^"]+" width="100" height="200" viewBox="0 0 100 200"><g transform="rotate\(90, 50, 100\)"><svg x="-50" y="50" width="200" height="100" /)
    expect(svg.endsWith('</svg></g></svg>')).toBe(true)
  })

  it('re-sanitizes stored output before it leaves the canvas', () => {
    const svg = extractStandaloneComputedSvg(computed('icon', {
      lastGoodOutput: '<svg viewBox="0 0 4 4" onload="x()"><script>x()</script><rect/></svg>',
    }))
    expect(svg).not.toMatch(/script|onload/)
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"')
  })

  it('falls back to the multi-shape export for unusable output or other selections', () => {
    useCanvasStore.setState({
      shapes: {
        empty: computed('empty', { lastGoodOutput: '' }),
        icon: computed('icon', { lastGoodOutput: ICON }),
        other: computed('other', { lastGoodOutput: ICON }, { x: 300 }),
      },
    })
    expect(extractStandaloneComputedSvg({ type: 'note', w: 10, h: 10, props: {} })).toBe('')
    expect(serializeSelectionForSvgExport(['empty'])).toContain('fill="#FFFEF9"')
    const pair = serializeSelectionForSvgExport(['icon', 'other'])
    expect(pair).toBe(serializeSelectionAsSvg(['icon', 'other']))
    expect(pair).toContain('<image')
  })
})
