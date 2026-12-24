import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import { traceCentrelines } from './imageCentreline.js'
import { inkLabels, labelPicture } from './imageMeasure.js'
import { imageStudyFiles, runKitProgram, setStudyPart } from '../src/runtime/canvas-bash-script.js'
import { asJsExec } from '../src/runtime/canvas-bash.js'
import { buildSceneGraph } from '../server/agent-v2/scene/sceneContract.js'

/** A picture to draw on: discs and straight lines of any colour on a paper colour. */
function sheet(width, height, paper = [253, 252, 251]) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i += 1) data.set([...paper, 255], i * 4)
  const image = {
    data,
    width,
    height,
    disc(cx, cy, r, colour = [26, 26, 26]) {
      for (let y = Math.floor(cy - r); y <= cy + r; y += 1) for (let x = Math.floor(cx - r); x <= cx + r; x += 1) if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r) data.set([...colour, 255], (y * width + x) * 4)
      return image
    },
    line(a, b, w, colour) {
      const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 2)
      for (let i = 0; i <= steps; i += 1) image.disc(a[0] + ((b[0] - a[0]) * i) / steps, a[1] + ((b[1] - a[1]) * i) / steps, w / 2, colour)
      return image
    },
  }
  return image
}

const asShape = (image, id = 'pic') => {
  const png = new PNG({ width: image.width, height: image.height })
  png.data.set(image.data)
  return { id, type: 'image', x: 0, y: 0, w: image.width, h: image.height, props: { src: `data:image/png;base64,${PNG.sync.write(png).toString('base64')}` } }
}

describe('a stippled texture', () => {
  it('is kept as dots, apart from the strokes', () => {
    const image = sheet(200, 120).line([10, 100], [190, 100], 4)
    for (let i = 0; i < 24; i += 1) image.disc(20 + (i % 8) * 20, 20 + Math.floor(i / 8) * 20, 2.5)
    const study = traceCentrelines(image)
    expect(study.dots).toHaveLength(24)
    expect(study.dots[0][2]).toBeGreaterThan(1.5)
    expect(study.strokes).toHaveLength(1)
    expect(study.strokes[0].length).toBeGreaterThan(150)
  })
})

describe('a pencil line beside a pen line', () => {
  it('is line work although it is grey, and a grey area is not', () => {
    const grey = [128, 124, 118]
    const image = sheet(240, 160, [249, 237, 222]).line([20, 20], [220, 20], 3).line([20, 60], [220, 70], 2, grey)
    for (let y = 100; y < 150; y += 1) for (let x = 40; x < 200; x += 1) image.data.set([194, 190, 184, 255], (y * image.width + x) * 4)
    const { palette, background } = labelPicture(image)
    const isInk = inkLabels(palette, background)
    const near = rgb => palette.findIndex(entry => Math.hypot(...entry.rgb.map((v, i) => v - rgb[i])) < 30)
    expect(isInk(near(grey))).toBe(true)
    expect(isInk(near([194, 190, 184]))).toBe(false)
    expect(traceCentrelines(image).strokes.length).toBeGreaterThanOrEqual(2)
  })

  it('gives each stroke the colour it was drawn in', () => {
    const image = sheet(240, 120).line([20, 30], [220, 30], 4).line([20, 80], [220, 80], 4, [30, 150, 200])
    const colours = new Set(traceCentrelines(image).strokes.map(stroke => stroke.colour))
    expect(colours.size).toBe(2)
  })
})

describe('the part of a picture Em is redrawing', () => {
  it('has its own study, in its own pixels, ending in a first version that runs', async () => {
    const image = sheet(300, 200).line([20, 20], [280, 20], 4).line([160, 80], [260, 80], 4).line([160, 80], [160, 180], 4)
    const shape = asShape(image)
    expect(Object.keys(imageStudyFiles([shape], null)).some(name => name.includes('.part.'))).toBe(false)
    setStudyPart('pic', { x: 140, y: 60, w: 140, h: 130 })
    try {
      const files = imageStudyFiles([shape], null)
      const measure = await files['/canvases/_images/pic.part.measure.txt']()
      expect(measure.split('\n')[0]).toContain('part 140,60 140×130 of picture pic')
      expect(measure).toContain('picture 140×130')
      const lines = JSON.parse(await files['/canvases/_images/pic.part.lines.json']())
      expect(lines.width).toBe(140)
      // The long line across the top of the whole picture is outside the part.
      expect(lines.strokes.every(stroke => stroke.box.w <= 110)).toBe(true)
      const rows = measure.split('\n')
      expect(rows[1]).toMatch(/^first version/)
      const program = files['/canvases/_images/pic.part.first.mjs']
      const drawn = await runKitProgram({ program, shapes: [shape] })
      expect(drawn.error).toBeUndefined()
      expect(drawn.svg).toContain('data-redraws-crop="140 60 140 130"')
    } finally {
      setStudyPart('pic', null)
    }
  })
})

describe('the things in a picture', () => {
  it('are told apart in the measure, and one can be left out of the study in one move', async () => {
    const image = sheet(400, 200).line([20, 40], [160, 40], 4).line([20, 40], [20, 160], 4).line([20, 160], [160, 160], 4).line([300, 60], [380, 60], 4).line([300, 70], [380, 70], 4)
    const shape = asShape(image)
    const measure = await imageStudyFiles([shape], null)['/canvases/_images/pic.measure.txt']()
    const things = measure.split('\n').filter(row => /^t\d+ box/.test(row))
    expect(things).toHaveLength(2)
    expect(things[0]).toMatch(/^t1 box \{ x: \d+, y: \d+, w: 1[3-5]\d, h: 1[1-3]\d \}/)
    const program = [
      "import { lines, drawing, stage, INK } from '/canvases/_lib/svgkit.mjs'",
      "const all = lines('/canvases/_images/pic.lines.json')",
      'const note = { x: 280, y: 40, w: 120, h: 60 }',
      'const [art, only] = [all.except(note), all.only(note)]',
      "if (!(art.strokes.length && only.strokes.length) || art.strokes.length + only.strokes.length !== all.strokes.length) throw new Error('split: ' + [all.strokes.length, art.strokes.length, only.strokes.length])",
      "if (art.strokes.some(stroke => stroke.box.x > 250)) throw new Error('the note is still there')",
      'const d = drawing({ width: all.width, height: all.height })',
      "d.part('lines', art.shape, { stroke: INK, strokeWidth: art.lineWidth })",
      'stage(d)',
    ].join('\n')
    expect((await runKitProgram({ program, shapes: [shape] })).error).toBeUndefined()
  })
})

describe('true lines', () => {
  it('draws a box as straight lines, a ring as a true circle, and sorts lines by weight', async () => {
    const image = sheet(320, 200).line([30, 30], [150, 31], 3).line([150, 31], [151, 150], 3).line([151, 150], [30, 149], 3).line([30, 149], [30, 30], 3)
    for (let i = 0; i < 720; i += 1) image.disc(240 + 40 * Math.cos((i * Math.PI) / 360), 100 + 40 * Math.sin((i * Math.PI) / 360), 3.5)
    const program = [
      "import { lines, drawing, stage, INK } from '/canvases/_lib/svgkit.mjs'",
      "const art = lines('/canvases/_images/pic.lines.json')",
      'const all = art.true(art.strokes)',
      "const kinds = all.map(line => line.kind).sort().join()",
      "if (!kinds.includes('round') || !kinds.includes('straight')) throw new Error('kinds: ' + kinds)",
      "const curved = all.filter(line => line.kind === 'straight').flatMap(line => line.shape.subpaths.flatMap(sub => sub.segs)).filter(seg => seg.c1)",
      "if (curved.length) throw new Error('a straight line has a curve in it')",
      'const weights = art.pen(all)',
      "if (weights.length !== 2 || !(weights[0].width > weights[1].width)) throw new Error('weights: ' + weights.map(w => w.width))",
      'const d = drawing({ width: art.width, height: art.height })',
      "weights.forEach((line, i) => d.part(`lines-${i + 1}`, line.shape, { stroke: INK, strokeWidth: line.width }))",
      'stage(d)',
    ].join('\n')
    const drawn = await runKitProgram({ program, shapes: [asShape(image)] })
    expect(drawn.error).toBeUndefined()
    expect(drawn.svg).toContain('id="lines-2"')
  })

  it('writes a drawing too heavy for a board item with fewer decimals, and says so when it still cannot fit', async () => {
    const program = n => [
      "import { drawing, stage, smooth, INK } from '/canvases/_lib/svgkit.mjs'",
      'const d = drawing({ width: 400, height: 400 })',
      `for (let i = 0; i < ${n}; i += 1) d.part('p' + i, smooth(Array.from({ length: 40 }, (_, k) => [k * 9.123 + i * 0.317, 200 + 150 * Math.sin(k * 1.317 + i)])), { stroke: INK })`,
      'stage(d)',
    ].join('\n')
    const fits = await runKitProgram({ program: program(50), shapes: [] })
    expect(fits.error).toBeUndefined()
    expect(fits.svg.length).toBeLessThanOrEqual(100_000)
    const heavy = await runKitProgram({ program: program(400), shapes: [] })
    expect(heavy.error).toMatch(/a board item holds/)
  })
})

describe('a second try at a redraw', () => {
  const program = extra => [
    "import { drawing, stage, circle, INK } from '/canvases/_lib/svgkit.mjs'",
    "const d = drawing({ width: 100, height: 100, redraws: 'pic' })",
    "d.part('ring', circle([50, 50], 30), { stroke: INK })",
    `stage(d${extra})`,
  ].join('\n')

  it('replaces the redraw already on the board, unless another is asked for', async () => {
    const first = await runKitProgram({ program: program(''), shapes: [] })
    expect(first.updates).toBeNull()
    const standing = { id: 'em-first', type: 'computed', x: 0, y: 0, w: 100, h: 100, props: { renderer: 'svg', source: first.svg } }
    const second = await runKitProgram({ program: program(''), shapes: [standing] })
    expect(second.updates).toBe('em-first')
    const other = await runKitProgram({ program: program(', { another: true }'), shapes: [standing] })
    expect(other.updates).toBeNull()
  })

  it('runs node as js-exec, with inline code as a module', () => {
    expect(asJsExec("node -e 'x'")).toBe("js-exec -m -c 'x'")
    expect(asJsExec("cat a && js-exec -c 'import x'")).toBe("cat a && js-exec -m -c 'import x'")
    expect(asJsExec('cd /canvases; node _work/a.mjs')).toBe('cd /canvases; js-exec _work/a.mjs')
    expect(asJsExec('grep node file.js')).toBe('grep node file.js')
  })
})

describe('a picture kept as a data: URL', () => {
  it('is described by its kind, never by its bytes', () => {
    const src = `data:image/png;base64,${'A'.repeat(5000)}`
    const scene = buildSceneGraph({ shapes: { pic: { id: 'pic', type: 'image', x: 0, y: 0, w: 10, h: 10, props: { src } }, jpg: { id: 'jpg', type: 'image', x: 20, y: 0, w: 10, h: 10, props: { src: 'a6-asset://abc/photo.JPG?x=1' } } }, camera: { x: 0, y: 0, zoom: 1 }, pages: {} })
    const byId = Object.fromEntries(scene.shapes.map(shape => [shape.id, shape]))
    expect(byId.pic.format).toBe('png')
    expect(byId.jpg.format).toBe('jpg')
    expect(JSON.stringify(byId.pic).length).toBeLessThan(600)
  })
})
