import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import { closenessLine, redrawCropOf, redrawNotes, redrawTargetOf } from './redraw-closeness.js'
import { parseColour, rasterSvg } from '../../shared/svgRaster.js'
import { compareImages, worstAreas } from '../../shared/imageMeasure.js'
import { circle, drawing, rect } from '../../shared/svgKit.js'
import { createEditResultTracker, editResultLines } from '../../server/agent-v2/scene/editResult.js'

const INK = [26, 26, 26]
const at = (image, x, y) => [...image.data.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)]

/** A 200×120 picture on the board: a dark box at the left, a red disc at the right. */
function picture() {
  const png = new PNG({ width: 200, height: 120 })
  for (let y = 0; y < 120; y += 1) {
    for (let x = 0; x < 200; x += 1) {
      const inBox = x >= 20 && x < 100 && y >= 30 && y < 90
      const inDisc = Math.hypot(x + 0.5 - 150, y + 0.5 - 60) <= 25
      png.data.set(inBox ? [...INK, 255] : inDisc ? [239, 64, 44, 255] : [253, 252, 251, 255], (y * 200 + x) * 4)
    }
  }
  return { id: 'pic', type: 'image', props: { src: `data:image/png;base64,${PNG.sync.write(png).toString('base64')}` } }
}

const redraw = (build, redraws = 'pic') => {
  const d = drawing({ width: 200, height: 120, redraws })
  build(d)
  return { id: 'g', type: 'computed', x: 0, y: 0, w: 200, h: 120, props: { renderer: 'svg', source: d.toSvg({ program: '// drawn' }) } }
}
const faithful = d => d.part('box', rect(20, 30, 80, 60)).part('dot', circle([150, 60], 25), { fill: '#EF402C' })
const boxOnly = d => d.part('box', rect(20, 30, 80, 60))

describe('rasterSvg', () => {
  it('paints fills and strokes in order, at the size asked', () => {
    const svg = drawing({ width: 100, height: 60 })
      .part('plate', rect(10, 10, 60, 40), { fill: '#EF402C' })
      .part('ring', circle([70, 30], 15), { stroke: '#1A1A1A', strokeWidth: 4 })
      .toSvg()
    const image = rasterSvg(svg)
    expect(image).toMatchObject({ width: 100, height: 60 })
    expect(at(image, 20, 30)).toEqual([239, 64, 44])
    expect(at(image, 5, 5)).toEqual([253, 252, 251])
    // The ring's stroke is ink on its rim; inside it the plate still shows.
    expect(at(image, 85, 30)).toEqual([26, 26, 26])
    expect(at(image, 65, 30)).toEqual([239, 64, 44])
    expect(rasterSvg(svg, { width: 200 })).toMatchObject({ width: 200, height: 120 })
    expect(rasterSvg('<svg><path d="M0 0L4 4"/></svg>')).toBeNull()
  })

  it('leaves a hole open under both fill rules', () => {
    const holed = fillRule => drawing({ width: 100, height: 100 }).part('plate', rect(10, 10, 80, 80).and(circle([50, 50], 20)), { fillRule }).toSvg()
    expect(at(rasterSvg(holed('evenodd')), 50, 50)).toEqual([253, 252, 251])
    expect(at(rasterSvg(holed('evenodd')), 20, 20)).toEqual([26, 26, 26])
    // The same two outlines wound the same way fill solid under the default rule.
    expect(at(rasterSvg(holed(undefined)), 50, 50)).toEqual([26, 26, 26])
  })

  it('reads the colours the kit writes, and nothing it cannot', () => {
    expect(parseColour('#C85A32')).toEqual([200, 90, 50])
    expect(parseColour('#fff')).toEqual([255, 255, 255])
    expect(parseColour('rgb(1, 2, 3)')).toEqual([1, 2, 3])
    expect(parseColour('none')).toBeNull()
    expect(parseColour('url(#grad)')).toBeNull()
  })
})

describe('worstAreas', () => {
  it('names the third of the picture that holds most of the missing ink', () => {
    const [reference, candidate] = [rasterSvg(redraw(faithful).props.source), rasterSvg(redraw(boxOnly).props.source)]
    const result = compareImages(reference, candidate, { tolerance: 2 })
    expect(worstAreas(result.diff, 200, 120)).toEqual({ missing: 'the right', extra: null })
    expect(worstAreas(compareImages(reference, reference).diff, 200, 120)).toEqual({ missing: null, extra: null })
  })
})

describe('redrawNotes', () => {
  it('reads which picture a drawing says it redraws', () => {
    expect(redrawTargetOf(redraw(faithful).props.source)).toBe('pic')
    expect(redrawTargetOf(redraw(faithful, null).props.source)).toBeNull()
    expect(redrawTargetOf('<svg viewBox="0 0 4 4"><g data-redraws="x"/></svg>')).toBeNull()
  })

  it('says a faithful redraw matches, and where an unfinished one misses', async () => {
    const pic = picture()
    expect(await redrawNotes({ before: { pic }, after: { pic, g: redraw(faithful) }, items: ['g'] })).toEqual([
      'redraw g against picture pic: matches 100% of the ink',
    ])
    const [line] = await redrawNotes({ before: { pic }, after: { pic, g: redraw(boxOnly) }, items: ['g'] })
    expect(line).toMatch(/^redraw g against picture pic: matches 7\d% of the ink; 2\d% of the picture's ink is missing, most of it the right$/)
  })

  it('says nothing for a drawing that names no picture, an unchanged one, or a picture that is gone', async () => {
    const pic = picture()
    const g = redraw(boxOnly)
    expect(await redrawNotes({ before: { pic }, after: { pic, g: redraw(boxOnly, null) }, items: ['g'] })).toEqual([])
    expect(await redrawNotes({ before: { pic, g }, after: { pic, g: { ...g, x: 40 } }, items: ['g'] })).toEqual([])
    expect(await redrawNotes({ before: {}, after: { g }, items: ['g'] })).toEqual([])
  })

  it('writes the line plainly', () => {
    expect(closenessLine('g', 'pic', { shape: 88.4, missing: 9.2, extra: 0.4, areas: { missing: 'the top left', extra: null } }))
      .toBe("redraw g against picture pic: matches 88% of the ink; 9% of the picture's ink is missing, most of it the top left")
  })
})

describe("the edit's answer", () => {
  it('carries the closeness line when an edit draws a redraw', async () => {
    const pic = picture()
    const boards = [{ pic }, { pic, g: redraw(boxOnly) }]
    const tracker = createEditResultTracker({
      readBoard: async () => boards.shift(),
      notesFor: edit => redrawNotes({ ...edit, vaultRoot: null }),
    })
    const answer = await tracker.run({ name: 'canvas_bash_apply', arguments: {} }, async () => ({ success: true, createdIds: ['g'] }))
    expect(answer.result.notes).toHaveLength(1)
    const lines = editResultLines(answer.result)
    expect(lines.find(line => line.startsWith('redraw g against picture pic'))).toMatch(/matches 7\d% of the ink/)
  })

  it('stands without notes when none apply, or when working them out fails', async () => {
    const run = async (notesFor) => {
      const boards = [{}, { n: { id: 'n', type: 'note', x: 0, y: 0, w: 200, h: 200, props: { text: 'hi' } } }]
      const tracker = createEditResultTracker({ readBoard: async () => boards.shift(), notesFor })
      return tracker.run({ name: 'change_board', arguments: {} }, async () => ({ success: true, createdIds: ['n'] }))
    }
    expect((await run(async () => [])).result.notes).toBeUndefined()
    expect((await run(async () => { throw new Error('vault unreachable') })).result.items).toHaveLength(1)
  })
})

describe('chunks: each named part on its own', () => {
  /** A 240×200 face: a dark ring for the head and two small dark eyes. */
  function face() {
    const png = new PNG({ width: 240, height: 200 })
    for (let y = 0; y < 200; y += 1) {
      for (let x = 0; x < 240; x += 1) {
        const onHead = Math.abs(Math.hypot(x + 0.5 - 120, y + 0.5 - 100) - 80) <= 3
        const inEye = Math.hypot(x + 0.5 - 90, y + 0.5 - 90) <= 9 || Math.hypot(x + 0.5 - 150, y + 0.5 - 90) <= 9
        png.data.set(onHead || inEye ? [...INK, 255] : [253, 252, 251, 255], (y * 240 + x) * 4)
      }
    }
    return { id: 'pic', type: 'image', props: { src: `data:image/png;base64,${PNG.sync.write(png).toString('base64')}` } }
  }
  const faceRedraw = (eyeY, options = {}) => {
    const d = drawing({ width: 240, height: 200, redraws: 'pic', ...options })
    d.part('head', circle([120, 100], 80), { stroke: '#1A1A1A', strokeWidth: 6 })
    d.part('left-eye', circle([90, eyeY], 9)).part('right-eye', circle([150, eyeY], 9))
    return { id: 'g', type: 'computed', props: { renderer: 'svg', source: d.toSvg() } }
  }

  it('names the part that is wrong when the whole still looks close', async () => {
    const pic = face()
    const [line] = await redrawNotes({ before: { pic }, after: { pic, g: faceRedraw(120) }, items: ['g'] })
    // The head carries most of the ink, so the whole reads well; the eyes, 30 too low, do not.
    expect(line).toMatch(/matches [78]\d% of the ink/)
    expect(line).toMatch(/; weakest parts: eye 0%, head 7\d%$/)
    const [good] = await redrawNotes({ before: { pic }, after: { pic, g: faceRedraw(90) }, items: ['g'] })
    expect(good).toBe('redraw g against picture pic: matches 100% of the ink')
  })

  it('compares a study with just the part of the picture it redraws', async () => {
    const pic = face()
    expect(redrawCropOf(faceRedraw(90, { crop: { x: 70, y: 70, w: 40, h: 40 } }).props.source)).toEqual({ x: 70, y: 70, w: 40, h: 40 })
    expect(redrawCropOf(faceRedraw(90).props.source)).toBeNull()
    // The left eye alone, drawn large: a 40×40 crop redrawn at 200×200.
    const study = (r) => {
      const d = drawing({ width: 200, height: 200, redraws: 'pic', crop: { x: 70, y: 70, w: 40, h: 40 } })
      d.part('eye', circle([100, 100], r))
      return { id: 'g', type: 'computed', props: { renderer: 'svg', source: d.toSvg() } }
    }
    const [right] = await redrawNotes({ before: { pic }, after: { pic, g: study(45) }, items: ['g'] })
    expect(right).toMatch(/^redraw g against picture pic \(the part at 70,70 40×40\): matches (9\d|100)% of the ink/)
    const [small] = await redrawNotes({ before: { pic }, after: { pic, g: study(25) }, items: ['g'] })
    expect(small).toMatch(/matches [5-7]\d% of the ink; \d+% of the picture's ink is missing; weakest parts: eye \d+%$/)
  })
})
