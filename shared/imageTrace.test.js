import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import { scaleTrace, traceImage, traceToSvg } from './imageTrace.js'
import { flattenSeg, readPath } from './svgGeometry.js'
import { compareImages } from './imageMeasure.js'
import { newShell } from '../src/runtime/canvas-bash.js'
import { CURVE_FIT_FILE, POLYBOOL_FILE, SVG_KIT_FILE, curveFitSource, imageStudyFiles, polyBoolSource, svgKitSource } from '../src/runtime/canvas-bash-script.js'

const PAPER = [253, 252, 251]
const INK = [26, 26, 26]
const RED = [239, 64, 44]

/** A blank picture with painters, each pixel hard-edged unless `soft` blends the rim. */
function canvas(width, height, background = PAPER) {
  const data = new Uint8ClampedArray(width * height * 4)
  const put = (x, y, rgb) => { if (x >= 0 && y >= 0 && x < width && y < height) data.set([...rgb, 255], (y * width + x) * 4) }
  const get = (x, y) => [...data.slice((y * width + x) * 4, (y * width + x) * 4 + 3)]
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) put(x, y, background)
  const image = {
    data,
    width,
    height,
    rect(x0, y0, w, h, colour) {
      for (let y = y0; y < y0 + h; y += 1) for (let x = x0; x < x0 + w; x += 1) put(x, y, colour)
      return image
    },
    /** A disc with an antialiased rim: each rim pixel is mixed by how much of it the disc covers. */
    disc(cx, cy, r, colour) {
      for (let y = Math.floor(cy - r - 1); y <= cy + r + 1; y += 1) {
        for (let x = Math.floor(cx - r - 1); x <= cx + r + 1; x += 1) {
          const cover = Math.max(0, Math.min(1, r + 0.5 - Math.hypot(x + 0.5 - cx, y + 0.5 - cy)))
          if (cover > 0) put(x, y, get(x, y).map((v, c) => v + (colour[c] - v) * cover))
        }
      }
      return image
    },
  }
  return image
}

const pointsOf = d => readPath(d).map(sub => sub.segs.flatMap(seg => flattenSeg(seg, 6)))
const radii = (points, centre) => points.map(p => Math.hypot(p[0] - centre[0], p[1] - centre[1]))

describe('traceImage', () => {
  it('traces a box of pixels as its four exact corners', () => {
    const traced = traceImage(canvas(120, 80).rect(20, 10, 60, 40, INK))
    expect(traced).toMatchObject({ width: 120, height: 80, background: '#FDFCFB', moreRegions: 0 })
    expect(traced.regions).toHaveLength(1)
    expect(traced.regions[0]).toMatchObject({ name: 'r1', colour: '#1A1A1A', area: 2400, box: { x: 20, y: 10, w: 60, h: 40 } })
    expect(traced.regions[0].d).toBe('M20 10 L80 10 L80 50 L20 50 Z')
  })

  it('traces a soft-edged disc as a round outline of the right size, in a handful of curves', () => {
    const traced = traceImage(canvas(200, 200).disc(100, 100, 60, RED))
    expect(traced.regions).toHaveLength(1)
    const [outline] = pointsOf(traced.regions[0].d)
    const r = radii(outline, [100, 100])
    expect(Math.min(...r)).toBeGreaterThan(58.8)
    expect(Math.max(...r)).toBeLessThan(61.2)
    expect(readPath(traced.regions[0].d)[0].segs.length).toBeLessThanOrEqual(12)
  })

  it('keeps a hole as a second outline, so a ring fills as a ring', () => {
    const traced = traceImage(canvas(200, 200).disc(100, 100, 70, INK).disc(100, 100, 40, PAPER))
    expect(traced.regions).toHaveLength(1)
    const [outer, hole] = pointsOf(traced.regions[0].d)
    expect(Math.min(...radii(outer, [100, 100]))).toBeGreaterThan(68.5)
    expect(Math.max(...radii(hole, [100, 100]))).toBeLessThan(41.5)
  })

  it('gives two touching patches one shared edge, exactly', () => {
    const traced = traceImage(canvas(140, 80).rect(20, 20, 50, 40, INK).rect(70, 20, 50, 40, RED))
    expect(traced.regions.map(region => region.d)).toEqual([
      'M20 20 L70 20 L70 60 L20 60 Z',
      'M70 20 L120 20 L120 60 L70 60 Z',
    ])
  })

  it('keeps a real corner sharp and the curve between corners smooth', () => {
    // A slice of pie: two straight edges meeting at the centre, and an arc.
    const picture = canvas(200, 200)
    for (let y = 0; y < 200; y += 1) {
      for (let x = 0; x < 200; x += 1) {
        const [dx, dy] = [x + 0.5 - 40, y + 0.5 - 160]
        if (Math.hypot(dx, dy) <= 120 && dx >= 0 && dy <= 0) picture.rect(x, y, 1, 1, INK)
      }
    }
    const [sub] = readPath(traceImage(picture).regions[0].d)
    const corners = sub.segs.map(seg => seg.a).filter(p => [[40, 160], [160, 160], [40, 40]].some(c => Math.hypot(p[0] - c[0], p[1] - c[1]) < 2.5))
    expect(corners.length).toBeGreaterThanOrEqual(3)
    expect(sub.segs.length).toBeLessThanOrEqual(10)
  })

  it('folds compression specks and soft-edge bands into the colours they belong to', () => {
    const picture = canvas(200, 120).rect(40, 30, 100, 60, INK)
    // A near-paper speck in the open, and a grey band along the box's right edge.
    picture.rect(160, 20, 4, 4, [240, 236, 232]).rect(140, 30, 2, 60, [140, 139, 138])
    const traced = traceImage(picture)
    expect(traced.regions).toHaveLength(1)
    expect(traced.regions[0].colour).toBe('#1A1A1A')
  })

  it('keeps a small mark whose colour really differs from its surroundings', () => {
    const traced = traceImage(canvas(200, 120).rect(40, 30, 100, 60, PAPER).rect(60, 50, 8, 8, INK))
    expect(traced.regions.map(region => region.area)).toEqual([64])
  })

  it('redraws to within a few percent of the picture it traced', () => {
    const picture = canvas(240, 160).disc(80, 80, 50, INK).disc(80, 80, 20, PAPER).disc(170, 90, 36, RED).rect(150, 20, 60, 14, INK)
    const svg = traceToSvg(traceImage(picture))
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160" viewBox="0 0 240 160">')).toBe(true)
    expect((svg.match(/<path /g) || []).length).toBe(3)
    // Rasterise the trace by point-in-path and compare with the picture.
    const redraw = canvas(240, 160)
    for (const region of traceImage(picture).regions) {
      const rings = pointsOf(region.d)
      const colour = [1, 3, 5].map(i => parseInt(region.colour.slice(i, i + 2), 16))
      for (let y = region.box.y; y < region.box.y + region.box.h; y += 1) {
        for (let x = region.box.x; x < region.box.x + region.box.w; x += 1) {
          const inside = rings.reduce((odd, ring) => (pointIn(ring, x + 0.5, y + 0.5) ? !odd : odd), false)
          if (inside) redraw.rect(x, y, 1, 1, colour)
        }
      }
    }
    expect(compareImages(picture, redraw).shape).toBeGreaterThan(94)
  })
})

function pointIn(ring, x, y) {
  let odd = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [a, b] = [ring[i], ring[j]]
    if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) odd = !odd
  }
  return odd
}

describe('scaleTrace', () => {
  it('reports a trace taken on a half-size copy in the full picture\'s pixels', () => {
    const small = traceImage(canvas(60, 40).rect(10, 5, 30, 20, INK))
    const full = scaleTrace(small, 2)
    expect(full).toMatchObject({ width: 120, height: 80 })
    expect(full.regions[0]).toMatchObject({ area: 2400, box: { x: 20, y: 10, w: 60, h: 40 }, d: 'M20 10 L80 10 L80 50 L20 50 Z' })
    expect(scaleTrace(small, 1)).toBe(small)
  })
})

describe("a picture on the board, studied in Em's sandbox", () => {
  const toPng = (picture) => {
    const png = new PNG({ width: picture.width, height: picture.height })
    png.data = Buffer.from(picture.data)
    return `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`
  }
  const picture = { id: 'shape:pic 1', type: 'image', props: { src: toPng(canvas(200, 120).rect(20, 30, 80, 60, INK).disc(150, 60, 25, RED)) } }

  it('mounts a measurement and a trace for each picture, and nothing for other items', () => {
    const files = imageStudyFiles([picture, { id: 'note', type: 'note', props: {} }], null)
    expect(Object.keys(files)).toEqual(['/canvases/_images/shape_pic_1.measure.txt', '/canvases/_images/shape_pic_1.first.mjs', '/canvases/_images/shape_pic_1.lines.json', '/canvases/_images/shape_pic_1.trace.json'])
  })

  it('lets a kit program read the measurement and build on the traced shapes', async () => {
    const program = `import { traced, drawing, offset, stage } from '/canvases/_lib/svgkit.mjs'
const pic = traced('/canvases/_images/shape_pic_1.trace.json')
const d = drawing({ width: pic.width, height: pic.height })
d.part('box', pic.ofColour('#1A1A1A')[0])
d.part('dot', offset(pic.at(150, 60).shape, 4), { fill: pic.at(150, 60).colour })
console.log(pic.regions.map(r => r.name + ' ' + r.colour).join(', '))
stage(d)
`
    const shell = newShell({
      [SVG_KIT_FILE]: svgKitSource, [POLYBOOL_FILE]: polyBoolSource, [CURVE_FIT_FILE]: curveFitSource,
      ...imageStudyFiles([picture], null), '/canvases/_work/redraw.mjs': program,
    })
    const result = await shell.exec('cat /canvases/_images/shape_pic_1.measure.txt; js-exec /canvases/_work/redraw.mjs && cat /canvases/_work/changes.json')
    expect(result.stderr).toBe('')
    const out = result.stdout.split('\n')
    // The way to start (the saved first version) comes before the measurement itself.
    expect(out[0]).toMatch(/^first version\. It is saved as \/canvases\/_images\/shape_pic_1\.first\.mjs/)
    const [first, second, third, fourth] = out.slice(out.findIndex(line => line.startsWith('picture ')))
    // The measurement ends by saying where the way to use it is; the program's own two lines follow.
    const guide = out.findIndex(line => line.startsWith('To redraw from this: cat /canvases/_lib/guides/redraw.md'))
    expect(guide).toBeGreaterThan(3)
    const [regions, staged] = out.slice(guide + 1)
    expect(first).toBe('picture 200×120, background #FDFCFB')
    expect(second).toMatch(/^colours: #1A1A1A 20%, #EF402C /)
    expect(third).toMatch(/^r1 #1A1A1A box 20,30 80×60 centre 60,60 fill 1 outline /)
    expect(fourth).toMatch(/^r2 #EF402C box 12[45],3[45] 5[01]×5[01] centre 150,60 circle r 25/)
    expect(regions).toBe('r1 #1A1A1A, r2 #EF402C')
    const { source } = JSON.parse(staged).changes[0]
    expect(source).toContain('<path id="box" d="M20 30 L100 30 L100 90 L20 90 Z"')
    expect(source).toContain('<path id="dot"')
  })

  it('says so, in the file, when a picture cannot be read', async () => {
    const bytes = Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1').toString('base64')
    const webp = { id: 'w', type: 'image', props: { src: `data:image/webp;base64,${bytes}` } }
    const files = imageStudyFiles([webp], null)
    // It says what the picture is and what the person can do, so Em can pass that on.
    expect(await files['/canvases/_images/w.measure.txt']()).toMatch(/^this picture is a WebP file, which cannot be studied here: only PNG and JPEG .* paste it again as a PNG or JPEG/)
    expect(JSON.parse(await files['/canvases/_images/w.trace.json']()).error).toMatch(/cannot be studied here/)
    const linked = imageStudyFiles([{ id: 'l', type: 'image', props: { src: 'https://example.com/a.png' } }], null)
    expect(await linked['/canvases/_images/l.measure.txt']()).toMatch(/^this picture is linked from the web/)
  })
})

describe('a photograph of ink on paper', () => {
  /** Grey paper with grain and a light falloff, a dark ring, and a line that fades to pale along its length. */
  function photo() {
    const [width, height] = [240, 200]
    const picture = canvas(width, height)
    let seed = 7
    const noise = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed / 2147483648 - 0.5) * 22 }
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const paper = 225 - x * 0.25 + noise()
        const onRing = Math.abs(Math.hypot(x + 0.5 - 90, y + 0.5 - 100) - 60) <= 2.5
        const onLine = Math.abs(y - 100) <= 2 && x >= 150 && x < 225
        // The line starts dark where it leaves the ring and pales toward its end.
        const ink = onRing ? 40 + noise() : onLine ? 60 + (x - 150) * 1.1 + noise() : null
        const v = Math.max(0, Math.min(255, ink ?? paper))
        picture.rect(x, y, 1, 1, [v, v, v])
      }
    }
    return picture
  }

  it('traces the ink as whole lines, grain and shading left out', () => {
    const traced = traceImage(photo())
    // One ring with its tail, not a dozen grey fragments.
    expect(traced.regions.length).toBeLessThanOrEqual(2)
    const [ink] = traced.regions
    expect(ink.box.x).toBeLessThan(32)
    // The pale end of the line is followed because it joins the dark part.
    expect(ink.box.x + ink.box.w).toBeGreaterThan(210)
    expect(parseInt(ink.colour.slice(1, 3), 16)).toBeLessThanOrEqual(40)
  })

  it('leaves flat artwork with a few greys to the colour reading', () => {
    const chart = canvas(200, 100).rect(20, 20, 40, 60, [136, 136, 136]).rect(80, 20, 40, 60, INK)
    expect(traceImage(chart).regions.map(region => region.colour)).toEqual(['#888888', '#1A1A1A'])
  })
})
