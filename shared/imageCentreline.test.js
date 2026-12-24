import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import { centrelinesToSvg, scaleCentrelines, traceCentrelines } from './imageCentreline.js'
import { flattenSeg, readPath } from './svgGeometry.js'
import { newShell } from '../src/runtime/canvas-bash.js'
import { CURVE_FIT_FILE, POLYBOOL_FILE, SVG_KIT_FILE, curveFitSource, imageStudyFiles, polyBoolSource, svgKitSource } from '../src/runtime/canvas-bash-script.js'

const PAPER = [253, 252, 251]
const INK = [26, 26, 26]

/** A blank picture with a pen: strokes of a given width along lines and circles. */
function sheet(width, height) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i += 1) data.set([...PAPER, 255], i * 4)
  const dot = (cx, cy, r) => {
    for (let y = Math.floor(cy - r); y <= cy + r; y += 1) {
      for (let x = Math.floor(cx - r); x <= cx + r; x += 1) {
        if (x >= 0 && y >= 0 && x < width && y < height && Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r) data.set([...INK, 255], (y * width + x) * 4)
      }
    }
  }
  const image = {
    data,
    width,
    height,
    line(a, b, w) {
      const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 2)
      for (let i = 0; i <= steps; i += 1) dot(a[0] + ((b[0] - a[0]) * i) / steps, a[1] + ((b[1] - a[1]) * i) / steps, w / 2)
      return image
    },
    ring(c, r, w) {
      for (let i = 0; i < 720; i += 1) dot(c[0] + r * Math.cos((i * Math.PI) / 360), c[1] + r * Math.sin((i * Math.PI) / 360), w / 2)
      return image
    },
    fill(x0, y0, w, h) {
      for (let y = y0; y < y0 + h; y += 1) for (let x = x0; x < x0 + w; x += 1) data.set([...INK, 255], (y * width + x) * 4)
      return image
    },
  }
  return image
}

const pointsOf = stroke => readPath(stroke.d).flatMap(sub => sub.segs.flatMap(seg => flattenSeg(seg, 6)))

describe('traceCentrelines', () => {
  it('gives one path down the middle of a stroke, and the width it was drawn at', () => {
    const traced = traceCentrelines(sheet(200, 100).line([20, 50], [180, 50], 6))
    expect(traced).toMatchObject({ width: 200, height: 100, moreStrokes: 0 })
    expect(traced.strokes).toHaveLength(1)
    expect(traced.lineWidth).toBeGreaterThan(4.5)
    expect(traced.lineWidth).toBeLessThan(7.5)
    const points = pointsOf(traced.strokes[0])
    for (const p of points) expect(Math.abs(p[1] - 50)).toBeLessThan(1.2)
    expect(Math.max(...points.map(p => p[0])) - Math.min(...points.map(p => p[0]))).toBeGreaterThan(145)
    expect(traced.strokes[0]).toMatchObject({ name: 's1', closed: false })
  })

  it('cuts strokes at a junction: a cross is four arms, or two lines passing through', () => {
    const traced = traceCentrelines(sheet(200, 200).line([30, 100], [170, 100], 5).line([100, 30], [100, 170], 5))
    expect(traced.strokes.length).toBeGreaterThanOrEqual(2)
    expect(traced.strokes.length).toBeLessThanOrEqual(4)
    // Every stroke is either level or upright, and together they reach all four ends.
    const all = traced.strokes.flatMap(pointsOf)
    expect(Math.min(...all.map(p => p[0]))).toBeLessThan(36)
    expect(Math.max(...all.map(p => p[0]))).toBeGreaterThan(164)
    expect(Math.min(...all.map(p => p[1]))).toBeLessThan(36)
    expect(Math.max(...all.map(p => p[1]))).toBeGreaterThan(164)
  })

  it('traces a ring as one closed stroke of a few smooth curves', () => {
    const traced = traceCentrelines(sheet(200, 200).ring([100, 100], 60, 6))
    expect(traced.strokes).toHaveLength(1)
    const [ring] = traced.strokes
    expect(ring.closed).toBe(true)
    expect(ring.d.endsWith(' Z')).toBe(true)
    const radii = pointsOf(ring).map(p => Math.hypot(p[0] - 100, p[1] - 100))
    expect(Math.min(...radii)).toBeGreaterThan(58)
    expect(Math.max(...radii)).toBeLessThan(62)
    expect(readPath(ring.d)[0].segs.length).toBeLessThanOrEqual(10)
  })

  it('keeps a stroke whole through the stub a junction leaves, and drops the stub', () => {
    // A long line with a short tick off its middle, shorter than twice the line's width.
    const traced = traceCentrelines(sheet(240, 100).line([20, 60], [220, 60], 6).line([120, 60], [120, 52], 6))
    expect(traced.strokes).toHaveLength(1)
    const points = pointsOf(traced.strokes[0])
    expect(Math.max(...points.map(p => p[0])) - Math.min(...points.map(p => p[0]))).toBeGreaterThan(185)
  })

  it('leaves a filled area out: it has no centre line', () => {
    const traced = traceCentrelines(sheet(240, 160).line([20, 30], [220, 30], 5).fill(60, 70, 120, 70))
    expect(traced.strokes).toHaveLength(1)
    expect(traced.strokes[0].box.y).toBeLessThan(40)
  })

  it('writes an SVG drawn at the measured width, and scales to the full picture', () => {
    const traced = traceCentrelines(sheet(200, 100).line([20, 50], [180, 50], 6))
    const svg = centrelinesToSvg(traced)
    expect(svg).toContain(`stroke-width="${traced.lineWidth}" stroke-linecap="round"`)
    expect(svg).toContain('fill="none"')
    const full = scaleCentrelines(traced, 2)
    expect(full).toMatchObject({ width: 400, height: 200, lineWidth: Math.round(traced.lineWidth * 20) / 10 })
    expect(full.strokes[0].box.w).toBe(traced.strokes[0].box.w * 2)
    expect(scaleCentrelines(traced, 1)).toBe(traced)
  })
})

describe("a line drawing on the board, taken apart in Em's sandbox", () => {
  const drawingOnBoard = () => {
    const picture = sheet(240, 200).ring([70, 100], 40, 5).line([140, 60], [220, 60], 5).line([140, 140], [220, 140], 5)
    const png = new PNG({ width: 240, height: 200 })
    png.data = Buffer.from(picture.data)
    return { id: 'art', type: 'image', props: { src: `data:image/png;base64,${PNG.sync.write(png).toString('base64')}` } }
  }

  it('mounts the centre lines beside the measurement and the trace', () => {
    expect(Object.keys(imageStudyFiles([drawingOnBoard()], null))).toEqual([
      '/canvases/_images/art.measure.txt', '/canvases/_images/art.first.mjs', '/canvases/_images/art.lines.json', '/canvases/_images/art.trace.json',
    ])
  })

  it('lets a kit program redraw it clean at one width, chunk by chunk', async () => {
    const program = `import { lines, drawing, merge, stage, INK } from '/canvases/_lib/svgkit.mjs'
const art = lines('/canvases/_images/art.lines.json')
const pen = { stroke: INK, strokeWidth: art.lineWidth, linecap: 'round', linejoin: 'round' }
const d = drawing({ width: art.width, height: art.height })
d.part('ring', merge(art.inBox({ x: 0, y: 0, w: 120, h: 200 }).map(s => s.shape)), pen)
d.part('rules', merge(art.inBox({ x: 120, y: 0, w: 120, h: 200 }).map(s => s.shape)), pen)
console.log(art.strokes.length, art.inBox({ x: 120, y: 0, w: 120, h: 200 }).length, art.lineWidth > 3)
stage(d)
`
    const shell = newShell({
      [SVG_KIT_FILE]: svgKitSource, [POLYBOOL_FILE]: polyBoolSource, [CURVE_FIT_FILE]: curveFitSource,
      ...imageStudyFiles([drawingOnBoard()], null), '/canvases/_work/clean.mjs': program,
    })
    const result = await shell.exec('js-exec /canvases/_work/clean.mjs && cat /canvases/_work/changes.json')
    expect(result.stderr).toBe('')
    const [counts, staged] = result.stdout.split('\n')
    expect(counts).toBe('3 2 true')
    const { source } = JSON.parse(staged).changes[0]
    expect(source).toMatch(/<path id="ring" d="M[^"]+ Z" fill="none" stroke="#1A1A1A" stroke-width="[\d.]+" stroke-linecap="round" stroke-linejoin="round"\/>/)
    expect(source).toContain('<path id="rules"')
  })
})
