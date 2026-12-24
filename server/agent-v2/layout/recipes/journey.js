/**
 * Layout recipe: journey map (T11 customer journey). A left column names the
 * lanes (Does, Feels, Pain point); each stage is a column with a numbered
 * header ("1 Discover") and arrows between consecutive headers. The stages
 * are one set (`multiples` with `stretch`): a lane is one strip, every cell
 * in it the same height on every stage, in the lane's soft category colour
 * with the person's words in serif. One stage at most is the focus: a brick
 * outline around its column, a brick header and an optional tag above it
 * ("Biggest drop-off"). Opportunities are an extra lane, drawn only when
 * there are any, with cells only where given.
 *
 *   { title, subtitle?, lanes: ["Does", "Feels", "Pain point"],
 *     stages: [{ label, cells: { Does: text, ... } | [text per lane], focus?, tag? }],
 *     opportunities?: { <stage label>: text }, laneColors?: { <lane>: "blue" } }
 *
 * Part keys come from the stage and lane words, not their place, so a stage
 * inserted in the middle keeps every other part's id, renumbers the headers
 * and redraws only the arrows that changed.
 */

import { CATEGORY, RADIUS, STROKE, TYPE } from '../../../../src/canvas-engine/layout/boardTokens.js'
import { estimateLines } from '../composePage.js'
import { CATEGORY_ORDER } from './style.js'
import { clean, px, text } from './parts.js'

export const id = 'journey'
const MAX_STAGES = 8
const MAX_LANES = 4
const STAGE_W = 300
const LABEL_W = 168
const OPPORTUNITY = 'Opportunity'
const DEFAULT_LANES = ['Does', 'Feels', 'Pain point']
/** Colour by what a lane is about; anything else takes the next free category. */
const LANE_COLOR = [
  [/^(does|doing|actions?|steps?)$/i, 'blue'],
  [/^(feels?|feelings?|emotions?|thinks?|thoughts?)$/i, 'yellow'],
  [/pain|friction|problem|frustrat/i, 'red'],
  [/opportunit|idea/i, 'green'],
]

const slug = s => clean(s, 60).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x'
const lookup = (obj, name) => {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined
  const want = clean(name).toLowerCase()
  const k = Object.keys(obj).find(key => clean(key).toLowerCase() === want)
  return k === undefined ? undefined : obj[k]
}
/** Unique keys from words: a second "Cook" is "cook-2". */
function keysFor(labels) {
  const seen = new Map()
  return labels.map((label) => {
    const base = slug(label)
    const n = (seen.get(base) || 0) + 1
    seen.set(base, n)
    return n === 1 ? base : `${base}-${n}`
  })
}

export function expand(inputs = {}, look) {
  const notes = []
  const title = clean(inputs.title, 120) || 'Customer journey'
  const subtitle = clean(inputs.subtitle, 200)
  const raw = Array.isArray(inputs.stages) ? inputs.stages : []
  if (!raw.length) return { error: 'journey needs stages: [{ label, cells: { <lane>: text } }].' }
  if (raw.length > MAX_STAGES) notes.push(`journey draws the first ${MAX_STAGES} stages.`)

  // Lanes: as named, else the cell names the stages use, else Does / Feels / Pain point.
  let lanes = (Array.isArray(inputs.lanes) ? inputs.lanes : []).map(l => clean(l, 40)).filter(Boolean)
  if (!lanes.length) {
    const named = raw.flatMap(s => (s?.cells && typeof s.cells === 'object' && !Array.isArray(s.cells) ? Object.keys(s.cells) : []))
    lanes = [...new Set(named.map(l => clean(l, 40)).filter(Boolean))]
  }
  if (!lanes.length) lanes = [...DEFAULT_LANES]
  lanes = lanes.filter(l => l.toLowerCase() !== OPPORTUNITY.toLowerCase() && l.toLowerCase() !== 'opportunities')
  if (lanes.length > MAX_LANES) {
    notes.push(`journey draws ${MAX_LANES} lanes; left out ${lanes.slice(MAX_LANES).join(', ')}.`)
    lanes = lanes.slice(0, MAX_LANES)
  }

  const stages = raw.slice(0, MAX_STAGES).map((s, i) => {
    const label = clean(typeof s === 'string' ? s : s?.label, 40) || `Stage ${i + 1}`
    const cells = lanes.map((lane, j) => {
      const given = Array.isArray(s?.cells) ? s.cells[j] : (lookup(s?.cells, lane) ?? lookup(s, lane))
      return clean(given, 300)
    })
    return { label, cells, focus: s?.focus === true, tag: clean(s?.tag, 40), opportunity: clean(s?.opportunity, 300) }
  })
  const stageKeys = keysFor(stages.map(s => s.label))
  for (const [k, v] of Object.entries(inputs.opportunities && typeof inputs.opportunities === 'object' ? inputs.opportunities : {})) {
    const stage = stages.find(s => s.label.toLowerCase() === clean(k).toLowerCase())
    if (stage) stage.opportunity = clean(v, 300) || stage.opportunity
    else notes.push(`opportunities: no stage named "${clean(k, 40)}"; left it out.`)
  }
  const anyOpportunity = stages.some(s => s.opportunity)

  const focused = stages.filter(s => s.focus)
  if (focused.length > 1) notes.push(`One focus per view: kept it on "${focused[0].label}".`)
  const focus = focused[0] || null
  for (const s of stages) if (s.tag && s !== focus) notes.push(`"${s.label}": a tag goes with the focus stage; left it out.`)
  const tagged = Boolean(focus?.tag)

  // One lane, one colour: named in laneColors, else by what it is about, else the next free.
  const asked = inputs.laneColors && typeof inputs.laneColors === 'object' ? inputs.laneColors : {}
  const allLanes = [...lanes, ...(anyOpportunity ? [OPPORTUNITY] : [])]
  const colorOf = {}
  for (const lane of allLanes) {
    const want = clean(lookup(asked, lane), 20).toLowerCase()
    if (!want) continue
    if (CATEGORY[want] || /^#[0-9a-f]{6}$/i.test(want)) colorOf[lane] = want
    else notes.push(`laneColors.${lane}: "${want}" is not a colour A6 knows (${Object.keys(CATEGORY).join(', ')}); used the default.`)
  }
  for (const lane of allLanes) {
    if (colorOf[lane]) continue
    const used = new Set(Object.values(colorOf))
    const meant = LANE_COLOR.find(([re]) => re.test(lane))?.[1]
    colorOf[lane] = meant && !used.has(meant) ? meant : CATEGORY_ORDER.find(c => !used.has(c)) || 'gray'
  }

  const laneGap = look.space('s')
  const pad = look.space('s')
  const cellPad = look.space('s')
  const columnGap = look.space('m')
  // Every cell takes the height of the longest one plus a line of air, so the
  // lanes read as even strips (the canvas still grows a cell that needs more,
  // and `stretch` keeps that lane even across stages).
  const bodySize = look.size('body') || TYPE.body.fontSize
  const bodyLine = bodySize * (TYPE.body.lineHeight / TYPE.body.fontSize)
  const textW = STAGE_W - 2 * px(pad) - 2 * px(cellPad)
  const token = { fontSize: bodySize, fontFamily: look.font('words') || TYPE.body.fontFamily }
  const words = stages.flatMap(s => [...s.cells, s.opportunity]).filter(Boolean)
  const lines = Math.max(1, ...words.map(w => estimateLines(w, token, textW)))
  const cellH = Math.round((lines + 1) * bodyLine + 4 + 2 * px(cellPad))

  const ui = 'interface'
  // An empty slot: nothing to see, but it holds the row so the lanes stay
  // strips. A cell's empty slot keeps the cell's padding, so its first line
  // sits where the words would.
  const spacer = (key, padding) => ({ type: 'stack', key, ...(padding ? { padding } : {}), children: [{ type: 'rule', stroke: 'none' }] })
  const cell = (key, name, words, color) => (words
    ? {
      type: 'stack', key, name, padding: cellPad, fill: look.category(color), radius: RADIUS.s, height: cellH,
      children: [text(look, 'body', words, { key: `${key}:text` })],
    }
    : spacer(key, cellPad))

  const stageColumn = (stage, i) => {
    const k = `stage:${stageKeys[i]}`
    const n = i + 1
    const marked = stage === focus
    const children = []
    if (tagged) {
      children.push(marked
        ? { type: 'stack', key: `${k}:tag`, name: stage.tag, children: [text(look, 'label', stage.tag, { kind: ui, tone: look.emphasis, key: `${k}:tag:text` })] }
        : spacer(`${k}:tag`))
    }
    children.push({
      type: 'stack',
      key: `${k}:head`,
      name: `${stage.label} header`,
      padding: [look.space('xs'), look.space('s')],
      fill: marked ? look.emphasis : look.fill('surface'),
      radius: RADIUS.pill,
      children: [text(look, 'heading', `${n} ${stage.label}`, { kind: ui, tone: marked ? 'white' : undefined, align: 'center', key: `${k}:head:text` })],
    })
    lanes.forEach((lane, j) => {
      children.push(cell(`cell:${stageKeys[i]}:${slug(lane)}`, `${lane} · ${stage.label}`, stage.cells[j], colorOf[lane]))
    })
    if (anyOpportunity) children.push(cell(`cell:${stageKeys[i]}:opportunity`, `${OPPORTUNITY} · ${stage.label}`, stage.opportunity, colorOf[OPPORTUNITY]))
    return {
      type: 'stack',
      key: k,
      name: `Stage ${n} · ${stage.label}`,
      gap: laneGap,
      padding: pad,
      radius: RADIUS.m,
      ...(marked ? { stroke: look.emphasis, weight: STROKE.regular } : {}),
      children,
    }
  }

  const laneLabel = lane => ({
    type: 'stack',
    key: `lane:${slug(lane)}`,
    name: lane,
    padding: [cellPad, 'none'],
    children: [text(look, 'heading', lane, { kind: ui, key: `lane:${slug(lane)}:text` })],
  })
  const labels = {
    type: 'stack',
    key: 'lanes',
    name: `${title} lanes`,
    gap: laneGap,
    padding: [pad, 'none'],
    children: [
      ...(tagged ? [spacer('lanes:tag')] : []),
      spacer('lanes:head'),
      ...allLanes.map(laneLabel),
    ],
  }

  const tree = {
    type: 'stack',
    key: 'board',
    gap: look.space('l'),
    padding: look.space('xl'),
    fill: look.fill('paper'),
    children: [
      subtitle
        ? { type: 'stack', key: 'head', name: `${title} heading`, gap: look.space('xs'), children: [text(look, 'title', title, { key: 'title' }), text(look, 'subtitle', subtitle, { key: 'subtitle' })] }
        : text(look, 'title', title, { key: 'title' }),
      {
        type: 'multiples',
        key: 'stages',
        name: `${title} stages`,
        columns: stages.length + 1,
        gap: columnGap,
        stretch: true,
        lead: LABEL_W,
        children: [labels, ...stages.map(stageColumn)],
      },
    ],
  }
  // Arrows between consecutive stage headers, bound at both ends.
  const links = stages.slice(1).map((_, i) => ({ from: `stage:${stageKeys[i]}:head`, to: `stage:${stageKeys[i + 1]}:head`, routing: 'direct' }))
  const width = Math.round(2 * px(look.space('xl')) + LABEL_W + stages.length * (STAGE_W + px(columnGap)))
  return { tree, label: title, width, links, notes }
}
