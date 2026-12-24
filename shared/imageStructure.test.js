import { describe, expect, it } from 'vitest'
import { structureLines } from './imageStructure.js'

const ring = (cx, cy, r, wobble = 0) => Array.from({ length: 16 }, (_, i) => {
  const a = (i / 16) * Math.PI * 2
  const rr = r * (1 + wobble * Math.sin(a * 3))
  return [Math.round(cx + rr * Math.cos(a)), Math.round(cy + rr * Math.sin(a))]
})
const outlined = (cx, cy, r, wobble) => ({ colour: '#111111', box: { x: cx - r, y: cy - r, w: r * 2, h: r * 2 }, centre: [cx, cy], fill: 0.12, lineWidth: 5, outline: ring(cx, cy, r, wobble) })
const dot = (cx, cy, r) => ({ colour: '#111111', box: { x: cx - r, y: cy - r, w: r * 2, h: r * 2 }, centre: [cx, cy], circle: { r } })
const block = (x, y, w, h) => ({ colour: '#111111', box: { x, y, w, h }, centre: [x + w / 2, y + h / 2], fill: 0.95, outline: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] })
const picture = regions => ({ width: 480, height: 480, regions })

describe('structureLines', () => {
  it('says nothing about a picture where nothing goes together', () => {
    expect(structureLines(picture([block(40, 40, 300, 90)]))).toEqual([])
  })

  it('finds two eyes as a pair as they are, and keeps the shared size and line for a full tidy', () => {
    const text = structureLines(picture([outlined(170, 214, 44, 0.05), outlined(306, 226, 54, 0.05)])).join('\n')
    expect(text).toMatch(/r1 is a wobbly circle: true circle centre 1[67]\d/)
    expect(text).toMatch(/r1 and r2 are a pair: radius 4\d(\.\d)? and 5\d(\.\d)?; centres y 214 and 226\. Only when asked to tidy all the way: one radius 4\d(\.\d)?, one line y 220, mirrored about x 238/)
  })

  it('says which way two pupils sit in their eyes, as a direction to keep', () => {
    const text = structureLines(picture([outlined(170, 220, 48), outlined(310, 220, 48), dot(154, 204, 15), dot(294, 204, 15)])).join('\n')
    expect(text).toMatch(/r3 sits inside r1, above and left of its centre \(-0\.3, -0\.3/)
    expect(text).toMatch(/r3, r4 both sit above and left of the centre of r1, r2: that is a direction the picture means .*Keep it$/m)
  })

  it('calls a thing in the middle of its container centred', () => {
    expect(structureLines(picture([outlined(240, 240, 60), dot(241, 239, 15)])).join('\n')).toMatch(/r2 sits inside r1, centred/)
  })

  it('finds bars standing on one line, and keeps their unlike heights apart', () => {
    const text = structureLines(picture([block(60, 270, 44, 121), block(140, 183, 56, 204), block(210, 124, 44, 273), block(266, 228, 53, 164), block(354, 294, 49, 94)])).join('\n')
    expect(text).toMatch(/r1, r2, r3, r4, r5 \(left to right\) stand in a row: bottoms y 387–397 \(mean 391\)/)
    expect(text).toMatch(/widths 44–56 \(mean 49\); heights 121, 204, 273, 164, 94; gaps 36, 14, 12, 35/)
  })

  it('finds marks standing round a dial, and keeps the even spacing for a full tidy', () => {
    const jitter = [3, -4, 5, -2, 4, -5, 2, -3, 5, -4, 3, -2]
    const ticks = jitter.map((off, i) => {
      const a = ((i * 30 + off) * Math.PI) / 180
      const [x, y] = [240 + 156 * Math.sin(a), 240 - 156 * Math.cos(a)]
      return { colour: '#111111', box: { x: Math.round(x - 8), y: Math.round(y - 11), w: 16, h: 22 }, centre: [x, y], fill: 0.4, lineWidth: 5, outline: [[x - 8, y - 11], [x + 8, y + 11]] }
    })
    const text = structureLines(picture(ticks)).join('\n')
    expect(text).toMatch(/12 marks \(.*\) stand round 240,240 at radius about 156/)
    expect(text).toMatch(/Only when asked to tidy all the way: every 30° from 0° \(the top\), one length/)
  })

  it('calls a wobbly ring that is longer one way an oval, at its own centre and size', () => {
    const oval = { colour: '#111111', box: { x: 77, y: 75, w: 333, h: 356 }, centre: [244, 252], fill: 0.04, lineWidth: 5, outline: ring(243, 253, 172, 0.03) }
    expect(structureLines(picture([oval, dot(240, 250, 20)])).join('\n')).toMatch(/r1 is a wobbly oval: true oval centre 243\.5,253 rx 166\.5 ry 178/)
  })

  it('tells the reader to leave things where they are unless asked to tidy all the way', () => {
    expect(structureLines(picture([outlined(170, 220, 48), outlined(310, 220, 48)]))[1]).toMatch(/Draw every thing where it is and the size it is, with true lines\./)
  })

  it('says where the arms of a thing inside a round one point', () => {
    const c = [240, 240]
    const end = (deg, far) => [Math.round(c[0] + far * Math.sin((deg * Math.PI) / 180)), Math.round(c[1] - far * Math.cos((deg * Math.PI) / 180))]
    const [minute, hour] = [end(60, 120), end(305, 80)]
    const hands = { colour: '#111111', box: { x: hour[0], y: minute[1], w: minute[0] - hour[0], h: 70 }, centre: [250, 215], fill: 0.12, lineWidth: 7, outline: [minute, c, hour, [238, 244], [244, 246], [236, 236]] }
    const text = structureLines(picture([outlined(240, 240, 190), hands])).join('\n')
    expect(text).toMatch(/r2 reaches out from the middle of r1: to 60° \(120 long\), to 305° \(80 long\)/)
  })
})
