import { describe, it, expect } from 'vitest'
import { itemsWithTextCutOff } from './textCutOff.js'

const LONG = 'We met the team on Tuesday and agreed to ship the first version of the planner by the end of the month, '
  + 'with the calendar view, the shared notes, the reminders and the export to a printable page.'

const card = (text, { w = 240, h = 120, ...props } = {}, meta = {}) => ({ type: 'note', x: 0, y: 0, w, h, props: { content: text, variant: 'card', ...props }, meta })
const shape = (label, { w = 160, h = 80, ...props } = {}) => ({ type: 'primitive', x: 0, y: 0, w, h, props: { geo: 'rectangle', label, ...props } })
const cutOff = (item) => itemsWithTextCutOff({ a: item }).length === 1

describe('which items A6 draws with their text cut off (A6-618)', () => {
  it('a card with a locked size and too much text', () => {
    expect(cutOff(card(LONG, { fitPolicy: 'fixed' }))).toBe(true)
    expect(cutOff(card(LONG, {}, { fitPolicy: 'fixed' }))).toBe(true)
    expect(cutOff(card(LONG, {}, { lockSize: true }))).toBe(true)
    expect(cutOff(card(LONG, { fixedHeight: true }))).toBe(true)
  })

  it('a sticky note with a locked size and too much text', () => {
    expect(cutOff({ ...card(LONG, { variant: 'sticky', fitPolicy: 'fixed' }), w: 200, h: 200 })).toBe(true)
  })

  it('not a locked card whose text fits', () => {
    expect(cutOff(card('Ship the planner', { fitPolicy: 'fixed' }))).toBe(false)
  })

  it('not a card that can still grow: A6 grows it to its text', () => {
    expect(cutOff(card(LONG))).toBe(false)
  })

  it('not a card A6 just fitted to its text: its own fit record wins over the estimate', () => {
    // The browser measured 8 lines at 12px; Node's estimate counts 9 on this narrow card.
    const text = `${LONG.slice(0, -1)}, and to test it with five families first.`
    const fitted = (text, record = {}) => card(text, { fixedHeight: true, fontSize: 12, h: 208 }, {
      contentFit: { strategy: 'shrink-density', overflow: false, lines: 8, w: 240, h: 208, fontSize: 12, chars: text.length, ...record },
    })
    expect(cutOff(card(text, { fixedHeight: true, fontSize: 12, h: 208 }))).toBe(true)
    expect(cutOff(fitted(text))).toBe(false)
    // A record for another box or other words no longer describes the note.
    expect(cutOff(fitted(text, { h: 400 }))).toBe(true)
    expect(cutOff(fitted(text, { chars: 20 }))).toBe(true)
    expect(cutOff(fitted(text, { overflow: true }))).toBe(true)
  })

  it('a card already as tall as A6 lets it grow', () => {
    expect(cutOff(card(Array(12).fill(LONG).join('\n\n'), { h: 800 }))).toBe(true)
  })

  it('a shape whose label is set at a size too big for it', () => {
    expect(cutOff(shape('Agree the first version with the families', { labelFontSize: 24 }))).toBe(true)
    expect(cutOff(shape('Agree the first version with the families', { fontSize: 24 }))).toBe(true)
  })

  it('not a shape that sizes its own label and can fit it', () => {
    expect(cutOff(shape('Agree the first version'))).toBe(false)
  })

  it('a shape whose label does not fit even at the smallest size', () => {
    expect(cutOff(shape(LONG))).toBe(true)
  })

  it('not text boxes, frames or mind-map nodes: they are not judged here', () => {
    const shapes = {
      t: { type: 'text', x: 0, y: 0, w: 40, h: 20, props: { content: LONG, fixedHeight: true } },
      f: { type: 'frame', x: 0, y: 0, w: 40, h: 20, props: { label: LONG } },
      m: { type: 'mindnode', x: 0, y: 0, w: 40, h: 20, props: { content: LONG } },
    }
    expect(itemsWithTextCutOff(shapes)).toEqual([])
  })
})
