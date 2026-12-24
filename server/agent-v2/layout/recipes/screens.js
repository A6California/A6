/**
 * Layout recipe: mobile screen wireframes (T10 login and forgot password).
 * Screens side by side as one set; each a white phone (390 × 844, rule
 * hairline, device corners) with its name above. Wireframe text is sans.
 * One primary ink button per screen is the screen's emphasis; links are
 * brick. `to` on a button or link draws an arrow to the named screen.
 *
 *   { title?, screens: [{ name, title?, parts: [
 *       { field, hint?, secure? } | { button, primary?, to? } | { link, to? } | { divider } | { text } ] }] }
 */

import { RADIUS, STROKE, TYPE } from '../../../../src/canvas-engine/layout/boardTokens.js'
import { boardWidth, clean, text } from './parts.js'

export const id = 'screens'
const SCREEN_W = 390
const SCREEN_H = 844
const CONTROL_H = 48
const MAX_PER_ROW = 4
const MAX_SCREENS = 8
const MAX_PARTS = 16

export function expand(inputs = {}, look) {
  const notes = []
  const raw = Array.isArray(inputs.screens) ? inputs.screens : []
  if (!raw.length) return { error: 'screens needs screens: [{ name, parts: [...] }].' }
  if (raw.length > MAX_SCREENS) notes.push(`screens draws the first ${MAX_SCREENS} screens.`)
  const screens = raw.slice(0, MAX_SCREENS).map((s, i) => ({
    name: clean(s?.name, 40) || `Screen ${i + 1}`,
    title: clean(s?.title ?? s?.name, 60),
    parts: (Array.isArray(s?.parts) ? s.parts : []).slice(0, MAX_PARTS),
  }))
  const screenKey = new Map(screens.map((s, i) => [s.name.toLowerCase(), `screen:${i}:device`]))
  const links = []
  const ui = 'interface'
  const linkTo = (fromKey, to, screen) => {
    if (!to) return
    const target = screenKey.get(clean(to, 40).toLowerCase())
    if (target) links.push({ from: fromKey, to: target })
    else notes.push(`"${screen.name}": no screen named "${clean(to, 40)}" to point at; drew no arrow.`)
  }

  const member = (screen, i) => {
    // One primary button per screen: the one marked, else the last (a form's submit).
    const buttons = screen.parts.map((p, j) => (p && typeof p.button === 'string' ? j : -1)).filter(j => j >= 0)
    const marked = buttons.filter(j => screen.parts[j].primary === true)
    if (marked.length > 1) notes.push(`"${screen.name}": one primary button per screen; kept "${clean(screen.parts[marked[0]].button, 30)}".`)
    const primary = marked.length ? marked[0] : buttons[buttons.length - 1]

    const parts = screen.parts.map((p, j) => {
      const key = `screen:${i}:part:${j}`
      if (!p || typeof p !== 'object') return null
      if (typeof p.field === 'string') {
        const label = clean(p.field, 40)
        const hint = clean(p.hint, 60) || (p.secure ? '••••••••' : `Enter ${label.toLowerCase()}`)
        return {
          type: 'stack', key, name: label, gap: look.space('xs'),
          children: [
            // Captions sit on the label step with the screen names: four sizes a screen.
            text(look, 'label', label, { kind: ui, tone: 'muted' }),
            {
              type: 'stack', key: `${key}:input`, name: `${label} input`, height: CONTROL_H, justify: 'center',
              padding: [look.space('xs'), look.space('s')], fill: look.fill('white'), stroke: look.fill('rule'), weight: STROKE.hairline, radius: RADIUS.s,
              children: [text(look, 'body', hint, { kind: ui, tone: 'muted' })],
            },
          ],
        }
      }
      if (typeof p.button === 'string') {
        const label = clean(p.button, 40)
        const isPrimary = j === primary
        linkTo(key, p.to, screen)
        return {
          type: 'stack', key, name: `${label} button`, height: CONTROL_H, justify: 'center',
          padding: [look.space('xs'), look.space('m')], radius: RADIUS.s,
          fill: isPrimary ? look.fill('ink') : look.fill('white'),
          ...(isPrimary ? {} : { stroke: look.fill('rule'), weight: STROKE.hairline }),
          // Text follows the fill: white on the ink block, ink on white.
          // The label spans the button and centres its own words, so it sits
          // in the middle whatever the font measures.
          children: [text(look, 'label', label, { kind: ui, tone: isPrimary ? 'white' : 'ink', align: 'center' })],
        }
      }
      if (typeof p.link === 'string') {
        linkTo(key, p.to, screen)
        return text(look, 'body', clean(p.link, 60), { kind: ui, tone: look.emphasis, key, name: clean(p.link, 60) })
      }
      if (p.divider !== undefined) {
        const words = typeof p.divider === 'string' && clean(p.divider, 20) ? clean(p.divider, 20) : 'or'
        return {
          type: 'row', key, name: 'Divider', gap: look.space('s'), align: 'center',
          children: [
            { type: 'rule', grow: 1, stroke: look.fill('rule') },
            text(look, 'label', words, { kind: ui, tone: 'muted', align: 'center' }),
            { type: 'rule', grow: 1, stroke: look.fill('rule') },
          ],
        }
      }
      if (typeof p.text === 'string') return text(look, 'body', clean(p.text, 300), { kind: ui, key })
      notes.push(`"${screen.name}": part ${j + 1} is not a field, button, link, divider or text; left it out.`)
      return null
    }).filter(Boolean)

    return {
      type: 'stack', key: `screen:${i}`, name: `${screen.name} column`, gap: look.space('xs'),
      children: [
        text(look, 'label', screen.name, { kind: ui, key: `screen:${i}:name` }),
        {
          type: 'stack', key: `screen:${i}:device`, name: screen.name, height: SCREEN_H,
          padding: look.space('l'), gap: look.space('m'),
          fill: look.fill('white'), stroke: look.fill('rule'), weight: STROKE.hairline, radius: RADIUS.device,
          children: [
            text(look, 'title', screen.title || screen.name, { kind: ui, step: 'section', key: `screen:${i}:title` }),
            ...parts,
          ],
        },
      ],
    }
  }

  const gap = look.space('xl')
  // A wireframe title sits on the section step (32px) unless the person set one.
  const sized = node => (node.type === 'text' && node.role === 'title' && !node.size ? { ...node, size: TYPE.section.fontSize } : node)
  const members = screens.map(member).map(m => ({ ...m, children: m.children.map(c => (c.children ? { ...c, children: c.children.map(sized) } : c)) }))
  const label = clean(inputs.title, 80) || (screens.length === 1 ? screens[0].name : `${screens[0].name} flow`)
  const tree = {
    type: 'stack',
    key: 'board',
    gap: look.space('l'),
    padding: look.space('xl'),
    fill: look.fill('paper'),
    children: [
      text(look, 'title', label, { key: 'title' }),
      { type: 'multiples', key: 'screens', name: `${label} set`, columns: MAX_PER_ROW, gap, children: members },
    ],
  }
  return { tree, label, width: boardWidth(screens.length, MAX_PER_ROW, SCREEN_W, gap, look.space('xl')), links, notes }
}
