/**
 * Layout recipe: timeline (T7 trip timeline). Steps left to right as one set
 * (`multiples`): every step the same width and height, heading, date and
 * first item on the same rows, at most six per row, then wrapping so no step
 * sits alone. A tagged item (a travel leg) is a chip in its tag's category
 * colour, the same colour on every step. One step at most gets the emphasis
 * mark on its heading.
 *
 *   { title, steps: [{ label, date?, items: [text | { text, tag }], emphasis? }], tags?: { travel: "blue" } }
 */

import { RADIUS } from '../../../../src/canvas-engine/layout/boardTokens.js'
import { CATEGORY_ORDER } from './style.js'
import { boardWidth, capitalize, clean, text } from './parts.js'

export const id = 'timeline'
const MAX_PER_ROW = 6
const STEP_W = 280
const MAX_STEPS = 24
const MAX_ITEMS = 12

export function expand(inputs = {}, look) {
  const notes = []
  const title = clean(inputs.title, 120) || 'Timeline'
  const raw = Array.isArray(inputs.steps) ? inputs.steps : []
  if (!raw.length) return { error: 'timeline needs steps: [{ label, items: [...] }].' }
  if (raw.length > MAX_STEPS) notes.push(`timeline draws the first ${MAX_STEPS} steps.`)
  const steps = raw.slice(0, MAX_STEPS).map((s, i) => ({
    label: clean(s?.label, 60) || `Step ${i + 1}`,
    date: clean(s?.date, 40),
    emphasis: s?.emphasis === true,
    items: (Array.isArray(s?.items) ? s.items : []).slice(0, MAX_ITEMS).map(item => (typeof item === 'string'
      ? { text: clean(item) }
      : { text: clean(item?.text), tag: clean(item?.tag, 30).toLowerCase() || undefined })).filter(item => item.text),
  }))

  // One tag kind, one category colour: named in `tags`, else the next free one.
  const tagColor = {}
  const named = inputs.tags && typeof inputs.tags === 'object' ? inputs.tags : {}
  for (const [tag, color] of Object.entries(named)) tagColor[tag.toLowerCase()] = String(color)
  const used = new Set(Object.values(tagColor))
  for (const step of steps) {
    for (const item of step.items) {
      if (!item.tag || tagColor[item.tag]) continue
      tagColor[item.tag] = CATEGORY_ORDER.find(c => !used.has(c)) || 'gray'
      used.add(tagColor[item.tag])
    }
  }

  const emphasized = steps.filter(s => s.emphasis)
  if (emphasized.length > 1) notes.push(`One emphasis per view: kept it on "${emphasized[0].label}".`)
  const focus = emphasized[0]
  const anyDate = steps.some(s => s.date)
  const gap = look.space('m')

  const stepBox = (step, i) => {
    const heading = text(look, 'heading', step.label, { kind: 'interface', tone: step === focus ? look.emphasis : undefined })
    // Heading and date ride in one header, so items start on one row on every step.
    const head = anyDate
      ? { type: 'stack', key: `step:${i}:head`, name: `${step.label} header`, gap: look.space('xs'), children: [heading, ...(step.date ? [text(look, 'caption', step.date, { kind: 'interface' })] : [])] }
      : heading
    return {
      type: 'stack',
      key: `step:${i}`,
      name: step.label,
      gap: look.space('s'),
      padding: look.space('m'),
      fill: look.fill('surface'),
      radius: RADIUS.m,
      children: [
        head,
        ...step.items.map((item, j) => {
          if (!item.tag) return text(look, 'body', item.text)
          const chip = `${capitalize(item.tag)}: ${item.text}`
          return {
            type: 'stack',
            key: `step:${i}:tag:${j}`,
            name: chip,
            padding: [look.space('xs'), look.space('s')],
            fill: look.category(tagColor[item.tag]),
            radius: RADIUS.pill,
            children: [text(look, 'label', chip, { kind: 'interface' })],
          }
        }),
      ],
    }
  }

  const tree = {
    type: 'stack',
    key: 'board',
    gap: look.space('l'),
    padding: look.space('xl'),
    fill: look.fill('paper'),
    children: [
      text(look, 'title', title, { key: 'title' }),
      { type: 'multiples', key: 'track', name: `${title} steps`, columns: MAX_PER_ROW, gap, children: steps.map(stepBox) },
    ],
  }
  return { tree, label: title, width: boardWidth(steps.length, MAX_PER_ROW, STEP_W, gap, look.space('xl')), links: [], notes }
}
