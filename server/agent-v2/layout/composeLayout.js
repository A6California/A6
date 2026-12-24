/**
 * composeLayout — draw a page from a layout tree as live layout frames.
 *
 * Em (or the style reader) writes the page's STRUCTURE as nested boxes
 * (layoutTree.js): a stack, a row, a grid of four, a title spanning two.
 * The style card supplies the look: type per role, palette, margins and
 * spacing. Each box becomes a frame with `props.layout` and each leaf a
 * shape with `props.layoutItem`, so on the canvas the page keeps itself
 * laid out as people edit it (src/canvas-engine/layout/).
 *
 * The same solver runs here with estimated text heights to give every shape
 * a first position; the canvas then measures the real text and settles it.
 *
 * `options` draws two or three different structures for the same content
 * side by side, so the person can pick a layout rather than accept one.
 */

import { randomUUID } from 'crypto'
import { UNTITLED_STYLE, normalizeStyleCard } from '../style/styleCard.js'
import { solveLayout } from '../../../src/canvas-engine/layout/flowLayout.js'
import { PAGE_FORMATS, estimateLines, formatForCard, scaleFor } from './composePage.js'
import { expandRepeats, normalizeLayoutTree } from './layoutTree.js'
import { CATEGORY, EMPHASIS, EMPHASIS_TINT, NEUTRALS, SPACE, STROKE, TYPE } from '../../../src/canvas-engine/layout/boardTokens.js'
import { contrastRatio, minimumContrastForPrimitiveLabel, textColorForBackground } from '../../../src/canvas-engine/utils/colorContrast.js'

const SOURCE = 'layout:compose-layout'
export const MAX_OPTIONS = 3
const OPTION_LETTERS = ['A', 'B', 'C']

/**
 * Print pages keep spacing as a share of the page, so a poster breathes like
 * a postcard. Every other format sits on the board at 100% zoom and takes the
 * fixed board steps (A6-587), so two boards side by side share one rhythm.
 * A style card that names its own spacing unit (read off a reference) keeps
 * its page-relative rhythm on every format: a saved style beats the tokens.
 */
const PRINT_FORMATS = new Set(['postcard', 'poster'])

/**
 * The `board` format is not a page: its root hugs its content and grows with
 * it (grow, not squeeze), so type is never shrunk to fit. Width comes from
 * the caller (a recipe works it out from its tokens), else a slide's width.
 */
export const BOARD_FORMAT = 'board'
const BOARD_DEFAULT_W = 1600
const MAX_GROUP_ITEMS = 9

function spacePx(value, ctx, fallback) {
  if (Array.isArray(value)) return value.map(v => spacePx(v, ctx, 0))
  const { unit, margin, board } = ctx
  if (value === undefined) return fallback
  if (typeof value === 'number') return value
  if (value === 'page') return margin
  if (board) return SPACE[value] ?? fallback
  return { none: 0, xs: unit * 0.5, s: unit, m: unit * 2, l: unit * 3, xl: unit * 5 }[value] ?? fallback
}

/**
 * Text colour that reads on the fill it sits on: the role's colour when it
 * clears WCAG AA for its size (4.5:1 under 24px, 3:1 at or above), else the
 * card's ink or paper, whichever side the fill needs, else plain black or
 * white. A6 checks contrast, not Em.
 */
function readableOn(color, background, card, fontSize, fontWeight) {
  if (!background || background === 'transparent') return color
  const min = minimumContrastForPrimitiveLabel(fontSize, fontWeight)
  if (contrastRatio(color, background) >= min) return color
  const wantsLight = textColorForBackground(background).startsWith('rgba(255')
  const candidates = wantsLight ? [card.palette.paper, '#FFFFFF'] : [card.palette.ink, '#000000']
  return candidates.find(c => contrastRatio(c, background) >= min) || candidates[candidates.length - 1]
}

/**
 * A colour role to a hex. Palette roles come from the card; `white`,
 * `emphasis` (brick, the one highlight) and the category names (the soft set
 * agent-built work uses) come from the board tokens.
 */
function colorOf(value, card, fallback) {
  if (value === undefined) return fallback
  if (value === 'none') return 'transparent'
  if (value.startsWith('#')) return value
  if (value === 'emphasis') return EMPHASIS
  if (value === 'white') return NEUTRALS.white
  if (CATEGORY[value]) return CATEGORY[value]
  const p = card.palette
  if (value === 'accent') return p.accents[0] || p.ink
  const n = value.match(/^accent([1-8])$/)
  if (n && p.accents.length) return p.accents[(Number(n[1]) - 1) % p.accents.length]
  if (value === 'accent2') return p.accents[1] || p.accents[0] || p.muted
  return p[value] || fallback
}

/** Type for each text role, from the card's scale at this format. */
function cardRoleTokens(card, format, shrink) {
  const S = scaleFor(card, format, shrink)
  const numeral = { ...S.title, fontSize: Math.round(S.colHeading.fontSize * 1.9), lineHeight: 1 }
  return {
    title: S.title,
    subtitle: { ...S.title, fontSize: Math.round(S.title.fontSize * 0.55), lineHeight: 1.1 },
    heading: S.colHeading,
    body: S.body,
    label: S.caption,
    caption: S.caption,
    numeral,
    emphasis: S.emphasis,
  }
}

/**
 * On a board, each text role sits on a fixed type step (A6-587): serif for
 * the user's words (title, items, notes, quotes), sans for the interface
 * (labels, structural headings, captions). Colour and italics still come from
 * the card; size, face, weight, case and tracking come from the step.
 */
const BOARD_STEP = {
  title: 'title',
  subtitle: 'body',
  heading: 'heading',
  body: 'body',
  label: 'label',
  caption: 'meta',
  numeral: 'title',
  emphasis: 'section',
}

function boardRoleTokens(fromCard, shrink) {
  const out = {}
  for (const [role, stepName] of Object.entries(BOARD_STEP)) {
    const step = TYPE[stepName]
    const fontSize = Math.max(8, Math.round(step.fontSize * shrink))
    out[role] = {
      fontFamily: step.fontFamily,
      fontSize,
      fontWeight: step.fontWeight,
      lineHeight: Math.round((step.lineHeight / step.fontSize) * 1000) / 1000,
      color: fromCard[role].color,
      ...(role === 'emphasis' && fromCard.emphasis.fontStyle ? { fontStyle: fromCard.emphasis.fontStyle } : {}),
      ...(step.textTransform ? { textTransform: step.textTransform } : {}),
      ...(step.letterSpacing ? { letterSpacing: step.letterSpacing } : {}),
    }
  }
  return out
}

function roleTokens(card, format, shrink, boardType) {
  const fromCard = cardRoleTokens(card, format, shrink)
  return boardType ? boardRoleTokens(fromCard, shrink) : fromCard
}

function textProps(token, node, card, background, lowContrast) {
  const wanted = node.tone ? colorOf(node.tone, card, token.color) : token.color
  const fontSize = node.size || token.fontSize
  // Readable by default; advisory when a person set the colours: keep theirs
  // and say once in the receipt that it reads badly (A6-587).
  let color = readableOn(wanted, background, card, fontSize, token.fontWeight)
  if (node.exactTone) {
    color = wanted
    const ratio = background && background !== 'transparent' ? contrastRatio(wanted, background) : 21
    const min = minimumContrastForPrimitiveLabel(fontSize, token.fontWeight)
    if (ratio < min) lowContrast?.push({ text: node.text, ratio, min, color: wanted, background })
  }
  return {
    content: node.text,
    fontFamily: node.font || token.fontFamily,
    fontSize,
    fontWeight: token.fontWeight,
    ...(token.fontStyle ? { fontStyle: token.fontStyle } : {}),
    ...(token.letterSpacing ? { letterSpacing: token.letterSpacing } : {}),
    ...(token.textTransform ? { textTransform: token.textTransform } : {}),
    lineHeight: token.lineHeight,
    color,
    ...(node.align ? { textAlign: node.align } : {}),
  }
}

/** A box's layout mode, row direction and column count. */
function layoutKind(node) {
  const columned = node.type === 'grid' || node.type === 'multiples'
  return {
    mode: columned ? node.type : 'stack',
    ...(node.type === 'row' ? { direction: 'row' } : {}),
    ...(columned ? { columns: node.columns } : {}),
  }
}

/** Stretch and lead as the tree asks; a group (any stack but the page) wraps into rows past nine items, live. */
function layoutFlags(node, isRoot) {
  return {
    ...(node.stretch ? { stretch: true } : {}),
    ...(node.lead ? { lead: node.lead } : {}),
    ...(node.type === 'stack' && !isRoot ? { wrap: true } : {}),
  }
}

function layoutAlign(node) {
  return {
    ...(node.align ? { align: node.align } : {}),
    ...(node.justify ? { justify: node.justify } : {}),
  }
}

/** Average advance per character for a text token or text shape's props. Bold runs about 10% wider. */
function perCharOf(t) {
  const bold = Number(t.fontWeight) >= 600 ? 1.1 : 1
  return t.fontSize * ((t.fontFamily === 'mono' ? 0.62 : 0.56) * bold * (t.textTransform === 'uppercase' ? 1.14 : 1) + (Number(t.letterSpacing) || 0))
}

/** Text height estimate for the server pass (the canvas measures for real). */
function measure(shape, width) {
  const p = shape.props || {}
  const lines = estimateLines(p.content, p, width)
  return Math.ceil(lines * p.fontSize * (p.lineHeight || 1.3)) + 4
}

/**
 * Build the shape list for one page (no ids leaked between pages) and solve it.
 * Shapes start in tree order so reading order = tree order.
 */
function buildPage({ card, format, tree, origin, label, shrink, idPrefix, ownSpacing, ownType }) {
  const { w: W, h: H } = format
  const margin = Math.round(Math.max(card.grid.margin, 0.04) * W)
  const onBoard = !PRINT_FORMATS.has(format.key)
  const board = onBoard && !ownSpacing
  const unit = board ? SPACE.s : Math.max(6, Math.round(card.spacing.unit * W))
  const ctx = { unit, margin, board }
  // A card that sets its own type (a saved style) keeps it on every format.
  const T = roleTokens(card, format, shrink, onBoard && !ownType)
  const hair = STROKE[card.line.weight] || STROKE.hairline
  const shapes = []
  const lowContrast = []
  let seq = 0
  const nextId = kind => `${idPrefix}-${kind}-${(seq++).toString(36)}`

  // A6-585 phase 3: every box and shape gets a name, fixed when built and
  // stored in meta.name, so an agent can say "Day 3" instead of an id. A
  // node's own name wins; a box otherwise takes its own first line of text.
  // Names are unique on the page: a repeat gets " 2", " 3".
  const names = {}
  const claim = (raw, id) => {
    const base = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 60)
    if (!base) return undefined
    let name = base
    for (let n = 2; names[name]; n++) name = `${base} ${n}`
    names[name] = id
    return name
  }
  // Only a box's own line counts: a grid of cards must not take the first
  // card's heading, or the card itself would end up as "… 2".
  const firstText = node => (node.children || []).find(c => c.type === 'text' && String(c.text || '').trim())?.text || ''

  const add = (shape) => {
    // Provisional spots far apart along a diagonal keep tree order as reading
    // order whatever the provisional sizes; the solver replaces them.
    const i = shapes.length
    shapes.push({ x: origin.x + i * 100, y: origin.y + i * 100, w: 10, h: 10, ...shape })
    return shape.id
  }
  // Natural width of a leaf: text on one line (CSS max-content, capped at the
  // page), a shape a few spacing units.
  const rowWidth = (node) => {
    if (node.type === 'text') {
      const base = T[node.role] || T.body
      const token = node.size ? { ...base, fontSize: node.size } : base
      const lines = String(node.text || '').split('\n')
      const longest = Math.max(...lines.map(l => l.length))
      return Math.min(W - margin * 2, Math.ceil(longest * perCharOf(token)) + 8)
    }
    if (node.type === 'shape') return unit * 4
    return null
  }

  const hugRoot = format.key === BOARD_FORMAT
  /** Gap, row gap and padding in px: board steps on a board, else shares of the page's unit. */
  const layoutSpacing = (node, isRoot) => ({
    gap: spacePx(node.gap, ctx, board ? SPACE.m : node.type === 'grid' ? unit * 2 : unit * 1.5),
    ...(node.rowGap !== undefined ? { rowGap: spacePx(node.rowGap, ctx, board ? SPACE.m : unit * 2) } : {}),
    padding: spacePx(node.padding, ctx, isRoot ? margin : 0),
  })
  /** A fixed page keeps its height as a floor; content past it grows the page. */
  const layoutMinHeight = (node, isRoot) => ({
    ...(isRoot && !hugRoot ? { minHeight: H } : {}),
    ...(node.height ? { minHeight: node.height } : {}),
  })
  const layoutFor = (node, isRoot) => ({
    ...layoutKind(node),
    ...layoutFlags(node, isRoot),
    ...layoutSpacing(node, isRoot),
    ...layoutAlign(node),
    hug: isRoot ? hugRoot : node.hug !== false,
    ...layoutMinHeight(node, isRoot),
  })
  const itemFor = node => ({
    ...(node.span ? { span: node.span } : {}),
    ...(node.grow ? { grow: node.grow } : {}),
    ...(node.aspect ? { aspect: node.aspect } : {}),
  })

  const rootId = `${idPrefix}-page`
  /** In a row, a box with no width of its own shares the room, unless a sibling was told to grow. */
  const sharedGrow = (node, inRow, siblingsGrow) => (inRow && node.children && !node.grow && !siblingsGrow ? { grow: 1 } : {})
  /** In a row, a box beside a sibling that grows takes a side column's width; any other box has none. */
  const sideColumnWidth = (node, inRow, siblingsGrow) => (inRow && !node.grow && siblingsGrow ? Math.round((W - margin * 2) * 0.28) : null)
  /** Starting width: a leaf's natural width (a centred line keeps its length), or a box's side column. */
  const startWidth = (node, inRow, siblingsGrow) => (node.children ? sideColumnWidth(node, inRow, siblingsGrow) : rowWidth(node))
  /** A box's fill and edge colour. Emphasis as a fill is a call-out (A6-593): a pale brick tint with a brick edge. */
  const boxLook = (node, parentId) => {
    const callout = node.fill === 'emphasis'
    const fill = callout ? EMPHASIS_TINT : colorOf(node.fill, card, parentId ? 'transparent' : card.palette.paper)
    // A box's border and corners come with it (the tree has always taken them).
    const stroke = node.stroke ? colorOf(node.stroke, card, 'none') : callout ? EMPHASIS : null
    return { callout, fill, stroke }
  }
  /** Border props for a box: none when it has no visible edge. */
  const boxBorder = (node, { callout, stroke }) => (
    stroke && stroke !== 'transparent' ? { stroke, strokeWidth: node.weight || (callout && !node.stroke ? STROKE.regular : hair) } : {}
  )
  /** A box's first size: the page's own size for the root, then a set height, then a row width. */
  const boxSize = (node, parentId, rowW) => ({
    ...(parentId ? {} : { w: W, h: Math.max(10, H) }),
    ...(node.height ? { h: node.height } : {}),
    ...(rowW ? { w: rowW } : {}),
  })
  /** Add a box (the page itself, or a box inside it) as a frame, then everything inside it. */
  const addBox = (node, parentId, inRow, siblingsGrow, background, rowW) => {
    const id = parentId ? nextId('box') : rootId
    const name = claim(node.name || (parentId ? firstText(node) : label), id)
    const look = boxLook(node, parentId)
    add({
      id,
      type: 'frame',
      parentId,
      ...boxSize(node, parentId, rowW),
      props: {
        label: parentId ? '' : label,
        background: look.fill,
        ...boxBorder(node, look),
        ...(node.radius !== undefined ? { borderRadius: node.radius } : {}),
        layout: layoutFor(node, !parentId),
        ...(parentId ? { layoutItem: { ...itemFor(node), ...sharedGrow(node, inRow, siblingsGrow) } } : {}),
      },
      role: parentId ? 'layout-box' : 'page',
      name,
      key: node.key,
    })
    const anyGrow = node.children.some(c => c.grow)
    const behind = look.fill === 'transparent' ? background : look.fill
    for (const child of node.children) walk(child, id, node.type, anyGrow, behind)
  }
  /** Add a line of text. Text is found by what it says; it is named only when the tree names it. */
  const addText = (node, parentId, background, rowW) => {
    const token = T[node.role] || T.body
    const id = nextId('text')
    add({ id, type: 'text', parentId, ...(rowW ? { w: rowW } : {}), props: { ...textProps(token, node, card, background, lowContrast), layoutItem: itemFor(node) }, role: node.role, name: node.name ? claim(node.name, id) : undefined, key: node.key })
  }
  /** Add a dividing rule: a thin filled rectangle. */
  const addRule = (node, parentId) => {
    add({
      id: nextId('rule'),
      type: 'primitive',
      parentId,
      h: node.weight || hair,
      props: { geo: 'rectangle', fill: colorOf(node.stroke, card, card.palette.rule), stroke: 'none', strokeWidth: 0, layoutItem: itemFor(node) },
      role: 'rule',
    })
  }
  /** A plain shape's edge: its own stroke at hairline, a brick edge on an emphasis fill, else none. */
  const shapeEdge = node => ({
    stroke: node.stroke ? colorOf(node.stroke, card, 'none') : node.fill === 'emphasis' ? EMPHASIS : 'none',
    strokeWidth: node.stroke ? hair : node.fill === 'emphasis' ? STROKE.regular : 0,
  })
  /** Add a plain shape (rectangle or ellipse). Any leaf that is not text or a rule lands here. */
  const addShape = (node, parentId, rowW) => {
    const aspect = node.aspect || (node.shape === 'ellipse' ? 1 : 1.6)
    const shapeId = nextId('shape')
    add({
      id: shapeId,
      name: claim(node.name || node.label, shapeId),
      type: 'primitive',
      parentId,
      ...(rowW ? { w: rowW } : {}),
      props: {
        geo: node.shape === 'ellipse' ? 'ellipse' : 'rectangle',
        fill: node.fill === 'emphasis' ? EMPHASIS_TINT : colorOf(node.fill, card, card.palette.surface),
        ...shapeEdge(node),
        ...(node.label ? { label: node.label } : {}),
        layoutItem: { ...itemFor(node), aspect },
      },
      role: 'shape',
    })
  }
  // `background` is the colour actually behind a node: the nearest box with a
  // fill, else the page.
  const walk = (node, parentId, parentType, siblingsGrow = false, background = card.palette.paper) => {
    const inRow = parentType === 'row'
    const rowW = startWidth(node, inRow, siblingsGrow)
    if (node.children) return addBox(node, parentId, inRow, siblingsGrow, background, rowW)
    if (node.type === 'text') return addText(node, parentId, background, rowW)
    if (node.type === 'rule') return addRule(node, parentId)
    return addShape(node, parentId, rowW)
  }
  walk(tree, null, null)

  // A word wider than its box breaks mid-word on canvas ("Photograp / h"):
  // set that one text smaller until its longest word fits, then solve again.
  let boxes = solveLayout(shapes, rootId, { measure })
  let resized = false
  for (const s of shapes) {
    if (s.type !== 'text') continue
    const box = boxes.get(s.id)
    const word = Math.max(0, ...String(s.props.content || '').split(/\s+/).map(w => w.length))
    const need = word * perCharOf(s.props)
    if (box && need > box.w - 4) {
      s.props.fontSize = Math.max(8, Math.floor(s.props.fontSize * Math.max(0.6, (box.w - 4) / need)))
      resized = true
    }
  }
  if (resized) boxes = solveLayout(shapes, rootId, { measure })
  // Natural height: the same page solved as if it could grow.
  const hugged = shapes.map(s => (s.id === rootId ? { ...s, props: { ...s.props, layout: { ...s.props.layout, hug: true } } } : s))
  const natural = solveLayout(hugged, rootId, { measure }).get(rootId)?.h || H
  return { shapes, boxes, rootId, natural, H, names, lowContrast }
}

function toOp(shape, box, styleId) {
  const { role, name, key, props, ...rest } = shape
  const { layoutItem, layout, ...plain } = props
  const inner = shape.type === 'frame' && shape.parentId
  return {
    opId: randomUUID(),
    actionType: 'create',
    params: {
      type: shape.type,
      config: {
        id: rest.id,
        ...(rest.parentId ? { parentId: rest.parentId } : {}),
        x: Math.round(box.x),
        y: Math.round(box.y),
        w: Math.max(1, Math.round(box.w)),
        h: Math.max(1, Math.round(box.h)),
        ...plain,
        ...(layout ? { layout } : {}),
        ...(layoutItem && Object.keys(layoutItem).length ? { layoutItem } : {}),
        meta: { source: SOURCE, role, styleId, ...(name ? { name } : {}), ...(key ? { key } : {}), ...(inner ? { zIndexHint: 'content' } : {}) },
      },
    },
  }
}

/**
 * @param {object} args
 * @param {object} args.card      style card (any card; a blank one gives A6 defaults)
 * @param {string} [args.format]  postcard | poster | slide | square | story (default: the card's page shape)
 * @param {object[]} args.trees   one tree per option (1-3)
 * @param {string[]} [args.names] option names
 * @param {{x:number,y:number}} args.origin
 * @returns {{ ok: boolean, ops?: object[], pages?: object[], warnings: string[], error?: string, size?: object }}
 */
/** Groups of more than nine items: A6 wraps them into rows; the receipt suggests a split. */
function crowdedGroups(node, out = [], isRoot = true) {
  if (!node?.children) return out
  if (node.type !== 'multiples' && node.children.length > MAX_GROUP_ITEMS) {
    const label = node.name || node.children.find(c => c.type === 'text' && c.text)?.text || node.type
    // Only a nested stack wraps (see `wrap` in the frame props); say so only when it did.
    const wrapped = node.type === 'stack' && !isRoot
    out.push(`"${String(label).slice(0, 40)}" holds ${node.children.length} items${wrapped ? '; A6 wrapped them into rows' : ''}. Consider splitting it into groups of ${MAX_GROUP_ITEMS} or fewer.`)
  }
  for (const child of node.children) crowdedGroups(child, out, false)
  return out
}

const PAGE_NAME_MAX = 40

/**
 * A page's name when the agent gives none (A6-589): its first title, else
 * the page's own first heading or line, trimmed to 40 chars. A heading
 * inside a box names that box ("Day 1"), not the page. Never the style
 * card's placeholder name, so two pages on a board read apart.
 */
export function pageNameFromTree(tree) {
  const hasText = node => node?.type === 'text' && String(node.text || '').trim()
  let title = null
  const visit = (node) => {
    if (title || !node || typeof node !== 'object') return
    if (hasText(node) && node.role === 'title') { title = node; return }
    for (const child of node.children || []) visit(child)
  }
  visit(tree)
  const own = (tree?.children || []).filter(hasText)
  const pick = title || own.find(t => t.role === 'heading' || t.role === 'subtitle') || own[0]
  return pick ? String(pick.text).replace(/\s+/g, ' ').trim().slice(0, PAGE_NAME_MAX).trim() : ''
}

/** The card's own name, unless it is the blank card's placeholder. */
function cardPageName(card) {
  return card.name && card.name !== UNTITLED_STYLE ? card.name : ''
}

/** A card that names its own spacing unit, or its own type per role, keeps them on every format. */
function ownStyle(rawCard) {
  const typeIn = rawCard?.type
  return {
    ownSpacing: rawCard?.spacing?.unit !== undefined,
    ownType: Boolean(typeIn && typeof typeIn === 'object' && Object.values(typeIn).some(role => role && typeof role === 'object')),
  }
}

/** The page format: the board (width from the caller), the one asked for, else the card's page shape. */
function readFormat(card, formatKey, width, warnings) {
  const onBoard = formatKey === BOARD_FORMAT
  const key = onBoard ? BOARD_FORMAT : PAGE_FORMATS[formatKey] ? formatKey : formatForCard(card)
  if (formatKey && !onBoard && !PAGE_FORMATS[formatKey]) warnings.push(`Unknown format "${formatKey}"; used ${key}.`)
  const boardW = Math.round(Math.min(6000, Math.max(320, Number(width) || BOARD_DEFAULT_W)))
  const format = onBoard ? { w: boardW, h: 0, label: 'Board', key } : { ...PAGE_FORMATS[key], key }
  return { onBoard, key, format }
}

/** Up to three clean trees, with their repeats drawn out; what was wrong goes into the warnings. */
function readTrees(rawTrees, warnings) {
  const trees = []
  for (const raw of rawTrees.slice(0, MAX_OPTIONS)) {
    const { tree, warnings: w } = normalizeLayoutTree(raw, { requireText: false })
    warnings.push(...w)
    if (tree) trees.push(expandRepeats(tree))
  }
  for (const tree of trees) warnings.push(...crowdedGroups(tree))
  if (rawTrees.length > MAX_OPTIONS) warnings.push(`Drew the first ${MAX_OPTIONS} options.`)
  return trees
}

/** An option's label: "Option A · name" beside others, else its name, the card's name, or "Page". */
function pageLabel({ trees, i, names, tree, card }) {
  const given = typeof names[i] === 'string' && names[i].trim() ? names[i].trim().slice(0, PAGE_NAME_MAX) : ''
  const name = given || pageNameFromTree(tree)
  if (trees.length > 1) return `Option ${OPTION_LETTERS[i]}${name ? ` · ${name}` : ''}`
  return name || cardPageName(card) || 'Page'
}

/** Fit: shrink type until the content fits the page, at most four times. A board grows instead. */
function fitPage(page, onBoard) {
  let built = null
  let shrink = 1
  for (let attempt = 0; attempt < 5; attempt++) {
    built = buildPage({ ...page, shrink })
    // A board grows with its content: type is never shrunk to fit.
    if (onBoard) { built.H = built.natural; break }
    if (built.natural <= built.H) break
    shrink *= 0.88
  }
  return { built, shrink }
}

/** What the receipt says about one page: overflow or smaller type, and colours that read below AA. */
function pageWarnings(label, built, shrink, warnings) {
  if (built.natural > built.H) warnings.push(`${label}: content runs ${Math.round(built.natural - built.H)}px past the page; cut copy or split it.`)
  else if (shrink < 1) warnings.push(`${label}: set type ${Math.round((1 - shrink) * 100)}% smaller to fit.`)
  if (built.lowContrast.length) {
    const worst = [...built.lowContrast].sort((a, b) => a.ratio - b.ratio)[0]
    const n = built.lowContrast.length
    warnings.push(`Kept the colours you asked for, but ${n} text${n === 1 ? '' : 's'} read${n === 1 ? 's' : ''} below AA contrast: "${String(worst.text).slice(0, 30)}" is ${Math.round(worst.ratio * 10) / 10}:1 on ${worst.background} (needs ${worst.min}:1).`)
  }
}

export function composeLayout({ card: rawCard, format: formatKey, width, trees: rawTrees = [], names = [], origin = { x: 120, y: 120 }, idPrefix = `layout-${Date.now().toString(36)}` } = {}) {
  const card = normalizeStyleCard(rawCard || {}, { id: rawCard?.id, name: rawCard?.name, sources: rawCard?.sources })
  const { ownSpacing, ownType } = ownStyle(rawCard)
  const warnings = []
  const { onBoard, key, format } = readFormat(card, formatKey, width, warnings)
  const trees = readTrees(rawTrees, warnings)
  if (!trees.length) return { ok: false, error: 'composeLayout needs a layout tree: { type: "stack" | "row" | "grid", children: [...] }.', warnings }

  const gap = onBoard ? SPACE.xl : Math.round(Math.min(format.w, format.h) * 0.12)
  const ops = []
  const pages = []
  trees.forEach((tree, i) => {
    const pageOrigin = { x: origin.x + i * (format.w + gap), y: origin.y }
    const label = pageLabel({ trees, i, names, tree, card })
    const prefix = `${idPrefix}-${OPTION_LETTERS[i].toLowerCase()}`
    const { built, shrink } = fitPage({ card, format, tree, origin: pageOrigin, label, idPrefix: prefix, ownSpacing, ownType }, onBoard)
    pageWarnings(label, built, shrink, warnings)
    for (const shape of built.shapes) ops.push(toOp(shape, built.boxes.get(shape.id) || shape, card.id))
    pages.push({
      frameId: built.rootId,
      label,
      rect: { ...pageOrigin, w: format.w, h: onBoard ? built.natural : format.h },
      fill: Math.min(1, built.natural / Math.max(1, built.H)),
      shrink,
      shapes: built.shapes.length,
      names: built.names,
    })
  })
  const tallest = Math.max(format.h, ...pages.map(pg => pg.rect.h))
  return { ok: true, ops, pages, warnings, size: { w: trees.length * format.w + (trees.length - 1) * gap, h: tallest }, format: key }
}
