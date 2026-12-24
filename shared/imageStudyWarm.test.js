import { describe, expect, it, vi } from 'vitest'
import { PNG } from 'pngjs'

const traced = vi.hoisted(() => ({ times: 0 }))
vi.mock('./imageCentreline.js', async original => {
  const real = await original()
  return { ...real, traceCentrelines: image => { traced.times += 1; return real.traceCentrelines(image) } }
})

const { imageStudyFiles } = await import('../src/runtime/canvas-bash-script.js')

/** A line drawing on paper: a few black strokes. */
function drawingShape(id) {
  const [width, height] = [200, 120]
  const png = new PNG({ width, height })
  for (let i = 0; i < width * height; i += 1) png.data.set([253, 252, 251, 255], i * 4)
  for (const y of [30, 60, 90]) for (let x = 20; x < 180; x += 1) for (let dy = 0; dy < 4; dy += 1) png.data.set([26, 26, 26, 255], ((y + dy) * width + x) * 4)
  return { id, type: 'image', x: 0, y: 0, w: width, h: height, props: { src: `data:image/png;base64,${PNG.sync.write(png).toString('base64')}` } }
}

const nextTurn = () => new Promise(resolve => setTimeout(resolve, 20))

describe("the lines of a picture, which the first version reads inside its 10 s", () => {
  it('are started when the measure is read, so the first version finds them ready', async () => {
    traced.times = 0
    const files = imageStudyFiles([drawingShape('warm-a')], null)
    await files['/canvases/_images/warm-a.measure.txt']()
    await nextTurn()
    expect(traced.times).toBe(1)
    await files['/canvases/_images/warm-a.lines.json']()
    expect(traced.times).toBe(1)
  })

  it('are worked out once when two readers ask at the same moment', async () => {
    traced.times = 0
    const files = imageStudyFiles([drawingShape('warm-b')], null)
    const [one, two] = await Promise.all([files['/canvases/_images/warm-b.lines.json'](), files['/canvases/_images/warm-b.lines.json']()])
    expect(one).toBe(two)
    expect(traced.times).toBe(1)
  })
})
