import { describe, expect, it } from 'vitest'
import { buildBoardIndex } from '../../../shared/boardIndex.js'
import { buildStoreState } from '../../../src/runtime/store-state.js'
import { GLANCE_MAX_EDGE, planGlance, planGlancePictures } from '../../../shared/boardGlance.js'
import { AREA_MARGIN, AREA_MAX_SCALE, AREA_MIN, AREA_PART_OVERLAP, areaParts } from '../../../shared/glanceArea.js'
import { EXTRA_IMAGES, GLANCE_DROPPED_NOTE, GLANCE_IMAGE, GLANCE_TOOL_CAP, createGlanceTurn, dropUsedGlanceImages, toolMessageContent } from './boardGlance.js'
import { EMPOWERED_GLANCE_CAP } from '../tools/glance.js'
import { validateCoreToolArgs } from '../tools/toolArgsValidation.js'
import { EM_PROFILES } from '../../../src/runtime/em-profiles.js'

const note = (id, content, x, y, w = 200, h = 120) => ({ id, type: 'note', x, y, w, h, props: { content } })
const stroke = (id, x, y, w = 14, h = 16) => ({ id, type: 'draw', x, y, w, h, props: { points: [{ x: 0, y: 0 }, { x: w, y: h }] } })
const board = (shapes, selectedIds = []) => buildBoardIndex(buildStoreState({ shapes, selectedIds }))

/** A column of small handwriting: `rows` lines, 12 strokes each, 420 wide. */
const column = (rows, { x = 1000, y = 0 } = {}) => Array.from({ length: rows * 12 }, (_, i) => stroke(`s${i}`, x + (i % 12) * 36.9, y + Math.floor(i / 12) * 40))
const VIEW = { x: 0, y: 0, width: 2400, height: 2380 }
const areaOf = (key) => JSON.parse(key.match(/in area (\{.*?\});/)[1])
const long = (plan) => Math.max(plan.width, plan.height)

describe('glance target area: from box to picture', () => {
  const base = [note('n1', 'Budget', 0, 0), note('n2', 'Timeline', 3000, 2000)]

  it('draws the box at the usual glance size, with tags and key for what is inside', () => {
    const { plan } = planGlance({ target: 'area', area: { x: -100, y: -100, w: 400, h: 300 }, current: board(base) })
    expect(plan.crop).toEqual({ x: -112, y: -112, w: 424, h: 324 })
    expect(long(plan)).toBe(GLANCE_MAX_EDGE)
    expect(plan.shapeIds).toEqual(['n1'])
    expect(plan.key).toContain('1 = note "Budget" — id n1')
    expect(plan.key).toContain('the area {"x":-112,"y":-112,"w":424,"h":324}, drawn at 2.4× board size')
  })

  it('grows a tiny box to the smallest one, and never draws above the largest scale', () => {
    const { plan } = planGlance({ target: 'area', area: { x: 90, y: 50, w: 4, h: 4 }, current: board(base) })
    expect(plan.crop).toMatchObject(AREA_MIN)
    expect(plan.scale).toBe(AREA_MAX_SCALE)
    expect(plan.crop.x + plan.crop.w / 2).toBe(92)
  })

  it('cuts a box partly off the board, or far larger than it, to where the items are', () => {
    const huge = planGlancePictures({ target: 'area', area: { x: -1e6, y: -1e6, w: 2e6, h: 2e6 }, current: board(base) })
    expect(huge.plans).toHaveLength(1)
    expect(huge.plans[0].crop).toEqual({ x: -132, y: -132, w: 3464, h: 2384 })
    expect(huge.plans[0].shapeIds.sort()).toEqual(['n1', 'n2'])
    const edge = planGlance({ target: 'area', area: { x: -5000, y: 0, w: 5300, h: 300 }, current: board(base) })
    expect(edge.plan.crop.x).toBe(-132)
  })

  it('says so, with where the items are, when there is nothing to draw', () => {
    const reason = `nothing is in that area; the board's items are inside {"x":0,"y":0,"w":3200,"h":2120}`
    expect(planGlancePictures({ target: 'area', area: { x: 9000, y: 9000, w: 300, h: 300 }, current: board(base) })).toEqual({ ok: false, reason })
    expect(planGlance({ target: 'area', area: { x: 1400, y: 900, w: 300, h: 300 }, current: board(base) })).toEqual({ ok: false, reason })
    expect(planGlance({ target: 'area', area: { x: 0, y: 0, w: 9, h: 9 }, current: board([]) }).reason).toBe('the board is empty')
    for (const area of [undefined, null, {}, { x: 0, y: 0, w: 0, h: 10 }, { x: 0, y: 0, w: 10 }, { x: 'a', y: 0, w: 1, h: 1 }]) {
      expect(planGlance({ target: 'area', area, current: board(base) }).reason).toMatch(/^target area needs area/)
      expect(validateCoreToolArgs('glance', { target: 'area', area }).errors[0]).toMatch(/^area must be/)
    }
    expect(validateCoreToolArgs('glance', { target: 'area', area: { x: -4, y: 0, w: 10, h: 10 } })).toBeNull()
  })

  it('leaves writing plain up close: no tag or outline per stroke, even for a few new strokes', () => {
    const few = [stroke('a', 0, 0), stroke('b', 20, 0), stroke('c', 40, 0)]
    const { plan } = planGlance({ target: 'area', area: { x: 0, y: 0, w: 60, h: 20 }, previous: board([]), current: board(few) })
    expect(plan.shapeIds).toHaveLength(3)
    expect(plan.tags).toEqual([])
    expect(plan.outlined).toEqual([])
  })
})

describe('glance says where the handwriting is', () => {
  it('a view glance lists the writing with its box, and that box works as the next call', () => {
    const current = board([note('n1', 'Budget', 0, 0), ...column(31)])
    const view = planGlance({ target: 'view', current, viewport: VIEW }).plan
    expect(view.key).toMatch(/\nInk: 372 pen strokes in area \{"x":1000,"y":0,"w":\d+,"h":1216\}; target area shows them \d(\.\d)?× larger$/)
    const close = planGlancePictures({ target: 'area', area: areaOf(view.key), current })
    expect(close.ok).toBe(true)
    expect(new Set(close.plans.flatMap((plan) => plan.shapeIds)).size).toBe(372)
    for (const plan of close.plans) {
      expect(plan.scale / view.scale).toBeGreaterThan(3)
      expect(plan.key).not.toContain('Ink:') // already as large as a closer look gets
    }
  })

  it('gives the whole box of writing that runs out of the view, and leaves out writing elsewhere', () => {
    const current = board([...column(31), stroke('far1', 9000, 9000), stroke('far2', 9020, 9000)])
    const { key } = planGlance({ target: 'view', current, viewport: { x: 900, y: 0, width: 1800, height: 900 } }).plan
    expect(areaOf(key).h).toBe(1216)
    expect(key.match(/Ink:/g)).toHaveLength(1)
  })

  it('stays silent about one stroke, and about writing that is already large', () => {
    expect(planGlance({ target: 'view', current: board([stroke('a', 0, 0)]), viewport: VIEW }).plan.key).not.toContain('Ink:')
    const large = board([stroke('a', 0, 0, 900, 400), stroke('b', 0, 450, 900, 400)])
    expect(planGlance({ target: 'view', current: large, viewport: { x: 0, y: 0, width: 1000, height: 900 } }).plan.key).not.toContain('Ink:')
  })

  it('lists at most four pieces and counts the rest', () => {
    const pieces = Array.from({ length: 6 }, (_, i) => [stroke(`p${i}`, i * 390, 0), stroke(`q${i}`, i * 390 + 20, 0)]).flat()
    const { key } = planGlance({ target: 'view', current: board(pieces), viewport: VIEW }).plan
    expect(key.match(/^Ink: 2 pen strokes/gm)).toHaveLength(4)
    expect(key).toMatch(/Ink: 2 smaller groups of strokes not listed$/)
  })
})

describe('a long narrow area', () => {
  it('one picture while it fits at board size or is not narrow, else two or three', () => {
    expect(areaParts({ x: 0, y: 0, w: 400, h: 1000 })).toHaveLength(1)
    expect(areaParts({ x: 0, y: 0, w: 1440, h: 900 })).toHaveLength(1)
    expect(areaParts({ x: 0, y: 0, w: 444, h: 1240 })).toHaveLength(2)
    expect(areaParts({ x: 0, y: 0, w: 444, h: 2600 })).toHaveLength(3)
    expect(areaParts({ x: 0, y: 0, w: 444, h: 9000 })).toHaveLength(3)
  })

  it('the parts cover the whole box and overlap, down a column or along a row', () => {
    const tall = areaParts({ x: 10, y: 20, w: 444, h: 2600 })
    expect(tall[0].y).toBe(20)
    expect(tall[2].y + tall[2].h).toBe(2620)
    for (let i = 1; i < 3; i += 1) expect(Math.abs(tall[i - 1].y + tall[i - 1].h - tall[i].y - AREA_PART_OVERLAP)).toBeLessThanOrEqual(1)
    const wide = areaParts({ x: 0, y: 0, w: 1240, h: 400 })
    expect(wide.map((part) => part.h)).toEqual([400, 400])
    expect(wide[1].x + wide[1].w).toBe(1240)
  })

  it('each part says which one it is, how it was fitted, and its own box', () => {
    const { plans } = planGlancePictures({ target: 'area', area: { x: 1000, y: 0, w: 420, h: 1216 }, current: board(column(31)) })
    expect(plans).toHaveLength(2)
    expect(plans[0].key).toContain(`part 1 of 2 (top to bottom, overlapping by 80) of the area {"x":988,"y":${-AREA_MARGIN},"w":444,"h":1240}: this part is {"x":988,"y":-12,"w":444,"h":660}, drawn at 1.6× board size`)
    expect(plans[1].key).toContain('part 2 of 2')
    expect(plans[0].fingerprint).not.toBe(plans[1].fingerprint)
  })
})

describe('area looks in a turn', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo='
  const AREA = { x: 1000, y: 0, w: 420, h: 1216 }
  function turn(options = {}) {
    const drawn = []
    const t = createGlanceTurn({
      enabled: true, current: board(column(31)), viewport: VIEW,
      render: async (plan) => { drawn.push(plan); return { dataUrl: `${PNG}${drawn.length}`, bytes: 900, ms: 5, mime: 'image/png' } },
      ...options,
    })
    return { t, drawn }
  }

  it('a view look and the whole long entry fit in every profile\'s cap: the parts count as one look', async () => {
    expect(GLANCE_TOOL_CAP).toBe(2)
    expect(EMPOWERED_GLANCE_CAP).toBe(6)
    const { t, drawn } = turn()
    const view = await t.tool({ target: 'view' })
    const close = await t.tool({ target: 'area', area: areaOf(view.key) })
    expect(close.ok).toBe(true)
    expect(drawn).toHaveLength(3)
    expect(close.size.split(', ')).toHaveLength(2)
    expect(t.counts()).toMatchObject({ tool: 2, refused: 0 })
    expect((await t.tool({ target: 'area', area: AREA })).reason).toBe('limit reached: 2 glances per turn')
  })

  it('sends the pictures in order after both keys, once, and leaves the keys behind', async () => {
    const { t } = turn()
    const close = await t.tool({ target: 'area', area: AREA })
    expect(close[EXTRA_IMAGES]).toHaveLength(1)
    const messages = [{ role: 'tool', content: toolMessageContent(close) }]
    dropUsedGlanceImages(messages)
    expect(messages[0].content.map((part) => part.imageUrl?.url || part.type)).toEqual(['text', 'text', `${PNG}1`, `${PNG}2`])
    expect(messages[0].content[1].text).toMatch(/part 1 of 2[\s\S]*part 2 of 2/)
    dropUsedGlanceImages(messages)
    expect(typeof messages[0].content).toBe('string')
    expect(messages[0].content.split(GLANCE_DROPPED_NOTE)).toHaveLength(3)
  })

  it('a box with nothing in it does not cost a look', async () => {
    const { t, drawn } = turn()
    expect((await t.tool({ target: 'area', area: { x: 9e4, y: 0, w: 50, h: 50 } })).ok).toBe(false)
    expect(drawn).toHaveLength(0)
    expect(t.counts()).toBeNull()
  })

  it('keeps the parts that were drawn, and says when one is missing; a silent window is not asked again', async () => {
    let n = 0
    const { t } = turn({ render: async () => (++n === 1 ? { dataUrl: PNG } : { error: 'timed out', timedOut: true }) })
    const close = await t.tool({ target: 'area', area: { x: 1000, y: 0, w: 420, h: 1216 } })
    expect(close[GLANCE_IMAGE].dataUrl).toBe(PNG)
    expect(close[EXTRA_IMAGES]).toBeUndefined()
    expect(close.key).toMatch(/\[1 more part of this area could not be drawn\.\]$/)
    let asked = 0
    const silent = turn({ render: async () => { asked += 1; return { error: 'timed out', timedOut: true } } })
    expect((await silent.t.tool({ target: 'area', area: AREA })).ok).toBe(false)
    expect(asked).toBe(1)
  })
})

describe('who is offered it', () => {
  it('every profile\'s glance takes an area', () => {
    for (const profile of Object.values(EM_PROFILES)) {
      const glance = profile.schemas.glance.function
      expect(glance.parameters.properties.target.enum).toContain('area')
      expect(glance.parameters.properties.area.required).toEqual(['x', 'y', 'w', 'h'])
      expect(glance.description).toContain('target area with area: { x, y, w, h }')
    }
  })
})
