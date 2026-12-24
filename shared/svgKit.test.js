import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import {
  FACES, INK, PAPER, Shape, angleOf, arc, averageTwins, bar, blob, circle, crossings, donut, dots, fitCircle, gridBlob, merge, nearest, polyline, circlesMeet, dist, drawing, exclude, foot, intersect, lerp, line, meet,
  meetCircle, mirrorX, outline, parallel, polar, polygon, rect, reflect, ring, ringSlice, rotate, rounded, sector, smooth,
  cylinder, disc, fit, fromPath, hatch, lettering, linear, lines, offset, radial, vanishing, subtract, symmetric, taper, union,
} from './svgKit.js'
import { fingerprint, kitValues, readProgram, setKitValue, withProgram, withoutProgram } from './svgKitProgram.js'
import { lintSvgGeometry } from './svgGeometryLint.js'
import { flattenSeg, readSvgGeometry } from './svgGeometry.js'
import { newShell } from '../src/runtime/canvas-bash.js'
import { CURVE_FIT_FILE, POLYBOOL_FILE, SVG_KIT_FILE, curveFitSource, computedSourceFiles, kitFontFiles, kitProgramFile, polyBoolSource, runKitProgram, svgKitSource } from '../src/runtime/canvas-bash-script.js'
import { renderSvgSource } from '../src/canvas-engine/computed/rendererRegistry.js'

const near = (a, b) => { expect(a[0]).toBeCloseTo(b[0], 6); expect(a[1]).toBeCloseTo(b[1], 6) }
const checksOf = markup => lintSvgGeometry(markup).checks.map(check => check.message)

describe('points and lines', () => {
  it('puts a point exactly on a line, and finds where two lines cross', () => {
    const stem = line([150, 260], [200, 150])
    near(stem.pointAtY(205), [175, 205])
    near(stem.pointAtX(175), [175, 205])
    near(meet(line([0, 0], [10, 10]), line([0, 10], [10, 0])), [5, 5])
    expect(meet(line([0, 0], [10, 0]), line([0, 5], [10, 5]))).toBeNull()
  })

  it('moves a line sideways, drops a foot, and flips points', () => {
    near(parallel(line([0, 0], [10, 0]), 3).a, [0, 3])
    near(foot([5, 7], line([0, 0], [10, 0])), [5, 0])
    near(mirrorX([30, 4], 100), [170, 4])
    near(reflect([0, 10], [0, 0], [10, 10]), [10, 0])
    near(rotate([10, 0], 90), [0, 10])
    near(polar([0, 0], 10, 90), [0, 10])
    expect(angleOf([0, 0], [0, 5])).toBe(90)
    near(lerp([0, 0], [10, 20], 0.25), [2.5, 5])
  })

  it('crosses a line with a circle, and two circles', () => {
    const hits = meetCircle(line([0, 0], [10, 0]), [5, 3], 5)
    near(hits[0], [1, 0])
    near(hits[1], [9, 0])
    expect(meetCircle(line([0, 0], [10, 0]), [5, 9], 5)).toEqual([])
    const [upper, lower] = circlesMeet([0, 0], 5, [6, 0], 5)
    near(upper, [3, 4])
    near(lower, [3, -4])
  })
})

describe('shapes', () => {
  it('writes path data with exact shared numbers and closes a polygon with Z', () => {
    expect(polygon([[0, 0], [10, 0], [10, 10]]).d()).toBe('M0 0 L10 0 L10 10 Z')
    expect(rect(1, 2, 30, 40).d()).toBe('M1 2 L31 2 L31 42 L1 42 Z')
  })

  it('rounds corners with arcs that leave each edge without a kink', () => {
    const chip = rounded([[0, 0], [100, 0], [100, 40], [0, 40]], 10)
    expect(chip.d().startsWith('M0 10 C0 4.477 4.477 0 10 0 L90 0')).toBe(true)
    const svg = drawing({ width: 100, height: 40 }).part('chip', chip).toSvg()
    expect(lintSvgGeometry(svg, { rules: ['kink'] }).checks).toEqual([])
  })

  it('draws a curve through points that the checker reads as smooth, with corners only where named', () => {
    const points = [[40, 60], [100, 30], [160, 60], [150, 130], [100, 160], [50, 130]]
    const flow = drawing({ width: 200, height: 200 }).part('pebble', smooth(points, { closed: true })).toSvg()
    expect(lintSvgGeometry(flow, { rules: ['kink'] }).metrics.kink).toBe(0)
    const leaf = smooth(points, { closed: true, sharp: [1] })
    const tip = leaf.subpaths[0].segs[1]
    // A sharp point has no handle on either side.
    expect(tip.c1).toEqual(tip.a)
    expect(leaf.subpaths[0].segs[0].c2).toEqual(tip.a)
  })

  it('mirrors a shape exactly, so two halves are one shape twice', () => {
    const left = smooth([[100, 40], [60, 60], [40, 110], [80, 150], [100, 150]], { sharp: [0, 4] })
    const right = left.mirrorX(100)
    const [l, r] = [left.points(), right.points().reverse()]
    l.forEach((p, i) => near(r[i], [200 - p[0], p[1]]))
    expect(right.bounds().x).toBeCloseTo(100, 6)
  })

  it('builds chart pieces from angles: sector, ring slice, ring, arc', () => {
    const pie = sector([50, 50], 40, -90, 30)
    near(pie.subpaths[0].segs[0].a, [50, 50])
    near(pie.subpaths[0].segs[0].b, [50, 10])
    const slice = ringSlice([50, 50], 20, 40, 0, 90)
    expect(slice.subpaths[0].closed).toBe(true)
    near(slice.points()[0], [90, 50])
    expect(ring([50, 50], 20, 40).subpaths).toHaveLength(2)
    expect(arc([0, 0], 10, 0, 180).subpaths[0].segs).toHaveLength(2)
    // A circle's quadrant points are exact.
    near(circle([10, 10], 5).points()[1], [10, 15])
  })

  it('turns a centre line into a bar and a mitred outline of constant width', () => {
    expect(bar([0, 0], [10, 0], 4).d()).toBe('M0 -2 L10 -2 L10 2 L0 2 Z')
    expect(bar([0, 0], [10, 0], 4, { cap: 'round' }).bounds()).toMatchObject({ x: -2, w: 14 })
    const frame = outline([[0, 0], [100, 0], [100, 100]], 10)
    // The mitre keeps the outer corner square, 5 out on both sides.
    expect(frame.points().some(p => dist(p, [105, -5]) < 1e-9 || dist(p, [95, 5]) < 1e-9)).toBe(true)
    expect(outline([[0, 0], [50, 0], [50, 50], [0, 50]], 6, { closed: true }).subpaths).toHaveLength(2)
  })
})

describe('drawing', () => {
  it('gives each part the id a person would call it, in paint order', () => {
    const d = drawing({ width: 480, height: 300 })
    d.part('wheel rear', circle([100, 100], 40), { fill: PAPER, stroke: INK, strokeWidth: 3 })
      .part('crossbar', polygon([[0, 0], [10, 0], [10, 5]]))
      .part('guide', arc([0, 0], 5, 0, 90), { stroke: INK })
      .text('caption', 'A & B', { at: [10, 20], size: 14, anchor: 'middle' })
    const svg = d.toSvg()
    expect(svg).toContain('viewBox="0 0 480 300"')
    expect(readSvgGeometry(svg).elements.map(el => el.name)).toEqual(['path#wheel-rear', 'path#crossbar', 'path#guide'])
    expect(svg).toContain('<path id="crossbar" d="M0 0 L10 0 L10 5 Z" fill="#1A1A1A"/>')
    // A stroke with no fill named is an outline, not a black shape.
    expect(svg).toMatch(/<path id="guide"[^>]* fill="none" stroke="#1A1A1A"/)
    expect(svg).toContain('text-anchor="middle" dominant-baseline="alphabetic" fill="#1A1A1A">A &amp; B</text>')
  })

  it('refuses a name used twice, a part with no shape, and a drawing with no size', () => {
    const d = drawing({ width: 10, height: 10 }).part('a', circle([5, 5], 2))
    expect(() => d.part('a', circle([5, 5], 1))).toThrow(/used twice/)
    expect(() => d.part('b', 'M0 0')).toThrow(/needs a Shape/)
    expect(() => drawing({}).toSvg()).toThrow(/needs both sizes/)
    expect(circle([0, 0], 1)).toBeInstanceOf(Shape)
  })
})

describe('the program saved in a graphic', () => {
  const program = "import { drawing } from '/canvases/_lib/svgkit.mjs'\nconst a = [1, 2]; if (a[0] < a[1]) console.log(a[[0]]>0)\n"
  const d = drawing({ width: 20, height: 20 }).part('dot', circle([10, 10], 4))

  it('round-trips, even with ]]> in it, and is not part of the picture', () => {
    const svg = d.toSvg({ program })
    expect(readProgram(svg)).toEqual({ program, editedByHand: false })
    expect(withoutProgram(svg)).toBe(d.toSvg())
    expect(renderSvgSource(svg)).toBe(d.toSvg())
    expect(readProgram(d.toSvg())).toBeNull()
  })

  it('is written the same way by the kit and by the reader module', () => {
    expect(d.toSvg({ program })).toBe(withProgram(d.toSvg(), program))
    expect(d.toSvg({ program })).toContain(`data-drawn="${fingerprint(d.toSvg())}"`)
  })

  it('knows when a person has edited the markup since', () => {
    const edited = d.toSvg({ program }).replace('fill="#1A1A1A"', 'fill="#C85A32"')
    expect(readProgram(edited)).toEqual({ program, editedByHand: true })
  })
})

describe("in Em's sandbox", () => {
  // The program in the skill is the one Em copies: it has to run, and draw clean.
  const skill = readFileSync(new URL('../server/agent-v2/skills/svg-graphics/SKILL.md', import.meta.url), 'utf8')
  const example = /cat > \/canvases\/_work\/mark\.mjs <<'EOF'\n([\s\S]*?)\nEOF/.exec(skill)[1]
  const run = async (files, command) => {
    const result = await newShell({ [SVG_KIT_FILE]: svgKitSource, [POLYBOOL_FILE]: polyBoolSource, [CURVE_FIT_FILE]: curveFitSource, ...files }).exec(command)
    if (result.exitCode) throw new Error(result.stderr)
    return JSON.parse(result.stdout)
  }

  it('joins a program written in pieces, runs it, and keeps it whole in the graphic, as the skill says', async () => {
    const join = /`(cat \/canvases\/_work\/\[0-9\]\*\.mjs > \/canvases\/_work\/lamp\.mjs && js-exec \/canvases\/_work\/lamp\.mjs)`/.exec(skill)[1]
    const pieces = {
      '/canvases/_work/00-values.mjs': "import { drawing, circle, rect, stage, INK } from '/canvases/_lib/svgkit.mjs'\nconst shadeR = 30, armW = 6\nconst d = drawing({ width: 200, height: 200 })\n",
      '/canvases/_work/10-shade.mjs': "d.part('shade', circle([100, 60], shadeR), { fill: INK })\n",
      '/canvases/_work/20-arm.mjs': "d.part('arm', rect(97, 90, armW, 80), { fill: INK })\n",
      '/canvases/_work/99-stage.mjs': "stage(d, { goal: 'lamp' })\n",
    }
    const staged = await run(pieces, `${join} && cat /canvases/_work/changes.json`)
    const [change] = staged.changes
    expect(readSvgGeometry(change.source).elements.map(el => el.name)).toEqual(['path#shade', 'path#arm'])
    // One whole program is saved, in order, so a later edit or undo needs nothing else.
    expect(readProgram(change.source).program).toBe(Object.values(pieces).join(''))
  })

  it("runs the skill's example and stages one clean, named graphic with its program inside", async () => {
    const staged = await run({ '/canvases/_work/mark.mjs': `${example}\n` }, 'js-exec /canvases/_work/mark.mjs && cat /canvases/_work/changes.json')
    expect(staged.goal).toBe('A6 mark')
    const [change] = staged.changes
    expect(change).toMatchObject({ op: 'create', type: 'svg' })
    expect(readProgram(change.source)).toEqual({ program: `${example}\n`, editedByHand: false })
    expect(checksOf(change.source)).toEqual([])
    expect(readSvgGeometry(change.source).elements.map(el => el.name)).toEqual(['path#A', 'path#crossbar'])
  })

  it('redraws a graphic from its saved program when one value changes, and moves nothing else', async () => {
    const first = (await run({ '/canvases/_work/mark.mjs': `${example}\n` }, 'js-exec /canvases/_work/mark.mjs && cat /canvases/_work/changes.json')).changes[0].source
    const shape = { id: 'shape:mark 1', type: 'computed', props: { renderer: 'svg', source: first } }
    const files = computedSourceFiles([shape])
    expect(Object.keys(files)).toEqual(['/canvases/_computed/shape_mark_1.svg', kitProgramFile(shape)])
    const staged = await run(files, `sed -i 's/barTop = 215/barTop = 222/' ${kitProgramFile(shape)} && js-exec ${kitProgramFile(shape)} && cat /canvases/_work/changes.json`)
    const [change] = staged.changes
    expect(change).toMatchObject({ op: 'update', id: 'shape:mark 1' })
    const [before, after] = [first, change.source].map(svg => Object.fromEntries(readSvgGeometry(svg).elements.map(el => [el.name, [el.subpaths[0].segs[0].a, ...el.subpaths[0].segs.map(seg => seg.b)]])))
    expect(after['path#A']).toEqual(before['path#A'])
    // The top edge moved to 222 and its ends are still on the A's inner edges; the bottom edge stayed.
    expect(after['path#crossbar'].map(p => p[1])).toEqual([222, 222, 235, 235])
    expect(after['path#crossbar'].slice(2)).toEqual(before['path#crossbar'].slice(2))
    expect(checksOf(change.source)).toEqual([])
    const saved = readProgram(change.source).program
    expect(saved).toContain('barTop = 222')
    expect(saved).not.toContain('__A6_KIT_TARGET')
  })

  it("shows the graphic's intended design above its program, and does not save that comment back", async () => {
    const program = `import { drawing, circle, stage, INK } from '/canvases/_lib/svgkit.mjs'
const pupil = 3
const d = drawing({ width: 60, height: 40, intent: 'a face peeking over a paper' })
d.part('eyes', circle([20, 12], pupil), { fill: INK, intent: 'looking up to her right' })
stage(d)
`
    const first = (await run({ '/canvases/_work/face.mjs': program }, 'js-exec /canvases/_work/face.mjs && cat /canvases/_work/changes.json')).changes[0].source
    const shape = { id: 'face', type: 'computed', props: { renderer: 'svg', source: first } }
    const text = computedSourceFiles([shape])[kitProgramFile(shape)]
    expect(text.split('\n').slice(1, 4)).toEqual([
      '// Intended design. Keep these true when you edit; change a line only when the person asks for that change.',
      '//   the whole: a face peeking over a paper',
      '//   eyes: looking up to her right',
    ])
    const staged = await run({ [kitProgramFile(shape)]: text.replace('pupil = 3', 'pupil = 4') }, `js-exec ${kitProgramFile(shape)} && cat /canvases/_work/changes.json`)
    expect(readProgram(staged.changes[0].source).program).toBe(program.replace('pupil = 3', 'pupil = 4'))
  })

  it('keeps the programs a graphic had before, so undo is one run of the earlier one', async () => {
    const { forgetKitHistory, kitEarlierFile } = await import('../src/runtime/canvas-bash-script.js')
    forgetKitHistory()
    const draw = async (files, file) => (await run(files, `js-exec ${file} && cat /canvases/_work/changes.json`)).changes[0].source
    const first = await draw({ '/canvases/_work/mark.mjs': `${example}\n` }, '/canvases/_work/mark.mjs')
    const shape = { id: 'undo-mark', type: 'computed', props: { renderer: 'svg', source: first } }
    const mountOne = computedSourceFiles([shape])
    expect(Object.keys(mountOne)).not.toContain(kitEarlierFile(shape, 1))
    // Em changes a value: the graphic now carries the second program.
    const second = await draw({ [kitProgramFile(shape)]: mountOne[kitProgramFile(shape)].replace('barTop = 215', 'barTop = 222') }, kitProgramFile(shape))
    shape.props.source = second
    const mountTwo = computedSourceFiles([shape])
    expect(mountTwo[kitProgramFile(shape)].split('\n')[1]).toContain(`To undo: this graphic's earlier programs are beside this file, ${kitEarlierFile(shape, 1)}`)
    expect(mountTwo[kitEarlierFile(shape, 1)]).toContain('barTop = 215')
    // "Undo that": run the earlier program. The graphic is exactly as it was, and its program is saved clean.
    const undone = await draw(mountTwo, kitEarlierFile(shape, 1))
    expect(undone).toBe(first)
    // Having gone back, the version just left is the one to return to; the past holds no copy of the present.
    shape.props.source = undone
    const mountThree = computedSourceFiles([shape])
    expect(mountThree[kitEarlierFile(shape, 1)]).toContain('barTop = 222')
    expect(Object.keys(mountThree)).not.toContain(kitEarlierFile(shape, 2))
    forgetKitHistory()
  })

  it('warns Em, in the program file, when the person edited the markup by hand', async () => {
    const first = (await run({ '/canvases/_work/mark.mjs': `${example}\n` }, 'js-exec /canvases/_work/mark.mjs && cat /canvases/_work/changes.json')).changes[0].source
    const shape = { id: 'mark', type: 'computed', props: { renderer: 'svg', source: first.replace('#B4361C', '#2E6F95') } }
    const text = computedSourceFiles([shape])[kitProgramFile(shape)]
    expect(text.split('\n')[1]).toBe("// The person edited this graphic's markup by hand after this program drew it.")
    // Re-running after carrying the change over saves the program without the note.
    const staged = await run({ [kitProgramFile(shape)]: text.replace("accent = '#B4361C'", "accent = '#2E6F95'") }, `js-exec ${kitProgramFile(shape)} && cat /canvases/_work/changes.json`)
    expect(readProgram(staged.changes[0].source)).toMatchObject({ editedByHand: false })
    expect(readProgram(staged.changes[0].source).program.startsWith('import {')).toBe(true)
  })

  it('mounts no program for hand-written SVG or Mermaid', () => {
    const plain = { id: 'a', type: 'computed', props: { renderer: 'svg', source: '<svg viewBox="0 0 4 4"><path d="M0 0L4 4"/></svg>' } }
    const flow = { id: 'b', type: 'computed', props: { renderer: 'mermaid', source: 'flowchart LR\n A --> B' } }
    expect(Object.keys(computedSourceFiles([plain, flow]))).toEqual(['/canvases/_computed/a.svg', '/canvases/_computed/b.mmd'])
  })
})

describe('combining shapes', () => {
  const kinks = shape => lintSvgGeometry(drawing({ width: 600, height: 400 }).part('s', shape, { fillRule: 'evenodd' }).toSvg(), { rules: ['kink'] }).metrics.kink
  /** The farthest any outline point sits from where `distanceTo` says the true edge is. */
  const worstMiss = (shape, distanceTo) => Math.max(...readSvgGeometry(drawing({ width: 600, height: 400 }).part('s', shape).toSvg())
    .elements[0].subpaths.flatMap(sub => sub.segs.flatMap(seg => flattenSeg(seg, 10))).map(distanceTo))

  it('merges two circles into one outline: two real corners, the rest still round', () => {
    const merged = union(circle([100, 100], 50), circle([160, 100], 50))
    expect(merged.subpaths).toHaveLength(1)
    expect(merged.subpaths[0].segs.length).toBeLessThanOrEqual(16)
    // Every point of the result is on one of the two circles, to a tenth of a unit.
    expect(worstMiss(merged, p => Math.min(Math.abs(dist(p, [100, 100]) - 50), Math.abs(dist(p, [160, 100]) - 50)))).toBeLessThan(0.1)
    expect(kinks(merged)).toBe(0)
    expect(merged.bounds()).toMatchObject({ x: expect.closeTo(50, 0), w: expect.closeTo(160, 0) })
  })

  it('cuts a hole, keeping straight edges as lines and the hole round', () => {
    const plate = subtract(rect(20, 20, 200, 160), circle([120, 100], 40))
    const [outer, hole] = [...plate.subpaths].sort((a, b) => a.segs.filter(s => s.c1).length - b.segs.filter(s => s.c1).length)
    expect(outer.segs).toHaveLength(4)
    expect(outer.segs.every(seg => !seg.c1)).toBe(true)
    expect(hole.segs.every(seg => seg.c1)).toBe(true)
    expect(hole.segs.length).toBeLessThanOrEqual(8)
  })

  it('cuts a notch with exact corners where the edges cross', () => {
    const notched = subtract(polygon([[0, 0], [200, 0], [200, 100], [0, 100]]), polygon([[80, -10], [120, -10], [100, 40]]))
    expect(notched.d()).toBe('M200 100 L0 100 L0 0 L84 0 L100 40 L116 0 L200 0 Z')
  })

  it('keeps only the overlap, and knocks the overlap out', () => {
    const lens = intersect(circle([100, 100], 50), circle([160, 100], 50))
    expect(lens.bounds()).toMatchObject({ x: expect.closeTo(110, 0), w: expect.closeTo(40, 0) })
    expect(exclude(circle([100, 100], 50), circle([160, 100], 50)).subpaths.length).toBeGreaterThanOrEqual(2)
    expect(() => union(circle([0, 0], 1))).toThrow(/two or more Shapes/)
  })

  it('melts circles into a blob with no corners anywhere', () => {
    const mark = blob([[100, 100, 34], [180, 100, 34], [180, 180, 34], [100, 180, 34]], { neck: 24, links: [[0, 1], [1, 2], [2, 3]] })
    expect(mark.subpaths).toHaveLength(1)
    expect(kinks(mark)).toBe(0)
    // The necks pull the outline inside the circles' bounding box between them.
    expect(mark.bounds()).toMatchObject({ x: expect.closeTo(66, 0), y: expect.closeTo(66, 0), w: expect.closeTo(148, 0), h: expect.closeTo(148, 0) })
    expect(() => blob([[0, 0, 10], [200, 0, 10]], { neck: 6, links: [[0, 1]] })).toThrow(/too far apart/)
  })

  it("runs in Em's sandbox, where the polygon library is mounted beside the kit", async () => {
    const program = `import { blob, union, circle, drawing, stage } from '/canvases/_lib/svgkit.mjs'
const d = drawing({ width: 300, height: 300 })
d.part('mark', blob([[100, 100, 34], [180, 100, 34], [180, 180, 34]], { neck: 24 }))
d.part('pair', union(circle([60, 240], 30), circle([100, 240], 30)))
stage(d)
`
    const shell = newShell({ [SVG_KIT_FILE]: svgKitSource, [POLYBOOL_FILE]: polyBoolSource, [CURVE_FIT_FILE]: curveFitSource, '/canvases/_work/blob.mjs': program })
    const result = await shell.exec('js-exec /canvases/_work/blob.mjs && cat /canvases/_work/changes.json')
    expect(result.stderr).toBe('')
    const { source } = JSON.parse(result.stdout).changes[0]
    expect(readSvgGeometry(source).elements.map(el => el.name)).toEqual(['path#mark', 'path#pair'])
    expect(checksOf(source)).toEqual([])
  })
})

describe('path data and letterforms', () => {
  it('reads any path data into a Shape: relative steps, smooth curves, arcs', () => {
    const clock = fromPath('M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm0 5v5l3 3')
    expect(clock.subpaths.map(sub => sub.closed)).toEqual([true, false])
    expect(clock.bounds()).toMatchObject({ x: expect.closeTo(2, 1), y: expect.closeTo(2, 1), w: expect.closeTo(20, 1), h: expect.closeTo(20, 1) })
    expect(fromPath('M0 0 L10 0 L10 10 Z').d()).toBe('M0 0 L10 0 L10 10 Z')
    expect(fromPath('M0 0 C0 10 10 10 10 0 S20 -10 20 0').subpaths[0].segs[1].c1).toEqual([10, -10])
  })

  it('draws letters from a real typeface, sitting on the baseline at the size asked', () => {
    const word = lettering('A6', { face: 'inter-900', size: 200, at: [40, 240] })
    expect(word.glyphs.map(g => g.char)).toEqual(['A', '6'])
    const box = word.glyphs[0].shape.bounds()
    // A capital stands on the baseline and rises to cap height.
    expect(box.y + box.h).toBeCloseTo(240, 0)
    expect(box.h).toBeCloseTo(word.capHeight, 0)
    expect(word.capHeight).toBeGreaterThan(130)
    expect(word.glyphs[1].x).toBeGreaterThan(word.glyphs[0].x + 100)
    // The A has a counter: two outlines.
    expect(word.glyphs[0].shape.subpaths).toHaveLength(2)
    expect(word.shape.subpaths.length).toBe(word.glyphs[0].shape.subpaths.length + word.glyphs[1].shape.subpaths.length)
  })

  it('aligns on the anchor, adds tracking, and kerns where the face has pairs', () => {
    const centred = lettering('Hi', { face: 'source-serif-700', size: 90, at: [450, 100], anchor: 'middle' })
    expect(centred.x + centred.width / 2).toBeCloseTo(450, 6)
    const tight = lettering('AV', { face: 'inter-700', size: 100 })
    const loose = lettering('AV', { face: 'inter-700', size: 100, tracking: 10 })
    expect(loose.width - tight.width).toBeCloseTo(10, 6)
    // Inter pulls A and V together.
    expect(tight.glyphs[1].x).toBeLessThan(tight.glyphs[0].advance)
  })

  it('names the faces it has, and says so plainly when asked for another or for a missing glyph', () => {
    const shipped = readdirSync(new URL('./svgKitFonts/', import.meta.url)).filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)).sort()
    expect([...FACES].sort()).toEqual(shipped)
    expect(() => lettering('A', { face: 'helvetica' })).toThrow(/no face "helvetica"\. Faces: inter-400/)
    expect(() => lettering('→', { face: 'jetbrains-mono-500' })).toThrow(/no glyph for "→"/)
  })

  it('makes letters shapes like any other: a letter can be cut, and the checker reads the result', () => {
    const { glyphs: [a] } = lettering('A', { face: 'inter-900', size: 200, at: [40, 240] })
    const box = a.shape.bounds()
    const notched = subtract(a.shape, rect(box.x - 1, 200, box.w + 2, 12))
    // The slot splits the letter into a top and two feet.
    expect(notched.subpaths.length).toBeGreaterThanOrEqual(3)
    const svg = drawing({ width: 300, height: 300 }).part('A', notched, { fillRule: 'evenodd' }).toSvg()
    expect(lintSvgGeometry(svg).skipped).toBeUndefined()
    expect(checksOf(svg)).toEqual([])
  })

  it("draws lettering in Em's sandbox from the mounted outlines", async () => {
    const program = `import { lettering, drawing, stage } from '/canvases/_lib/svgkit.mjs'
const d = drawing({ width: 400, height: 200 })
d.part('wordmark', lettering('A6', { face: 'playfair-900', size: 160, at: [200, 150], anchor: 'middle' }).shape)
stage(d)
`
    const shell = newShell({ [SVG_KIT_FILE]: svgKitSource, [POLYBOOL_FILE]: polyBoolSource, [CURVE_FIT_FILE]: curveFitSource, ...kitFontFiles(), '/canvases/_work/word.mjs': program })
    const result = await shell.exec('js-exec /canvases/_work/word.mjs && cat /canvases/_work/changes.json')
    expect(result.stderr).toBe('')
    const { source } = JSON.parse(result.stdout).changes[0]
    expect(readSvgGeometry(source).elements[0].subpaths.length).toBeGreaterThanOrEqual(3)
  })
})

describe('growing, fitting, texture', () => {
  const radiiOf = (shape, centre) => shape.subpaths.flatMap(sub => sub.segs.flatMap(seg => flattenSeg(seg, 6))).map(p => dist(p, centre))

  it('grows and shrinks a shape along its contour by an exact amount', () => {
    const grown = radiiOf(offset(circle([100, 100], 40), 10), [100, 100])
    expect(Math.min(...grown)).toBeGreaterThan(49.8)
    expect(Math.max(...grown)).toBeLessThan(50.2)
    const shrunk = radiiOf(offset(circle([100, 100], 40), -10), [100, 100])
    expect(Math.max(...shrunk)).toBeLessThan(30.2)
    expect(offset(circle([0, 0], 5), 0)).toBeInstanceOf(Shape)
  })

  it('rounds the corners it grows past, and keeps a hole a hole', () => {
    const grown = offset(rect(100, 100, 80, 60), 10)
    expect(grown.bounds()).toMatchObject({ x: expect.closeTo(90, 0), y: expect.closeTo(90, 0), w: expect.closeTo(100, 0), h: expect.closeTo(80, 0) })
    // The grown corner is an arc 10 from the old corner, not a mitre 14 away.
    expect(Math.max(...radiiOf(grown, [100, 100]).filter((r, i, all) => r < 20 || all.length < 0))).toBeLessThan(20)
    const plate = offset(subtract(rect(0, 0, 200, 200), circle([100, 100], 50)), 10)
    expect(plate.subpaths).toHaveLength(2)
    const hole = plate.subpaths.find(sub => sub.segs.some(seg => seg.c1) && Math.abs(new Shape([sub]).bounds().w - 80) < 1)
    expect(hole).toBeTruthy()
  })

  it('cuts a clearance of constant width around a letter out of another', () => {
    const { glyphs: [a, six] } = lettering('A6', { face: 'inter-900', size: 240, at: [40, 250], tracking: -60 })
    const cut = subtract(a.shape, offset(six.shape, 7))
    const svg = drawing({ width: 420, height: 300 }).part('A', cut).part('six', six.shape, { fill: '#E5584F' }).toSvg()
    // Combined shapes are wound so the counter stays open without a fill rule.
    expect(svg).not.toContain('fill-rule')
    const ink = readSvgGeometry(svg).elements[0].subpaths.flatMap(sub => sub.segs.flatMap(seg => flattenSeg(seg, 4)))
    const sixEdge = six.shape.subpaths.flatMap(sub => sub.segs.flatMap(seg => flattenSeg(seg, 12)))
    const nearest = Math.min(...ink.map(p => Math.min(...sixEdge.map(q => dist(p, q)))))
    expect(nearest).toBeGreaterThan(6.5)
    expect(nearest).toBeLessThan(7.5)
  })

  it('fits a shape to a measured box, stretched or in proportion', () => {
    const box = { x: 60, y: 300, w: 80, h: 100 }
    expect(fit(circle([0, 0], 10), box).bounds()).toMatchObject({ x: expect.closeTo(60, 6), y: expect.closeTo(300, 6), w: expect.closeTo(80, 6), h: expect.closeTo(100, 6) })
    const kept = fit(circle([0, 0], 10), box, { keep: 'ratio' }).bounds()
    expect(kept).toMatchObject({ w: expect.closeTo(80, 6), h: expect.closeTo(80, 6), y: expect.closeTo(310, 6) })
  })

  it('hatches a shape with parallel lines that stay inside it', () => {
    const lines = hatch(circle([100, 100], 40), { gap: 8, angle: 30, inset: 2 })
    expect(lines.subpaths.length).toBeGreaterThanOrEqual(8)
    expect(lines.subpaths.every(sub => !sub.closed && sub.segs.length === 1)).toBe(true)
    expect(Math.max(...lines.points().map(p => dist(p, [100, 100])))).toBeLessThanOrEqual(38.2)
    const [first] = lines.subpaths
    expect(angleOf(first.segs[0].a, first.segs[0].b)).toBeCloseTo(30, 6)
  })

  it('makes one half whole: mirrored, joined, with corners named once', () => {
    const face = symmetric([[100, 20], [70, 10], [40, 80], [60, 150], [100, 170]], 100, { sharp: [1] })
    expect(face.subpaths[0].closed).toBe(true)
    const points = face.points().slice(0, -1)
    expect(points).toHaveLength(8)
    for (const p of points) expect(points.some(q => Math.abs(q[0] - (200 - p[0])) < 1e-9 && Math.abs(q[1] - p[1]) < 1e-9)).toBe(true)
    // Both ear tips are corners: no handle on either.
    const tips = face.subpaths[0].segs.filter(seg => dist(seg.a, seg.c1) < 1e-9).map(seg => seg.a)
    expect(tips).toEqual([[70, 10], [130, 10]])
  })
})

describe('named values a person can change', () => {
  const program = `import { drawing, line } from '/canvases/_lib/svgkit.mjs'
// sizes
const barTop = 215, barBottom = 235.5, accent = '#C85A32'
const face = 'inter-900'; const gap = -4
const inL = line([150, 260], [200, 150]), spokes = 8
  const inner = 9
`

  it('lists the top-level constants that are plain numbers and text, with their kind', () => {
    expect(kitValues(program).map(v => [v.name, v.kind, v.value])).toEqual([
      ['barTop', 'number', 215], ['barBottom', 'number', 235.5], ['accent', 'colour', '#C85A32'],
      ['face', 'text', 'inter-900'], ['gap', 'number', -4], ['spokes', 'number', 8],
    ])
    for (const v of kitValues(program)) expect(program.substr(v.at, v.length)).toBe(v.kind === 'number' ? String(v.value) : `'${v.value}'`)
    expect(kitValues('const a = compute(3)\nlet b = 2\n')).toEqual([])
  })

  it('changes one value and nothing else', () => {
    const edited = setKitValue(setKitValue(program, 'barTop', '222'), 'accent', '#2E6F95')
    expect(edited.split('\n')[2]).toBe("const barTop = 222, barBottom = 235.5, accent = '#2E6F95'")
    expect(edited.split('\n').filter((line, i) => i !== 2)).toEqual(program.split('\n').filter((line, i) => i !== 2))
  })

  it('refuses a value that does not fit: not a number, not a colour, or text that would break out of its quotes', () => {
    expect(setKitValue(program, 'gap', 'wide')).toBe(program)
    expect(setKitValue(program, 'gap', '')).toBe(program)
    expect(setKitValue(program, 'accent', 'red')).toBe(program)
    expect(setKitValue(program, 'face', "x'; fs.rmSync('/') //")).toBe(program)
    expect(setKitValue(program, 'missing', 1)).toBe(program)
  })

  it('redraws in the sandbox from the edited program, and reports a program that fails', async () => {
    const skill = readFileSync(new URL('../server/agent-v2/skills/svg-graphics/SKILL.md', import.meta.url), 'utf8')
    const example = `${/cat > \/canvases\/_work\/mark\.mjs <<'EOF'\n([\s\S]*?)\nEOF/.exec(skill)[1]}\n`
    const first = await runKitProgram({ program: example })
    expect(readProgram(first.svg).program).toBe(example)
    const second = await runKitProgram({ program: setKitValue(example, 'barTop', 222) })
    expect(second.svg).toContain('L232.727 222')
    expect(kitValues(readProgram(second.svg).program).find(v => v.name === 'barTop').value).toBe(222)
    expect((await runKitProgram({ program: 'throw new Error("boom")' })).error).toContain('boom')
    expect(await runKitProgram({ program: 'const a = 1' })).toEqual({ error: 'the program staged no graphic' })
    expect(await runKitProgram({ program: '' })).toEqual({ error: 'no program to run' })
  })
})

describe('helpers for the usual constructions', () => {
  it('draws a donut chart: one slice per value, sized by share, with air between', () => {
    const slices = donut([100, 100], 30, 50, [1, 1, 2], { gap: 4 })
    expect(slices).toHaveLength(3)
    // The first slice starts just right of 12 o'clock and ends just short of 3 o'clock.
    const first = slices[0].points()
    expect(angleOf([100, 100], first[0])).toBeCloseTo(-88, 6)
    expect(slices[2].bounds().x).toBeLessThan(52)
    const svg = slices.reduce((d, slice, i) => d.part(`slice-${i + 1}`, slice), drawing({ width: 200, height: 200 })).toSvg()
    expect(checksOf(svg)).toEqual([])
  })

  it('builds a metaball mark from grid cells, joining neighbours and not diagonals', () => {
    const mark = gridBlob([[0, 0], [1, 0], [1, 1], [2, 1]], 72, 30, { origin: [60, 60] })
    expect(mark.subpaths).toHaveLength(1)
    expect(mark.bounds()).toMatchObject({ x: expect.closeTo(30, 0), y: expect.closeTo(30, 0), w: expect.closeTo(204, 0), h: expect.closeTo(132, 0) })
    expect(lintSvgGeometry(drawing({ width: 300, height: 200 }).part('mark', mark).toSvg(), { rules: ['kink'] }).metrics.kink).toBe(0)
    // Two cells that only touch at a corner stay two blobs.
    expect(gridBlob([[0, 0], [1, 1]], 72, 30).subpaths).toHaveLength(2)
  })

  it('makes several shapes one, to mirror or fit together', () => {
    const pair = merge(circle([10, 10], 5), [circle([40, 10], 5), circle([70, 10], 5)])
    expect(pair.subpaths).toHaveLength(3)
    expect(pair.mirrorX(0).bounds().x).toBeCloseTo(-75, 6)
  })

  it('offers the geometric faces, with round forms', () => {
    const six = lettering('6', { face: 'poppins-700', size: 200, at: [0, 200] })
    expect(six.shape.subpaths).toHaveLength(2)
    expect(FACES).toEqual(expect.arrayContaining(['poppins-500', 'poppins-700', 'space-grotesk-700']))
  })
})

describe('faults the recreation runs found', () => {
  it('refuses a shrink that would break the shape apart, and says why', () => {
    expect(() => offset(rect(0, 0, 200, 6), -4)).toThrow(/shrinking by 4 breaks this shape apart: part of it is thinner than 8/)
    const { glyphs: [a] } = lettering('A', { face: 'inter-900', size: 200, at: [0, 200] })
    expect(() => offset(a.shape, -30)).toThrow(/breaks this shape apart/)
    // A modest shrink still works, and growing past a counter just closes the counter.
    expect(offset(a.shape, -3).subpaths).toHaveLength(2)
    expect(offset(ring([50, 50], 4, 30), 6).subpaths).toHaveLength(1)
  })

  it('refuses an outline or a taper of one point in plain words', () => {
    expect(() => outline([[0, 0]], 4)).toThrow(/outline needs two or more points/)
    expect(() => taper([[0, 0]], [4, 2])).toThrow(/taper needs two or more points/)
  })

  it('combines shapes whose outlines repeat a point', () => {
    const doubled = new Shape([{ closed: true, segs: [{ a: [0, 0], b: [50, 0] }, { a: [50, 0], b: [50, 0] }, { a: [50, 0], b: [50, 50] }, { a: [50, 50], b: [0, 50] }, { a: [0, 50], b: [0, 0] }] }])
    expect(union(doubled, rect(25, 25, 50, 50)).subpaths).toHaveLength(1)
  })

  it('joins mirrored halves without a nub when an end point is a hair off the axis', () => {
    const face = symmetric([[100.4, 20], [40, 80], [60, 150], [99.7, 170]], 100)
    const xs = face.points().map(p => p[0])
    expect(xs.filter(x => Math.abs(x - 100) < 1e-9)).toHaveLength(3) // top, bottom, and the closing point
    expect(xs.some(x => Math.abs(x - 100) > 1e-9 && Math.abs(x - 100) < 1)).toBe(false)
  })

  it('draws a stroke that tapers along a flowing line', () => {
    const stem = taper([[20, 100], [60, 40], [120, 20]], [24, 6])
    expect(stem.subpaths).toHaveLength(1)
    expect(stem.subpaths[0].closed).toBe(true)
    // 24 wide at the start, 6 at the end, measured across the line.
    const points = stem.points()
    const near = at => points.filter(p => dist(p, at) < 16)
    const spread = list => Math.max(...list.flatMap(p => list.map(q => dist(p, q))))
    expect(spread(near([20, 100]))).toBeGreaterThan(22)
    expect(spread(near([120, 20]))).toBeLessThan(8)
    const rounded = taper([[20, 100], [120, 100]], [10, 10], { cap: 'round' })
    expect(rounded.bounds()).toMatchObject({ x: expect.closeTo(15, 0), w: expect.closeTo(110, 0), h: expect.closeTo(10, 0) })
    const svg = drawing({ width: 140, height: 120 }).part('stem', stem).toSvg()
    expect(lintSvgGeometry(svg, { rules: ['kink'] }).metrics.kink).toBe(0)
  })
})

describe('dot texture', () => {
  it('fills a shape with a staggered grid of dots that stops at the outline', () => {
    const screen = dots(circle([100, 100], 60), { gap: 10, r: 2.5, inset: 3 })
    const centres = screen.subpaths.map(sub => new Shape([sub]).centre())
    expect(centres.length).toBeGreaterThan(90)
    expect(Math.max(...centres.map(c => dist(c, [100, 100])))).toBeLessThanOrEqual(57)
    // Every other row sits half a gap across.
    const rows = [...new Set(centres.map(c => Math.round(c[1])))].sort((a, b) => a - b)
    const firstOf = y => Math.min(...centres.filter(c => Math.round(c[1]) === y).map(c => c[0]))
    expect(Math.abs(((firstOf(rows[2]) - firstOf(rows[3])) % 10 + 10) % 10 - 5)).toBeLessThan(1e-6)
    expect(new Shape([screen.subpaths[0]]).bounds().w).toBeCloseTo(5, 6)
  })

  it('follows a hole, turns with an angle, and is empty for an open line', () => {
    const holed = dots(rect(0, 0, 100, 100).and(circle([50, 50], 30)), { gap: 10, r: 2 })
    expect(holed.subpaths.every(sub => dist(new Shape([sub]).centre(), [50, 50]) > 30)).toBe(true)
    expect(dots(rect(0, 0, 100, 100), { gap: 10, r: 2, angle: 30 }).subpaths.length).toBeGreaterThan(60)
    expect(dots(arc([0, 0], 10, 0, 90)).subpaths).toHaveLength(0)
  })
})

describe('measuring and joining, and a traced drawing taken apart', () => {
  it('samples points along a curve, where points() gives only its corners', () => {
    const ring = circle([100, 100], 50)
    expect(ring.points()).toHaveLength(5)
    const along = ring.sample(5)
    expect(along.length).toBeGreaterThan(55)
    for (const p of along) expect(Math.abs(dist(p, [100, 100]) - 50)).toBeLessThan(0.05)
    expect(rect(0, 0, 10, 10).and(circle([5, 5], 2)).sample(2, { all: true })).toHaveLength(2)
  })

  it('finds where two shapes cross, curves included, and the nearest point on a shape', () => {
    const hits = crossings(circle([100, 100], 50), polyline([[0, 100], [200, 100]]))
    expect(hits).toHaveLength(2)
    expect(hits.map(p => Math.round(p[0])).sort((a, b) => a - b)).toEqual([50, 150])
    expect(crossings(circle([0, 0], 10), circle([100, 0], 10))).toEqual([])
    near(nearest(polyline([[0, 0], [100, 0]]), [40, 30]), [40, 0])
    const on = nearest(circle([100, 100], 50), [100, 20])
    expect(dist(on, [100, 50])).toBeLessThan(0.5)
  })

  it('fits a circle through wobbly points', () => {
    const wobbly = Array.from({ length: 40 }, (_, i) => polar([60, 80], 30 + (i % 2 ? 0.6 : -0.6), i * 9))
    const fitted = fitCircle(wobbly)
    near(fitted.centre.map(v => Math.round(v * 10) / 10), [60, 80])
    expect(fitted.r).toBeCloseTo(30, 1)
    expect(fitted.miss).toBeLessThan(0.7)
    expect(() => fitCircle([[0, 0], [1, 1], [2, 2]])).toThrow(/straight line/)
  })

  it('averages a hand-drawn pair into one stroke and its exact mirror', () => {
    // Two arcs that should mirror about x = 100; the right one is drawn 4 too low and the other way round.
    const left = smooth([[40, 40], [20, 100], [40, 160]])
    const right = smooth([[160, 164], [180, 104], [160, 44]])
    const pair = averageTwins(left, right, 100)
    // A mirrored shape runs the other way round, so compare against it reversed.
    const [l, r] = [pair.left.sample(4), pair.right.sample(4).reverse()]
    l.forEach((p, i) => near(r[i], [200 - p[0], p[1]]))
    // The average sits between the two drawings: 2 lower than the left one.
    expect(l[0][1]).toBeCloseTo(42, 0)
    expect(l[l.length - 1][1]).toBeCloseTo(162, 0)
  })

  /** A small drawing's centre lines, as the sandbox would mount them. */
  const linesFile = () => {
    const stroke = (name, d, box, extra = {}) => ({ name, d, closed: false, length: 100, width: 4, box, ...extra })
    return JSON.stringify({ width: 200, height: 200, lineWidth: 4, strokes: [
      stroke('s1', 'M40 40 C20 80 20 120 40 160', { x: 25, y: 40, w: 15, h: 120 }),
      stroke('s2', 'M160 163 C182 122 181 82 160 43', { x: 160, y: 43, w: 21, h: 120 }),
      stroke('s3', 'M100 30 L100 170', { x: 100, y: 30, w: 0, h: 140 }),
      stroke('s4', 'M70 90 L80 100 L70 110', { x: 70, y: 90, w: 10, h: 20 }, { width: 2, length: 28 }),
      stroke('s5', 'M150 60 L156 60', { x: 150, y: 60, w: 6, h: 0 }, { length: 6 }),
    ] })
  }

  it("gives every stroke to one named part, mirrors the mirrored, and keeps a fine part fine (in Em's sandbox)", async () => {
    const program = `import { lines, drawing, stage, INK } from '/canvases/_lib/svgkit.mjs'
const art = lines('/canvases/_images/art.lines.json')
const { parts, rest } = art.assign({ mark: { x: 60, y: 80, w: 30, h: 40 }, body: { x: 0, y: 0, w: 200, h: 200 } })
const body = art.symmetrical(parts.body.strokes, 100)
const pen = { stroke: INK, linecap: 'round', linejoin: 'round' }
const d = drawing({ width: 200, height: 200 })
d.part('body', body, { ...pen, strokeWidth: parts.body.width })
d.part('mark', parts.mark.shape, { ...pen, strokeWidth: parts.mark.width })
console.log(JSON.stringify({ mark: parts.mark.strokes.map(s => s.name), body: parts.body.strokes.map(s => s.name), rest: rest.length, markWidth: parts.mark.width, bodyWidth: parts.body.width, outlines: body.subpaths.length, box: body.bounds() }))
stage(d)
`
    const shell = newShell({ [SVG_KIT_FILE]: svgKitSource, [POLYBOOL_FILE]: polyBoolSource, [CURVE_FIT_FILE]: curveFitSource, '/canvases/_images/art.lines.json': linesFile(), '/canvases/_work/apart.mjs': program })
    const result = await shell.exec('js-exec /canvases/_work/apart.mjs')
    expect(result.stderr).toBe('')
    const facts = JSON.parse(result.stdout)
    // The small mark is taken first; the body box gets the rest; nothing is left over.
    expect(facts).toMatchObject({ mark: ['s4'], body: ['s1', 's2', 's3', 's5'], rest: 0, markWidth: 2, bodyWidth: 4 })
    // s1 and s2 are twins (averaged into a pair), s3 is on the axis, s5 has no counterpart and is kept: 4 outlines.
    expect(facts.outlines).toBe(4)
    // The averaged pair is symmetrical about x = 100.
    expect(facts.box.x + facts.box.w / 2).toBeCloseTo(100, 0)
  })
})

describe('offset of separate pieces', () => {
  it('joins pieces that grow into each other, leaving no hole where they overlap', () => {
    const grown = offset(merge([circle([20, 20], 8), circle([38, 20], 8)]), 3)
    expect(grown.subpaths).toHaveLength(1)
    expect(grown.bounds().w).toBeCloseTo(40, 0)
  })
  it('keeps pieces that stay apart as they were', () => {
    expect(offset(merge([circle([20, 20], 8), circle([60, 20], 8)]), 3).subpaths).toHaveLength(2)
  })
})

describe('straight runs for geometric line art', () => {
  const file = `${tmpdir()}/a6-straight-${process.pid}.lines.json`
  const strokes = [
    { name: 's1', d: 'M10 10 C40 10.6 70 9.6 100 10.4', closed: false, length: 90, width: 4, box: { x: 10, y: 10, w: 90, h: 1 } },
    { name: 's2', d: 'M101 12 L100.4 60 L101.5 110', closed: false, length: 98, width: 4, box: { x: 100, y: 12, w: 2, h: 98 } },
    { name: 's3', d: 'M50 58 L97 60.5', closed: false, length: 47, width: 4, box: { x: 50, y: 58, w: 47, h: 3 } },
  ]
  it('cuts strokes to straight pieces, shares near corners, lands loose ends on lines and squares up', () => {
    writeFileSync(file, JSON.stringify({ width: 120, height: 120, lineWidth: 4, strokes }))
    const flat = lines(file).straight()
    const [top, side, spur] = flat.runs.map(run => run.points)
    expect(top).toHaveLength(2)
    expect(side).toHaveLength(2)
    expect(top[1]).toEqual(side[0]) // one shared corner
    expect(top[0][1]).toBe(top[1][1]) // level
    expect(side[0][0]).toBe(side[1][0]) // upright
    expect(spur[1][0]).toBeCloseTo(side[0][0], 6) // the loose end sits on the upright line
  })
})

describe('brush: strokes as filled ink with their own swell', () => {
  it('draws a stroke thick where the study found it thick and thin where it thinned', () => {
    const file = `${tmpdir()}/a6-brush-${process.pid}.lines.json`
    const stroke = { name: 's1', d: 'M10 50 L110 50', closed: false, length: 100, width: 6, widths: [10, 9, 8, 6, 4, 3, 2], box: { x: 10, y: 49, w: 100, h: 2 } }
    writeFileSync(file, JSON.stringify({ width: 120, height: 100, lineWidth: 6, strokes: [stroke] }))
    const ink = lines(file).brush(undefined, { cap: 'butt' })
    const ys = x => ink.sample(1).filter(p => Math.abs(p[0] - x) < 1.5).map(p => p[1])
    const thick = Math.max(...ys(12)) - Math.min(...ys(12))
    const thin = Math.max(...ys(108)) - Math.min(...ys(108))
    expect(thick).toBeGreaterThan(8)
    expect(thin).toBeLessThan(4)
  })
})

describe('gestures: strokes joined into the lines a hand drew in one go', () => {
  it('runs a long line straight through a junction and leaves the line that ends there on its own', () => {
    const file = `${tmpdir()}/a6-gesture-${process.pid}.lines.json`
    const stroke = (name, d, length) => ({ name, d, closed: false, length, width: 3, box: { x: 0, y: 0, w: 1, h: 1 } })
    const strokes = [stroke('s1', 'M10 50 L60 51', 50), stroke('s2', 'M61 51 L120 49', 60), stroke('s3', 'M60 52 L62 100', 48)]
    writeFileSync(file, JSON.stringify({ width: 130, height: 110, lineWidth: 3, strokes }))
    const gestures = lines(file).gestures()
    expect(gestures).toHaveLength(2)
    expect(gestures[0].strokes.map(s => s.name).sort()).toEqual(['s1', 's2'])
    expect(gestures[0].shape.subpaths).toHaveLength(1)
    expect(gestures[1].strokes.map(s => s.name)).toEqual(['s3'])
  })
})

describe("a part's intended design", () => {
  it('is saved on the part and on the whole, and read back in order', async () => {
    const { kitIntents } = await import('./svgKitProgram.js')
    const d = drawing({ width: 40, height: 40, intent: 'a woman peeking over a newspaper' })
    d.part('eyes', circle([10, 10], 3), { fill: INK, intent: 'peeking up to her right; pupils high & right in each lens' })
    d.part('brim', circle([20, 20], 8), { stroke: INK })
    expect(kitIntents(d.toSvg())).toEqual([
      { part: null, intent: 'a woman peeking over a newspaper' },
      { part: 'eyes', intent: 'peeking up to her right; pupils high & right in each lens' },
    ])
  })
})

describe("the SVG skill's guide pages", () => {
  it('are in the sandbox for Em to open, and the skill names each one that exists', async () => {
    const { kitGuideFiles } = await import('../src/runtime/canvas-bash-script.js')
    const guides = kitGuideFiles()
    const skill = readFileSync(new URL('../server/agent-v2/skills/svg-graphics/SKILL.md', import.meta.url), 'utf8')
    const named = [...skill.matchAll(/\/canvases\/_lib\/guides\/[\w-]+\.md/g)].map(match => match[0]).sort()
    expect(named).toEqual(Object.keys(guides).sort())
    // The pages themselves, by where they live in the repository.
    const pages = [
      'server/agent-v2/skills/svg-graphics/guides/kit.md',
      'server/agent-v2/skills/svg-graphics/guides/last-pass.md',
      'server/agent-v2/skills/svg-graphics/guides/line-drawing.md',
      'server/agent-v2/skills/svg-graphics/guides/redraw.md',
    ]
    expect(pages.map(page => `/canvases/_lib/guides/${page.split('/').pop()}`).sort()).toEqual(named)
    for (const page of pages) expect(readFileSync(new URL(`../${page}`, import.meta.url), 'utf8').length).toBeGreaterThan(500)
    expect(guides['/canvases/_lib/guides/line-drawing.md']()).toContain('art.gestures(')
  })
})

describe('soft shadows and gradient fills', () => {
  it('puts them in defs named after the part, with every number a value the program gave', async () => {
    const { sanitizeSvg } = await import('../src/canvas-engine/computed/computedObject.js')
    const d = drawing({ width: 100, height: 100 })
    d.part('button', circle([50, 50], 20), { fill: radial([50, 50], 20, ['#F4EDE4', '#D9C3B0'], { focus: [44, 43] }), shadow: { dy: 6, blur: 10, opacity: 0.3 } })
    d.part('bar', circle([20, 20], 5), { fill: linear([15, 20], [25, 20], [[0, '#AF2E1B'], [1, '#CC6324']]) })
    const svg = d.toSvg()
    expect(svg).toContain('<radialGradient id="button-fill" gradientUnits="userSpaceOnUse" cx="50" cy="50" r="20" fx="44" fy="43"><stop offset="0" stop-color="#F4EDE4"/><stop offset="1" stop-color="#D9C3B0"/></radialGradient>')
    expect(svg).toContain('<feDropShadow dx="0" dy="6" stdDeviation="5" flood-color="#000000" flood-opacity="0.3"/>')
    expect(svg).toMatch(/<path id="button"[^>]*fill="url\(#button-fill\)"[^>]*filter="url\(#button-shadow\)"/)
    expect(svg).toContain('<linearGradient id="bar-fill"')
    // The canvas keeps them: nothing here runs or fetches.
    const kept = sanitizeSvg(svg)
    expect(kept).toContain('feDropShadow')
    expect(kept).toContain('url(#button-shadow)')
    expect(lintSvgGeometry(svg).checks).toEqual([])
  })
})

describe('depth: round things at an angle and lines that run back', () => {
  it('draws a tilted circle as an ellipse, narrow along the way its axis leans', () => {
    const flat = disc([50, 50], 20).bounds()
    expect([flat.w, flat.h].map(Math.round)).toEqual([40, 40])
    const tilted = disc([50, 50], 20, { tilt: 60, lean: 90 }).bounds()
    expect([tilted.w, tilted.h].map(Math.round)).toEqual([40, 20])
    const sideways = disc([50, 50], 20, { tilt: 60, lean: 0 }).bounds()
    expect([sideways.w, sideways.h].map(Math.round)).toEqual([20, 40])
  })

  it('builds a knob whose visible side follows from its tilt alone', () => {
    const knob = cylinder([100, 100], 30, 20, { tilt: 30, lean: 90 })
    // The back face sits up the axis from the front by depth × sin(tilt).
    expect(knob.back.centre()[1]).toBeCloseTo(90, 1)
    expect(knob.front.centre()).toEqual([100, 100])
    // Seen from above, the wall shows above the front face and not below it.
    const [side, front] = [knob.side.bounds(), knob.front.bounds()]
    expect(side.y).toBeLessThan(front.y - 5)
    expect(side.y + side.h).toBeLessThanOrEqual(front.y + front.h + 0.5)
    // Face on, there is no side to see.
    expect(cylinder([100, 100], 30, 20, { tilt: 0 }).side.subpaths.length).toBe(0)
  })

  it('finds where parallel edges meet and names the edge that does not aim there', () => {
    const vp = [400, 50]
    const toward = (a, t) => [a, [a[0] + (vp[0] - a[0]) * t, a[1] + (vp[1] - a[1]) * t]]
    const good = vanishing([toward([0, 0], 0.3), toward([0, 100], 0.3), toward([20, 200], 0.3)])
    expect(good.point[0]).toBeCloseTo(400, 3)
    expect(good.point[1]).toBeCloseTo(50, 3)
    expect(good.worstOff).toBeLessThan(0.01)
    const bad = vanishing([toward([0, 0], 0.3), toward([0, 100], 0.3), [[20, 200], [140, 190]]])
    expect(bad.worst).toBe(2)
    expect(bad.worstOff).toBeGreaterThan(2)
    expect(vanishing([[[0, 0], [100, 0]], [[0, 50], [80, 50]]])).toMatchObject({ point: null, worstOff: 0 })
  })

  it('has an architect-style hand face for labels on a sketch', () => {
    const word = lettering('Fan 140mm', { face: 'architect-hand-400', size: 24, at: [10, 40] })
    expect(word.shape.bounds().w).toBeGreaterThan(80)
    expect(FACES).toContain('architect-hand-400')
  })
})

describe('a heavy drawing', () => {
  const wavy = fromPath('M10 10 C20 5 30 5 40 10 C45 20 45 30 40 40 L10 40 L10 10 Z M100.4 100.6 L90 80 L120 85')

  it('writes compact path data that draws exactly what the plain form draws', () => {
    const compact = wavy.d(1, { compact: true })
    expect(compact.length).toBeLessThan(wavy.d(1).length)
    expect(fromPath(compact).d(1)).toBe(wavy.d(1))
  })

  it('calms an outline through fewer points and keeps its ends and corners', () => {
    const points = Array.from({ length: 60 }, (_, i) => [i * 5, i < 30 ? 0.2 * Math.sin(i) : (i - 30) * 5])
    const line = smooth(points)
    const calm = line.calmed(1.5)
    expect(calm.subpaths[0].segs.length).toBeLessThan(10)
    expect(calm.points()[0]).toEqual(points[0])
    expect(calm.points().at(-1)).toEqual(points.at(-1))
    expect(calm.points().some(p => Math.abs(p[0] - 150) < 6 && Math.abs(p[1]) < 2)).toBe(true)
  })
})
