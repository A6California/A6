import { describe, expect, it } from 'vitest'
import { LAYOUT_RECIPE_IDS, expandRecipe, recipeIdOf } from './index.js'
import { resolveRecipeStyle } from './style.js'
import { composeLayout } from '../composeLayout.js'
import { normalizeLayoutTree } from '../layoutTree.js'
import { CATEGORY, EMPHASIS, EMPHASIS_TINT, SPACE } from '../../../../src/canvas-engine/layout/boardTokens.js'

const walk = (node, out = []) => {
  if (!node) return out
  out.push(node)
  for (const c of node.children || []) walk(c, out)
  return out
}
const find = (tree, pred) => walk(tree).find(pred)
const texts = tree => walk(tree).filter(n => n.type === 'text').map(n => n.text)

describe('layout recipes', () => {
  it('lists timeline, matrix, screens and journey, with a few aliases', () => {
    expect(LAYOUT_RECIPE_IDS).toEqual(['timeline', 'matrix', 'screens', 'journey'])
    expect(recipeIdOf('journey map')).toBe('journey')
    expect(recipeIdOf('2x2')).toBe('matrix')
    expect(recipeIdOf('wireframe')).toBe('screens')
    expect(expandRecipe('moodboard', {}).error).toMatch(/no layout recipe "moodboard"/)
  })

  it('every tree is a valid layout tree that composeLayout draws on a board', () => {
    const inputs = {
      timeline: { title: 'T', steps: [{ label: 'A', items: ['x'] }] },
      matrix: { title: 'M', items: [{ text: 'x', x: 'low', y: 'high' }] },
      screens: { screens: [{ name: 'S', parts: [{ field: 'Email' }, { button: 'Go' }] }] },
      journey: { stages: [{ label: 'A', cells: { Does: 'x' } }, { label: 'B', cells: { Does: 'y' } }] },
    }
    for (const id of LAYOUT_RECIPE_IDS) {
      const out = expandRecipe(id, inputs[id])
      const { warnings } = normalizeLayoutTree(out.tree)
      expect(warnings, id).toEqual([])
      const drawn = composeLayout({ format: 'board', width: out.width, trees: [out.tree], names: [out.label], idPrefix: id })
      expect(drawn.ok, id).toBe(true)
      expect(drawn.warnings, id).toEqual([])
    }
  })
})

describe('timeline', () => {
  const trip = {
    title: 'Trip',
    steps: [
      { label: 'Day 1', date: 'Mon', items: [{ text: 'Fly in', tag: 'travel' }, 'Hotel'] },
      { label: 'Day 2', items: ['Museum', { text: 'Ferry', tag: 'boat' }], emphasis: true },
      { label: 'Day 3', items: [{ text: 'Fly home', tag: 'travel' }], emphasis: true },
    ],
  }
  const out = expandRecipe('timeline', trip)

  it('a tag set to "emphasis" draws call-out chips: pale brick, brick edge, readable text (A6-593)', () => {
    const marked = expandRecipe('timeline', { ...trip, tags: { travel: 'emphasis' } })
    const r = composeLayout({ format: 'board', width: 1200, trees: [marked.tree], origin: { x: 0, y: 0 }, idPrefix: 't' })
    const chips = r.ops.map(o => o.params.config).filter(c => /^Travel:/.test(c.meta?.name || ''))
    expect(chips.length).toBe(2)
    for (const chip of chips) {
      expect(chip.background).toBe(EMPHASIS_TINT)
      expect(chip.stroke).toBe(EMPHASIS)
    }
  })

  it('draws steps as one set (multiples), at most six a row, on the board tokens', () => {
    const set = find(out.tree, n => n.type === 'multiples')
    expect(set).toMatchObject({ columns: 6, gap: 'm', key: 'track' })
    expect(set.children.map(s => s.name)).toEqual(['Day 1', 'Day 2', 'Day 3'])
    expect(set.children.every(s => s.fill === 'surface' && s.radius === 16 && s.padding === 'm')).toBe(true)
    expect(out.tree).toMatchObject({ padding: 'xl', gap: 'l', fill: 'paper' })
    expect(out.width).toBe(2 * SPACE.xl + 3 * 280 + 2 * SPACE.m)
  })

  it('gives one tag kind one category colour on every step, as a chip named by its words', () => {
    const chips = walk(out.tree).filter(n => n.key?.includes(':tag:'))
    expect(chips.map(c => c.name)).toEqual(['Travel: Fly in', 'Boat: Ferry', 'Travel: Fly home'])
    expect(chips[0].fill).toBe(chips[2].fill)
    expect(chips[0].fill).not.toBe(chips[1].fill)
    expect(chips[0].radius).toBe(999)
  })

  it('heads every step the same way when any has a date, so items share rows', () => {
    const set = find(out.tree, n => n.type === 'multiples')
    expect(set.children.map(s => s.children[0].type)).toEqual(['stack', 'stack', 'stack'])
    expect(texts(set.children[0].children[0])).toEqual(['Day 1', 'Mon'])
  })

  it('keeps one emphasis: the first marked step gets the brick heading', () => {
    const heads = walk(out.tree).filter(n => n.role === 'heading')
    expect(heads.filter(h => h.tone === EMPHASIS).map(h => h.text)).toEqual(['Day 2'])
    expect(out.notes.join(' ')).toMatch(/One emphasis per view: kept it on "Day 2"/)
  })

  it('names the steps as the words say: serif for the person\'s words, sans for headings', () => {
    const item = find(out.tree, n => n.text === 'Hotel')
    expect(item.role).toBe('body')
    expect(item.font).toBeUndefined() // the body step is serif
    expect(find(out.tree, n => n.text === 'Day 1').font).toBe('sans')
  })

  it('refuses a timeline with no steps', () => {
    expect(expandRecipe('timeline', { title: 'x' }).error).toMatch(/needs steps/)
  })
})

describe('matrix', () => {
  const out = expandRecipe('matrix', {
    title: 'Effort vs impact',
    x: { label: 'effort' },
    y: { label: 'impact' },
    items: [
      { text: 'Search', x: 'low', y: 'high' },
      { text: 'Sync', x: 'high', y: 'high' },
      { text: 'Themes', x: 'low', y: 'low' },
      { text: 'Plugins', x: 'high', y: 'low' },
      { text: 'Wobbly', x: 'middle', y: 'high' },
    ],
  })
  const set = find(out.tree, n => n.type === 'multiples')

  it('keeps the quadrant order fixed: high on top, low effort on the left', () => {
    expect(set.columns).toBe(2)
    expect(set.children.map(q => q.name)).toEqual(['High impact, low effort', 'High impact, high effort', 'Low impact, low effort', 'Low impact, high effort'])
    expect(set.children.map(q => texts(q).slice(1))).toEqual([['Search'], ['Sync'], ['Themes'], ['Plugins']])
  })

  it('marks the quick wins with brick by default, and leaves out an item off the axes', () => {
    const [quick, ...rest] = set.children
    expect(quick).toMatchObject({ stroke: EMPHASIS, weight: 2 })
    expect(quick.children[0].tone).toBe(EMPHASIS)
    expect(rest.every(q => !q.stroke)).toBe(true)
    expect(out.notes.join(' ')).toMatch(/"Wobbly" needs x and y/)
  })

  it('renames and moves the highlight when asked, or drops it', () => {
    const moved = find(expandRecipe('matrix', { items: [], titles: { 'quick-wins': 'Do first' }, highlight: 'bottom-right' }).tree, n => n.type === 'multiples')
    expect(moved.children[0].name).toBe('Do first')
    expect(moved.children[3].stroke).toBe(EMPHASIS)
    expect(moved.children[0].stroke).toBeUndefined()
    const none = find(expandRecipe('matrix', { items: [], highlight: 'none' }).tree, n => n.type === 'multiples')
    expect(none.children.some(q => q.stroke)).toBe(false)
  })

  it('does not repeat an axis label the ends already say (A6-589)', () => {
    const heads = inputs => find(expandRecipe('matrix', { items: [], ...inputs }).tree, n => n.type === 'multiples').children.map(q => q.name)
    // Run 7: low/high carried the label, and the heads read "High impact Impact".
    expect(heads({
      x: { label: 'Effort', low: 'Low effort', high: 'High effort' },
      y: { label: 'Impact', low: 'Low impact', high: 'High impact' },
    })).toEqual(['High impact, low effort', 'High impact, high effort', 'Low impact, low effort', 'Low impact, high effort'])
    // Ends in their own words get the label added; a word that only contains the label does not count.
    expect(heads({
      x: { label: 'cost', low: 'cheap', high: 'Low-cost' },
      y: { label: 'risk', low: 'riskless', high: 'HIGH RISK' },
    })).toEqual(['HIGH RISK, cheap cost', 'HIGH RISK, low-cost', 'Riskless risk, cheap cost', 'Riskless risk, low-cost'])
    // An acronym keeps its capitals.
    expect(heads({ x: { label: 'ROI', low: 'low', high: 'ROI positive' }, y: { label: 'impact' } })[1]).toBe('High impact, ROI positive')
  })
})

describe('screens', () => {
  const out = expandRecipe('screens', {
    screens: [
      { name: 'Log in', parts: [{ button: 'Continue with Apple' }, { divider: true }, { field: 'Password', secure: true }, { button: 'Log in' }, { link: 'Forgot password?', to: 'Forgot password' }, { link: 'Help', to: 'Nowhere' }] },
      { name: 'Forgot password', parts: [{ button: 'A', primary: true }, { button: 'B', primary: true }] },
    ],
  })
  const set = find(out.tree, n => n.type === 'multiples')
  const device = i => set.children[i].children[1]

  it('draws white phones with a rule hairline and device corners, names above', () => {
    expect(set.children.map(m => texts(m)[0])).toEqual(['Log in', 'Forgot password'])
    expect(device(0)).toMatchObject({ fill: 'white', stroke: 'rule', weight: 1, radius: 44, height: 844, padding: 'l' })
    expect(out.width).toBe(2 * SPACE.xl + 2 * 390 + SPACE.xl)
  })

  it('has one primary ink button per screen: the marked one, else the last', () => {
    const fills = i => device(i).children.filter(c => c.name?.endsWith(' button')).map(b => [b.name, b.fill])
    expect(fills(0)).toEqual([['Continue with Apple button', 'white'], ['Log in button', 'ink']])
    expect(fills(1)).toEqual([['A button', 'ink'], ['B button', 'white']])
    expect(out.notes.join(' ')).toMatch(/one primary button per screen; kept "A"/)
    const label = find(device(0), n => n.text === 'Log in' && n.role === 'label')
    expect(label.tone).toBe('white')
  })

  it('sets wireframe text in sans, links in brick, and a divider with "or"', () => {
    expect(walk(device(0)).filter(n => n.type === 'text').every(n => n.font === 'sans')).toBe(true)
    expect(find(device(0), n => n.text === 'Forgot password?').tone).toBe(EMPHASIS)
    expect(texts(find(device(0), n => n.name === 'Divider'))).toEqual(['or'])
    expect(find(device(0), n => n.text === '••••••••')).toBeTruthy()
  })

  it('turns `to` into a link to the named screen, and notes one it cannot find', () => {
    expect(out.links).toEqual([{ from: 'screen:0:part:4', to: 'screen:1:device' }])
    expect(out.notes.join(' ')).toMatch(/no screen named "Nowhere"/)
  })
})

describe('journey', () => {
  const stages = [
    { label: 'Discover', cells: { Does: 'Sees an ad', Feels: 'Curious', 'Pain point': 'Price is unclear' } },
    { label: 'Sign up', cells: ['Fills in a long form with many plan options to pick from', 'Hopeful', 'Too many choices'] },
    { label: 'First box', cells: { does: 'Unpacks', feels: 'Anxious', 'pain point': 'Lands at work' }, focus: true, tag: 'Biggest drop-off' },
    { label: 'Cook', cells: { Does: 'Cooks', Feels: 'Proud', 'Pain point': 'Takes too long' }, focus: true },
  ]
  const inputs = { title: 'Meal kit', lanes: ['Does', 'Feels', 'Pain point'], stages, opportunities: { 'first box': 'Text a setup video' } }
  const out = expandRecipe('journey', inputs)
  const set = find(out.tree, n => n.type === 'multiples')
  const [labels, ...columns] = set.children
  const drawn = composeLayout({ format: 'board', width: out.width, trees: [out.tree], names: [out.label], idPrefix: 'j' })
  const box = key => drawn.ops.find(op => op.params.config.meta?.key === key)?.params.config

  it('is one stretched set: a lead column of lane names, then a column per stage', () => {
    expect(set).toMatchObject({ stretch: true, lead: 168, columns: 5, gap: 'm' })
    expect(texts(labels)).toEqual(['Does', 'Feels', 'Pain point', 'Opportunity'])
    expect(walk(labels).filter(n => n.type === 'text').every(n => n.font === 'sans' && n.role === 'heading')).toBe(true)
    expect(columns.map(c => c.name)).toEqual(['Stage 1 · Discover', 'Stage 2 · Sign up', 'Stage 3 · First box', 'Stage 4 · Cook'])
  })

  it('numbers the stage headers in sans and links each to the next', () => {
    const heads = columns.map(c => find(c, n => n.key?.endsWith(':head:text')))
    expect(heads.map(h => h.text)).toEqual(['1 Discover', '2 Sign up', '3 First box', '4 Cook'])
    expect(heads.every(h => h.font === 'sans')).toBe(true)
    expect(out.links).toEqual([
      { from: 'stage:discover:head', to: 'stage:sign-up:head', routing: 'direct' },
      { from: 'stage:sign-up:head', to: 'stage:first-box:head', routing: 'direct' },
      { from: 'stage:first-box:head', to: 'stage:cook:head', routing: 'direct' },
    ])
  })

  it('gives every cell in a lane the same height on every stage, in the lane\'s colour, words in serif', () => {
    for (const lane of ['does', 'feels', 'pain-point']) {
      const cells = ['discover', 'sign-up', 'first-box', 'cook'].map(s => box(`cell:${s}:${lane}`))
      expect(new Set(cells.map(c => c.h)).size, lane).toBe(1)
      expect(new Set(cells.map(c => c.y)).size, lane).toBe(1)
      expect(new Set(cells.map(c => c.background)).size, lane).toBe(1)
    }
    expect(box('cell:discover:does').background).toBe(CATEGORY.blue)
    expect(box('cell:discover:feels').background).toBe(CATEGORY.yellow)
    expect(box('cell:discover:pain-point').background).toBe(CATEGORY.red)
    expect(box('cell:first-box:opportunity').background).toBe(CATEGORY.green)
    // The lane name sits on the lane's row.
    expect(box('lane:does').y).toBe(box('cell:discover:does').y)
    expect(find(out.tree, n => n.text === 'Sees an ad').font).toBeUndefined()
  })

  it('draws an opportunity cell only where one is given; the rest of the lane is empty', () => {
    expect(box('cell:discover:opportunity').background).toBe('transparent')
    expect(find(columns[0], n => n.key === 'cell:discover:opportunity').name).toBeUndefined()
    expect(find(columns[2], n => n.name === 'Opportunity · First box')).toBeTruthy()
    const none = expandRecipe('journey', { stages })
    expect(walk(none.tree).some(n => n.key?.endsWith(':opportunity'))).toBe(false)
  })

  it('keeps one focus: brick outline and header on the first, its tag above, a note for the rest', () => {
    const outlined = columns.filter(c => c.stroke)
    expect(outlined.map(c => c.name)).toEqual(['Stage 3 · First box'])
    expect(outlined[0]).toMatchObject({ stroke: EMPHASIS, weight: 2 })
    expect(find(columns[2], n => n.key === 'stage:first-box:head').fill).toBe(EMPHASIS)
    expect(find(columns[3], n => n.key === 'stage:cook:head').fill).toBe('surface')
    const tag = find(columns[2], n => n.text === 'Biggest drop-off')
    expect(tag).toMatchObject({ role: 'label', tone: EMPHASIS })
    expect(columns[2].children[0].name).toBe('Biggest drop-off')
    expect(out.notes.join(' ')).toMatch(/One focus per view: kept it on "First box"/)
  })

  it('names every part for edits by name', () => {
    const names = Object.keys(drawn.pages[0].names)
    for (const name of ['Stage 2 · Sign up', 'Pain point · Sign up', 'Does · Cook', 'Opportunity · First box', 'First box header', 'Feels', 'Biggest drop-off']) expect(names).toContain(name)
  })

  it('takes lane colours by word and notes one it does not know', () => {
    const coloured = expandRecipe('journey', { ...inputs, laneColors: { Feels: 'teal', Does: 'mauve' } })
    const feels = find(coloured.tree, n => n.key === 'cell:discover:feels')
    expect(feels.fill).toBe('teal')
    expect(find(coloured.tree, n => n.key === 'cell:discover:does').fill).toBe('blue')
    expect(coloured.notes.join(' ')).toMatch(/laneColors\.Does: "mauve" is not a colour/)
  })

  it('takes a person\'s style over its defaults', () => {
    const styled = expandRecipe('journey', inputs, { emphasis: '#1F5FAD', font: 'sans', palette: { blue: '#9FD2C4' } })
    const cols = find(styled.tree, n => n.type === 'multiples').children
    expect(cols[3].stroke).toBe('#1f5fad')
    expect(find(cols[3], n => n.key === 'stage:first-box:head').fill).toBe('#1f5fad')
    expect(find(styled.tree, n => n.key === 'cell:discover:does').fill).toBe('#9fd2c4')
    expect(find(styled.tree, n => n.text === 'Sees an ad').font).toBe('sans')
  })

  it('refuses a journey with no stages', () => {
    expect(expandRecipe('journey', { title: 'x' }).error).toMatch(/needs stages/)
  })
})

describe('style', () => {
  it('ignores what it does not know, with a note, never an error', () => {
    const { style, notes } = resolveRecipeStyle({ emphasis: 'red', palette: { blue: '#123456', mauve: '#000000' }, font: 'comic', glow: 1, type: { body: 20, huge: 90 } })
    expect(style).toEqual({ palette: { blue: '#123456' }, type: { body: 20 } })
    expect(notes).toHaveLength(5)
  })

  it('shifts spacing a step for density, never below xs', () => {
    const { look } = resolveRecipeStyle({ density: 'compact' })
    expect(['xs', 's', 'm', 'l', 'xl'].map(look.space)).toEqual(['xs', 'xs', 's', 'm', 'l'])
    expect(['xs', 'xl'].map(resolveRecipeStyle({ density: 'airy' }).look.space)).toEqual(['s', SPACE.xl * 1.5])
  })

  it('takes a palette list in category order and type sizes per step', () => {
    const out = expandRecipe('timeline', { steps: [{ label: 'A', items: [{ text: 'x', tag: 'go' }] }] }, { palette: ['#AABBCC'], type: { heading: 30 } })
    expect(find(out.tree, n => n.key?.includes(':tag:')).fill).toBe('#aabbcc')
    expect(find(out.tree, n => n.text === 'A').size).toBe(30)
    expect(out.style).toEqual({ palette: { blue: '#aabbcc' }, type: { heading: 30 } })
  })

  it('makes contrast advisory only when the person set a colour', () => {
    const plain = expandRecipe('screens', { screens: [{ name: 'S', parts: [{ button: 'Go' }] }] })
    expect(walk(plain.tree).some(n => n.exactTone)).toBe(false)
    const asked = expandRecipe('screens', { screens: [{ name: 'S', parts: [{ button: 'Go' }] }] }, { fills: { ink: '#EEEEEE' } })
    expect(walk(asked.tree).filter(n => n.type === 'text').every(n => n.exactTone && n.tone)).toBe(true)
  })
})
