/**
 * diagramLook — read how a style draws diagrams from the style card's words.
 *
 * The card's `diagrams.look` sentence, its motifs and its avoid list are what
 * a vision model wrote about the references ("pastel rounded boxes", "curved
 * dashed arrows", "fills only mark one focal element"). Reading those words,
 * instead of keeping per-style code, lets any newly read style change how its
 * diagrams draw. The card's structured fields (line weight, corners,
 * character, palette) set the rest.
 */

const LINE_PX = { hairline: 1, regular: 1.5, bold: 3 }

function words(card) {
  const motifText = (card.motifs || [])
    .filter(m => /arrow|connector|line|box|node|step|diagram|loop|frame|window|panel/i.test(`${m.id} ${m.role} ${m.description}`))
    .map(m => `${m.id} ${m.role} ${m.description}`)
    .join(' ')
  return {
    look: `${card.diagrams?.look || ''} ${motifText}`.toLowerCase(),
    avoid: (card.avoid || []).join(' ').toLowerCase(),
  }
}

/**
 * @param {object} card normalized style card (after toneCard for the page)
 * @returns {object} the look: node fill/stroke/corners, edge dash/routing/head, sketch, framed
 */
export function diagramLook(card) {
  const { look, avoid } = words(card)
  const p = card.palette
  const strokeWidth = card.line.character === 'none' ? 0 : LINE_PX[card.line.weight] || 1.5
  const accents = (p.accents || []).filter(Boolean)

  // Node fill: per-node colour, one focal tint, or plain paper.
  let fill = 'paper'
  if (accents.length >= 2 && /pastel|colou?red (box|node|tile|block|shape)|colou?r(-| )coded|tinted (box|node)|flat [a-z ]*fill|filled with/.test(look)) fill = 'accents'
  else if (/focal|one (element|node|box)|highlight|accent (box|node)/.test(look)) fill = 'focus'
  else if (/solid (box|node)|filled (box|node)|tinted/.test(look)) fill = 'surface'

  const boxless = /no (box|border)|unboxed|without (box|border)|text only|bare labels/.test(look) || /\bboxes\b|borders around/.test(avoid)
  const corners = card.line.corners

  let dash = 'solid'
  if (/dashed (arrow|line|connector|loop|curve)|arrows? (are |is )?dashed|dashed [a-z ]*arrow/.test(look) || /solid arrow/.test(avoid)) dash = 'dashed'
  else if (/dotted (arrow|line|connector)/.test(look)) dash = 'dotted'

  let routing = null
  if (/\bcurv|\barc(s|ed|ing)?\b|\bswoop|loop(s|ing)? (above|below|around|back)|looping/.test(look)) routing = 'curved'
  else if (/elbow|orthogonal|right.angle|bracket|square(d)? connector/.test(look)) routing = 'elbow'
  else if (/\bstraight\b|\bdirect (line|connector|arrow)/.test(look)) routing = 'direct'

  const head = /filled (arrow)?head|solid (arrow)?head|triangle head|arrowheads? filled/.test(look) ? 'triangle'
    : /no arrowhead|plain lines?/.test(look) ? 'none'
      : 'arrow'

  // Only the diagram sentence decides the frame; motifs name the page's own frame too.
  const framed = /window|browser|\bframe|\bpanel|inside a (rounded )?(box|rectangle)/.test(String(card.diagrams?.look || '').toLowerCase())

  return {
    fill,
    boxless,
    corners,
    stroke: p.ink,
    strokeWidth,
    edgeColor: p.ink,
    edgeWidth: Math.max(1, strokeWidth),
    dash,
    routing,
    head,
    sketch: card.line.character === 'sketchy',
    framed,
    accents: accents.length ? accents : [p.surface],
  }
}

/** Corner radius in px for a node of this height. */
export function cornerRadius(look, h) {
  if (look.corners === 'square') return 0
  if (look.corners === 'pill') return Math.round(h / 2)
  return Math.round(Math.min(12, Math.max(4, h * 0.18)))
}

/** Fill for one node, by its index and focus mark. */
export function nodeFill(look, node, index, paper, surface) {
  if (look.fill === 'accents') return look.accents[index % look.accents.length]
  if (look.fill === 'surface') return surface
  if (node.focus) return look.fill === 'focus' ? look.accents[0] || surface : surface
  // Borderless cards (strokeWidth === 0) use the warm surface wash for figure/ground separation.
  return look.strokeWidth === 0 ? surface : paper
}
