/**
 * A6 Canvas Engine — what each shape type draws (A6-585 phase 1).
 *
 * One look table per type: a look word an agent or the style bar speaks
 * ("fill", "textColor", "fontSize", ...) -> the prop that type's renderer
 * paints from. A word missing from a type's table is not drawn by that type,
 * so it is refused with the list of words the type does take, instead of
 * being stored somewhere nothing reads.
 *
 * Read from src/canvas-engine/shapes/*.jsx. When a renderer starts or stops
 * drawing a prop, change it here; the contract matrix
 * (src/runtime/contract/contract.matrix.test.js) shows the effect.
 *
 * Words outside LOOK_WORDS (content, title, geo, verticalAlign, matteFrame,
 * fontFamily, ...) are not governed here yet and pass through as before.
 * Mind-map nodes keep their own colour rules (mindmap/graph.js and the
 * executor's mindnode fill), so they are not in this table.
 *
 * @module canvas-engine/shapes/shapeLook
 */

/** The look words this table governs. */
export const LOOK_WORDS = new Set([
  'fill', 'color', 'background', 'textColor', 'stroke', 'opacity',
  'fontSize', 'fontWeight', 'textAlign', 'shadow', 'dash',
])

const COLOUR = prop => ({ fill: prop, color: prop, background: prop })

const NOTE = { ...COLOUR('color'), fontSize: 'fontSize', textAlign: 'textAlign', shadow: 'shadow' }

export const LOOK = {
  frame: COLOUR('background'),
  note: NOTE,
  text: { ...COLOUR('color'), textColor: 'color', fontSize: 'fontSize', fontWeight: 'fontWeight', textAlign: 'textAlign' },
  primitive: {
    ...COLOUR('fill'),
    stroke: 'stroke',
    opacity: 'opacity',
    dash: 'dash',
    textColor: 'labelColor',
    fontSize: 'labelFontSize',
    fontWeight: 'labelFontWeight',
  },
  image: {},
  document: { ...COLOUR('background'), shadow: 'shadow' },
  'text-document': { ...COLOUR('background'), shadow: 'shadow' },
  arrow: { color: 'color', stroke: 'color', dash: 'dash', textColor: 'labelColor', fontSize: 'labelFontSize' },
  line: { color: 'color', stroke: 'color', dash: 'dash' },
}

const TYPE_NAMES = { 'text-document': 'document', primitive: 'shape' }

/** Does this table govern the type? Unlisted types keep their old path. */
export function hasLook(type) {
  return Object.prototype.hasOwnProperty.call(LOOK, type)
}

/** The prop a word paints on a type, or null when the type does not draw it. */
export function lookProp(type, word) {
  return LOOK[type]?.[word] ?? null
}

/** Look words a type takes, for refusals. */
export function acceptedLookWords(type) {
  return Object.keys(LOOK[type] || {})
}

function refusal(type, word) {
  const name = TYPE_NAMES[type] || type
  const accepted = acceptedLookWords(type)
  const takes = accepted.length ? ` A ${name} takes: ${accepted.join(', ')}.` : ` A ${name} has no look words to set.`
  return {
    word,
    state: 'not_supported',
    reason: `A ${name} does not draw "${word}".${takes}`,
    accepted,
  }
}

/**
 * Sort a style request by what the type draws. Words the type does not draw
 * are taken out and returned as refusals. Words the type draws under another
 * prop name are renamed to that prop (textColor -> labelColor on a shape), so
 * every writer lands them on the drawn prop. Colour words stay as spoken;
 * the colour map (utils/shapeColor.js) places them.
 *
 * @returns {{ params: object, refused: Array<object>, words: Array<{word, prop}> }}
 */
export function sortLookWords(type, params = {}) {
  if (!hasLook(type)) return { params, refused: [], words: [] }
  const out = { ...params }
  const refused = []
  const words = []
  for (const word of Object.keys(params)) {
    if (!LOOK_WORDS.has(word) || params[word] === undefined) continue
    const prop = lookProp(type, word)
    if (!prop) {
      delete out[word]
      refused.push(refusal(type, word))
      continue
    }
    words.push({ word, prop })
    const isColourWord = word === 'fill' || word === 'color' || word === 'background'
    if (prop !== word && !isColourWord) {
      delete out[word]
      if (out[prop] === undefined) out[prop] = params[word]
    }
  }
  return { params: out, refused, words }
}
