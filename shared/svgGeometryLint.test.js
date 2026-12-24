import { describe, expect, it } from 'vitest'
import { SVG_GEOMETRY_RULES, lintSvgGeometry } from './svgGeometryLint.js'
import { arcToCubics, parseTransform, readPath, readSvgGeometry } from './svgGeometry.js'
import { buildEditResult, editResultLines, findSvgEditProblems } from '../server/agent-v2/scene/editResult.js'

const svg = (body, attrs = 'viewBox="0 0 480 300"') => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`
const rulesOf = result => result.checks.map(check => check.rule)
const only = (markup, rule) => lintSvgGeometry(markup, { rules: [rule] }).checks

// A heavy capital A as one polygon: outer legs, and the inner counter's two diagonals.
const LETTER_A = '<polygon id="A" points="100,260 200,40 300,260 250,260 200,150 150,260" fill="#111"/>'
// The right inner diagonal runs (250,260)→(200,150): x = 200 + (y − 150) × 50/110.
const onRightDiagonal = y => 200 + ((y - 150) * 50) / 110
const onLeftDiagonal = y => 200 - ((y - 150) * 50) / 110

describe('readSvgGeometry', () => {
  it('reads relative, smooth and shorthand path steps as absolute segments', () => {
    const [sub] = readPath('M10 10 h20 v10 l-5 5 c0 5 5 5 5 10 s5 5 10 0 q5 -5 10 0 t10 0 z')
    expect(sub.closed).toBe(true)
    expect(sub.segs.map(seg => seg.b)).toEqual([[30, 10], [30, 20], [25, 25], [30, 35], [40, 35], [50, 35], [60, 35]])
    // S mirrors the handle before it: (30,35) + ((30,35) − (30,30)).
    expect(sub.segs[4].c1).toEqual([30, 40])
  })

  it('splits arc flags written with no gap', () => {
    const spaced = readPath('M1 5 a4 4 0 1 0 8 0')
    const packed = readPath('M1 5a4 4 0 108 0')
    expect(packed).toEqual(spaced)
  })

  it('turns a half-circle arc into cubics that end on the given point and pass the far side', () => {
    const segs = arcToCubics([0, 0], 10, 10, 0, 0, 1, [20, 0])
    expect(segs).toHaveLength(2)
    expect(segs[1].b).toEqual([20, 0])
    expect(segs[0].b[0]).toBeCloseTo(10, 6)
    expect(Math.abs(segs[0].b[1])).toBeCloseTo(10, 6)
  })

  it('applies nested transforms and scales the stroke width with them', () => {
    const geometry = readSvgGeometry(svg('<g transform="translate(10 20) scale(2)" stroke="#111" stroke-width="1.5" fill="none"><line x1="1" y1="1" x2="5" y2="1"/></g>'))
    const [line] = geometry.elements
    expect(line.subpaths[0].segs[0]).toEqual({ a: [12, 22], b: [20, 22] })
    expect(line.strokeWidth).toBe(3)
    expect(parseTransform('rotate(90)').slice(0, 4).map(v => Math.round(v))).toEqual([0, 1, -1, 0])
  })

  it('takes paint from attributes, style, class rules and the parent, and skips defs and hidden parts', () => {
    const geometry = readSvgGeometry(svg(`
      <style>.ink { stroke: #111; fill: none }</style>
      <defs><path id="ghost" d="M0 0 L9 9"/></defs>
      <g fill="none"><rect id="plain" width="10" height="10"/><rect id="styled" width="10" height="10" style="fill:#fff"/></g>
      <circle id="classed" class="ink" cx="5" cy="5" r="4"/>
      <path id="off" d="M0 0 L9 9" display="none"/>`))
    const byName = Object.fromEntries(geometry.elements.map(el => [el.name, el]))
    expect(Object.keys(byName)).toEqual(['rect#plain', 'rect#styled', 'circle#classed'])
    expect(byName['rect#plain'].filled).toBe(false)
    expect(byName['rect#styled'].filled).toBe(true)
    expect(byName['circle#classed']).toMatchObject({ filled: false, stroked: true, round: true, centre: [5, 5] })
  })

  it('reads the markup inside a code fence and returns null when there is no svg', () => {
    expect(readSvgGeometry('```svg\n<svg viewBox="0 0 4 4"><path d="M0 0 L4 4"/></svg>\n```').elements).toHaveLength(1)
    expect(readSvgGeometry('<div>no</div>')).toBeNull()
  })
})

describe('lintSvgGeometry', () => {
  it('returns findings in the documented rule order and says why nothing was judged', () => {
    expect(SVG_GEOMETRY_RULES).toEqual(['passThrough', 'pokesIn', 'offEdge', 'looseEnd', 'nearMiss', 'nearTouch', 'nearClosed', 'kink', 'offAxis', 'strokeWeights'])
    expect(lintSvgGeometry('nothing here')).toMatchObject({ checks: [], skipped: 'no <svg> element' })
    expect(lintSvgGeometry(svg(''))).toMatchObject({ checks: [], skipped: 'nothing drawn' })
  })

  it('passes a clean letterform', () => {
    expect(lintSvgGeometry(svg(LETTER_A)).checks).toEqual([])
  })

  describe('offEdge', () => {
    it('names a crossbar corner that misses the stem it should sit on, with the point to move it to', () => {
      const bar = `<polygon id="bar" points="${onLeftDiagonal(220)},220 233,220 ${onRightDiagonal(240)},240 ${onLeftDiagonal(240)},240" fill="#e55"/>`
      const checks = only(svg(LETTER_A + bar), 'offEdge')
      expect(checks).toHaveLength(1)
      expect(checks[0].message).toBe('polygon#bar corner (233, 220) is 1.08 off the edge of polygon#A from (250, 260) to (200, 150): move it onto that edge at (232.021, 220.445)')
    })

    it('passes a crossbar whose corners are computed onto the diagonals', () => {
      const bar = `<polygon id="bar" points="${onLeftDiagonal(220)},220 ${onRightDiagonal(220)},220 ${onRightDiagonal(240)},240 ${onLeftDiagonal(240)},240" fill="#e55"/>`
      expect(lintSvgGeometry(svg(LETTER_A + bar)).checks).toEqual([])
    })

    it('is cleared by a fix typed from its own numbers', () => {
      // The linocut run: the suggested point was rounded, so pasting it in was still "off".
      const edge = '<path id="ear" d="M760 145 L765 200 L700 200 Z" fill="none" stroke="#111"/>'
      const head = x => `<path id="head" d="M790 150 L${x} 175.205 L790 190" fill="none" stroke="#111"/>`
      const [first] = only(svg(edge + head(765), 'viewBox="0 0 900 400"'), 'offEdge')
      const suggested = /move it onto that edge at \(([\d.]+), ([\d.]+)\)/.exec(first.message)
      expect(only(svg(edge + head(suggested[1]), 'viewBox="0 0 900 400"'), 'offEdge')).toEqual([])
    })

    it('leaves a corner tucked under a shape that hides it, and names one that pokes over', () => {
      const body = '<polygon id="body" points="100,100 300,100 300,200 100,200" fill="#111"/>'
      const ear = fill => `<polygon id="ear" points="150,101 180,40 210,101" fill="${fill}"/>`
      // Same flat colour, corner 1 inside the body: no pixel changes.
      expect(only(svg(ear('#111') + body), 'offEdge')).toEqual([])
      // Another colour painted over the body: its corners poke 1 past the edge.
      expect(only(svg(body + ear('#e55')), 'offEdge')).toHaveLength(2)
    })

    it('leaves a corner that is clearly inside or clearly away alone', () => {
      const bar = '<polygon id="bar" points="170,220 222,220 222,240 170,240" fill="#e55"/>'
      expect(only(svg(LETTER_A + bar), 'offEdge')).toEqual([])
    })
  })

  describe('nearMiss', () => {
    it('names two points of different shapes that almost meet', () => {
      const checks = only(svg('<path id="a" d="M10 10 L100 100" stroke="#111"/><path id="b" d="M100.8 100.5 L200 40" stroke="#111"/>'), 'nearMiss')
      expect(checks).toHaveLength(1)
      expect(checks[0].message).toBe('path#a point (100, 100) and path#b point (100.8, 100.5) are 0.94 apart: make them one point')
    })

    it('names two circles that are almost concentric', () => {
      const checks = only(svg('<circle cx="100" cy="100" r="40" fill="none" stroke="#111"/><circle cx="100.6" cy="100" r="20" fill="none" stroke="#111"/>'), 'nearMiss')
      expect(checks[0].message).toBe('circle 1 centre (100, 100) and circle 2 centre (100.6, 100) are 0.6 apart: make them one point')
    })

    it('does not pair a stroke end with a circle centre it happens to stop near', () => {
      expect(only(svg('<circle cx="100" cy="100" r="40" fill="none" stroke="#111"/><path d="M80 100 L99 100" stroke="#111"/>'), 'nearMiss')).toEqual([])
    })

    it('passes points that are the same, and points of one path', () => {
      expect(only(svg('<path d="M10 10 L100 100" stroke="#111"/><path d="M100 100 L200 40" stroke="#111"/>'), 'nearMiss')).toEqual([])
      expect(only(svg('<path d="M10 10 L10.5 10.5 L11 10" stroke="#111"/>'), 'nearMiss')).toEqual([])
    })

    it('judges a small icon on its own scale', () => {
      const icon = body => svg(body, 'viewBox="0 0 24 24"')
      expect(only(icon('<path d="M4 4 L12 12"/><path d="M12.05 12 L20 4"/>'), 'nearMiss')).toHaveLength(1)
      expect(only(icon('<path d="M4 4 L12 12"/><path d="M12.5 12 L20 4"/>'), 'nearMiss')).toEqual([])
    })
  })

  describe('nearTouch', () => {
    const scene = body => svg(body, 'viewBox="0 0 400 400"')
    const hill = '<path id="hill" d="M0 400 C100 250 300 250 400 400 Z" fill="#3A7D5C"/>'
    const tail = y => `<polygon id="tail" points="180,${y - 60} 220,${y - 60} 200,${y}" fill="#111"/>`

    it('names two shapes that leave a sliver between them, curves included', () => {
      // The hill's crest is at y = 287.5; the tail's tip stops 2 above it.
      const checks = only(scene(hill + tail(285.5)), 'nearTouch')
      expect(checks).toHaveLength(1)
      expect(checks[0].message).toMatch(/^path#hill and polygon#tail are 2 apart near \(200, 28[57](\.5)?\): let them touch or overlap, or give them a gap that reads as one$/)
    })

    it('passes a clear gap, a touch, an overlap, and one shape inside another', () => {
      expect(only(scene(hill + tail(260)), 'nearTouch')).toEqual([])
      expect(only(scene(hill + tail(287.5)), 'nearTouch')).toEqual([])
      expect(only(scene(hill + tail(310)), 'nearTouch')).toEqual([])
      expect(only(scene('<circle cx="200" cy="200" r="100" fill="#111"/><circle cx="200" cy="200" r="98.5" fill="#eee"/>'), 'nearTouch')).toEqual([])
    })

    it('passes an even seam drawn on purpose: bars side by side, slices of a ring', () => {
      expect(only(scene('<rect x="100" y="100" width="20" height="200" fill="#111"/><rect x="122" y="150" width="20" height="150" fill="#888"/>'), 'nearTouch')).toEqual([])
      const slice = (from, to) => {
        const p = (r, deg) => `${200 + r * Math.cos((deg * Math.PI) / 180)} ${200 + r * Math.sin((deg * Math.PI) / 180)}`
        return `<path d="M${p(60, from)} A60 60 0 0 1 ${p(60, to)} L${p(30, to)} A30 30 0 0 0 ${p(30, from)} Z" fill="#111"/>`
      }
      expect(only(scene(slice(2, 118) + slice(122, 238) + slice(242, 358)), 'nearTouch')).toEqual([])
    })

    it('leaves outlines and strokes to the other rules', () => {
      expect(only(scene(`${hill}<path d="M180 225 L220 225 L200 285.5 Z" fill="none" stroke="#111"/>`), 'nearTouch')).toEqual([])
    })
  })

  it('nearClosed: names a path that stops a hair short of its start', () => {
    const checks = only(svg('<path d="M50 200 L120 200 L120 250 L50.8 250 L50.6 200.9" fill="none" stroke="#111"/>'), 'nearClosed')
    expect(checks.map(c => c.message)).toEqual(['path 1 (starts (50, 200)) ends at (50.6, 200.9), 1.08 short of its start: end it on the start point and close it with Z'])
    expect(only(svg('<path d="M50 200 L120 200 L120 250 Z"/>'), 'nearClosed')).toEqual([])
  })

  describe('kink', () => {
    it('names a curve join that is almost smooth', () => {
      const checks = only(svg('<path d="M100 100 C150 50 200 50 250 100 C300 156 350 150 400 100" fill="none" stroke="#111"/>'), 'kink')
      expect(checks).toHaveLength(1)
      expect(checks[0].message).toMatch(/^path 1 \(starts \(100, 100\)\) turns 3\.24° at \(250, 100\) where the curve should run smooth/)
    })

    it('names a soft corner between two curves, however many there are', () => {
      // The blob run: every arc met its neck at 22°, and the first checker passed it.
      const lobes = Array.from({ length: 14 }, (_, i) => `M${20 + i * 30} 100 C${25 + i * 30} 80 ${35 + i * 30} 80 ${40 + i * 30} 100 C${37 + i * 30} 120 ${23 + i * 30} 120 ${20 + i * 30} 100 Z`).join(' ')
      const checks = only(svg(`<path d="M100 100 C150 50 200 50 250 100 C290 120 350 150 400 100" fill="none" stroke="#111"/>`), 'kink')
      expect(checks[0].message).toMatch(/turns 18\.43° at \(250, 100\)/)
      expect(lintSvgGeometry(svg(`<path d="${lobes}"/>`), { rules: ['kink'] }).metrics.kink).toBeGreaterThan(12)
      expect(only(svg(`<path d="${lobes}"/>`), 'kink').length).toBeGreaterThan(0)
    })

    it('passes a smooth join, a real corner, and a circle', () => {
      expect(only(svg('<path d="M100 100 C150 50 200 50 250 100 S350 150 400 100" fill="none" stroke="#111"/>'), 'kink')).toEqual([])
      expect(only(svg('<path d="M100 100 C150 50 200 50 250 100 L250 200" fill="none" stroke="#111"/>'), 'kink')).toEqual([])
      expect(only(svg('<circle cx="100" cy="100" r="60"/><path d="M40 200 a60 60 0 1 0 120 0 a60 60 0 1 0 -120 0"/>'), 'kink')).toEqual([])
    })
  })

  it('offAxis: names a line a fraction of a degree off level, and passes a real slope', () => {
    const checks = only(svg('<line x1="20" y1="100" x2="300" y2="101" stroke="#111"/><line x1="20" y1="150" x2="300" y2="150" stroke="#111"/><line x1="20" y1="200" x2="300" y2="230" stroke="#111"/>'), 'offAxis')
    expect(checks.map(c => c.message)).toEqual(['line 1 from (20, 100) to (300, 101) is 0.2° off level: give both ends the same y'])
  })

  it('strokeWeights: names two widths that are almost the same, and passes a clear step', () => {
    const lines = (a, b) => svg(`<line x1="0" y1="10" x2="90" y2="10" stroke="#111" stroke-width="${a}"/><line x1="0" y1="30" x2="90" y2="30" stroke="#111" stroke-width="${b}"/>`)
    expect(only(lines(1.5, 1.6), 'strokeWeights').map(c => c.message)).toEqual(['stroke widths 1.5 and 1.6 are almost the same: use one'])
    expect(only(lines(0.75, 1.5), 'strokeWeights')).toEqual([])
  })

  describe('passThrough', () => {
    const scene = body => svg(body, 'viewBox="0 0 800 500" fill="none" stroke="#111" stroke-width="3"')
    const wheel = '<circle id="wheel" cx="500" cy="300" r="80"/>'

    it('names a line that runs through an outline shape and shows inside it', () => {
      const checks = only(scene(`${wheel}<line id="table" x1="100" y1="340" x2="700" y2="340"/>`), 'passThrough')
      expect(checks).toHaveLength(1)
      expect(checks[0].message).toBe('line#table runs through circle#wheel (crosses its outline at (568.904, 340) and (431.096, 340)) and shows inside it: end the line at the outline, or give circle#wheel a fill and draw it after the line')
    })

    it('passes a spoke that ends on the rim, a line that ends inside, and a filled shape', () => {
      expect(only(scene(`${wheel}<line x1="500" y1="220" x2="500" y2="380"/>`), 'passThrough')).toEqual([])
      expect(only(scene(`${wheel}<line x1="100" y1="300" x2="500" y2="300"/>`), 'passThrough')).toEqual([])
      expect(only(scene('<circle cx="500" cy="300" r="80" fill="#FDFCFB"/><line x1="100" y1="340" x2="700" y2="340"/>'), 'passThrough')).toEqual([])
    })

    it('passes a line hidden by a paper-filled shape drawn over it', () => {
      const cover = '<circle cx="500" cy="300" r="80" fill="#FDFCFB" stroke="none"/>'
      expect(only(scene(`<line id="table" x1="100" y1="340" x2="700" y2="340"/>${cover}${wheel}`), 'passThrough')).toEqual([])
    })

    it('passes two outline rings that overlap on purpose', () => {
      expect(only(scene('<circle cx="300" cy="250" r="100"/><circle cx="420" cy="250" r="100"/>'), 'passThrough')).toEqual([])
    })
  })

  describe('deliberate repeats are not slips', () => {
    // Sixty thin bars under a bell curve, standing on one baseline.
    const bars = Array.from({ length: 60 }, (_, i) => {
      const x = 50 + i * 10
      return `<line x1="${x}" y1="400" x2="${x}" y2="${400 - 200 * Math.exp(-((i - 30) ** 2) / 200)}"/>`
    }).join('')

    it('passes a bar chart drawn from numbers', () => {
      const chart = svg(`<line x1="20" y1="400" x2="680" y2="400"/>${bars}`, 'viewBox="0 0 700 450" stroke="#888" fill="none"')
      expect(lintSvgGeometry(chart).checks).toEqual([])
    })

    it('stays quiet about a rule that fires past the rhythm limit, and counts it', () => {
      const hatch = Array.from({ length: 20 }, (_, i) => `<line x1="${20 + i * 20}" y1="20" x2="${20.9 + i * 20}" y2="200"/>`).join('')
      const result = lintSvgGeometry(svg(hatch, 'viewBox="0 0 480 300" stroke="#111"'))
      expect(result.metrics.offAxis).toBe(20)
      expect(rulesOf(result)).not.toContain('offAxis')
    })

    it('does not judge a traced picture with thousands of points', () => {
      const scribble = `<path d="M0 0 ${Array.from({ length: 1600 }, (_, i) => `L${i % 480} ${(i * 7) % 300}`).join(' ')}"/>`
      expect(lintSvgGeometry(svg(scribble))).toMatchObject({ checks: [], skipped: 'too many points to judge as construction' })
    })
  })
})

describe('an edit that writes an SVG graphic reports its geometry slips', () => {
  const item = source => ({ id: 'mark', type: 'computed', x: 0, y: 0, w: 480, h: 300, props: { renderer: 'svg', source } })
  const bar = x => `<polygon id="bar" points="${onLeftDiagonal(220)},220 ${x},220 ${onRightDiagonal(240)},240 ${onLeftDiagonal(240)},240" fill="#e55"/>`
  const off = svg(LETTER_A + bar(233))
  const clean = svg(LETTER_A + bar(onRightDiagonal(220)))

  it('on create, as a problem line Em reads', () => {
    const result = buildEditResult({ before: {}, after: { mark: item(off) }, receipt: { createdIds: ['mark'] } })
    expect(result.problems).toEqual([{
      rule: 'svg.offEdge',
      ids: ['mark'],
      message: 'svg mark: polygon#bar corner (233, 220) is 1.08 off the edge of polygon#A from (250, 260) to (200, 150): move it onto that edge at (232.021, 220.445)',
    }])
    expect(editResultLines(result)).toContain('problem svg mark: polygon#bar corner (233, 220) is 1.08 off the edge of polygon#A from (250, 260) to (200, 150): move it onto that edge at (232.021, 220.445)')
  })

  it('on a source update, and not once the source is fixed', () => {
    expect(findSvgEditProblems({ mark: item(clean) }, { mark: item(off) }, ['mark'])).toHaveLength(1)
    expect(findSvgEditProblems({ mark: item(off) }, { mark: item(clean) }, ['mark'])).toEqual([])
  })

  it('not when the edit only moved the graphic, and not for a Mermaid diagram', () => {
    expect(findSvgEditProblems({ mark: item(off) }, { mark: { ...item(off), x: 300 } }, ['mark'])).toEqual([])
    const mermaid = { id: 'flow', type: 'computed', props: { renderer: 'mermaid', source: 'flowchart LR\n A --> B' } }
    expect(findSvgEditProblems({}, { flow: mermaid }, ['flow'])).toEqual([])
  })

  it('caps the findings from one graphic and says how many more there are', () => {
    const misses = Array.from({ length: 11 }, (_, i) => `<path d="M${10 + i * 40} 10 L${30 + i * 40} 100"/><path d="M${30.8 + i * 40} 100.5 L${36 + i * 40} 200"/>`).join('')
    const problems = findSvgEditProblems({}, { mark: item(svg(misses, 'viewBox="0 0 480 300" stroke="#111" fill="none"')) }, ['mark'])
    expect(problems).toHaveLength(10)
    expect(problems[9].message).toMatch(/\(\+1 more like these\)$/)
  })
})

describe('lines that meet, and what is in front', () => {
  const svg = body => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">${body}</svg>`
  const pen = 'fill="none" stroke="#111" stroke-width="4" stroke-linecap="round"'
  const rulesIn = body => lintSvgGeometry(svg(body)).checks.map(check => check.rule)

  it('names a line end that stops on the edge of the line it meets, not on its middle', () => {
    const { checks } = lintSvgGeometry(svg(`<path id="top" d="M20 50 L180 50" ${pen}/><path id="post" d="M100 52.5 L100 150" ${pen}/>`))
    expect(checks.map(check => check.rule)).toEqual(['looseEnd'])
    expect(checks[0].message).toContain('path#post ends at (100, 52.5), 2.5 off the middle of path#top')
    expect(checks[0].message).toContain('at (100, 50)')
  })

  it('names a line that overshoots the line it meets', () => {
    expect(rulesIn(`<path id="top" d="M20 50 L180 50" ${pen}/><path id="post" d="M100 47.5 L100 150" ${pen}/>`)).toEqual(['looseEnd'])
  })

  it('is quiet when the end sits on the middle, and when the lines are far apart', () => {
    expect(rulesIn(`<path id="top" d="M20 50 L180 50" ${pen}/><path id="post" d="M100 50 L100 150" ${pen}/>`)).toEqual([])
    expect(rulesIn(`<path id="top" d="M20 50 L180 50" ${pen}/><path id="post" d="M100 70 L100 150" ${pen}/>`)).toEqual([])
  })

  it('names a line from behind that breaks into a filled shape painted before it', () => {
    const paper = '<path id="paper" d="M20 100 L180 100 L180 190 L20 190 Z" fill="#ddd"/>'
    const rim = `<path id="rim" d="M60 60 L60 112" ${pen}/>`
    const { checks } = lintSvgGeometry(svg(`${paper}${rim}`))
    expect(checks.map(check => check.rule)).toEqual(['pokesIn'])
    expect(checks[0].message).toContain('path#rim crosses into path#paper and stops 12 inside it')
    // Painted first, the paper hides it: nothing to say.
    expect(rulesIn(`${rim}${paper}`)).toEqual([])
  })

  it('leaves alone a line drawn on a shape, and one that runs well into it', () => {
    const paper = '<path id="paper" d="M20 100 L180 100 L180 190 L20 190 Z" fill="#ddd"/>'
    expect(rulesIn(`${paper}<path id="row" d="M40 120 L160 120" ${pen}/>`)).toEqual([])
    expect(rulesIn(`${paper}<path id="stem" d="M60 60 L60 170" ${pen}/>`)).toEqual([])
  })
})
