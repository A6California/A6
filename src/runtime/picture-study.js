/**
 * The study of a picture on the open board, for redrawing it as SVG.
 *
 * For each image item the sandbox holds, under /canvases/_images/:
 *   <id>.measure.txt   what Em reads: the way to start, colours, regions, things
 *   <id>.first.mjs     the first-version program, ready to run
 *   <id>.lines.json    the line work, for `lines()` in a kit program
 *   <id>.trace.json    the colour regions, for `traced()`
 * and the same four as <id>.part.* for the part of it Em is looking at
 * (setStudyPart). Each text is worked out on first read and kept.
 */

import { IMAGES_DIR, SVG_KIT_FILE, safeFileStem } from './canvas-bash-paths.js'


const STUDY_MAX_SIDE = 900

/** What kind of file these bytes are, by how they begin. */
function pictureKind(bytes) {
  const head = Buffer.from(bytes?.slice?.(0, 12) || []).toString('latin1')
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'WebP'
  if (head.startsWith('GIF8')) return 'GIF'
  if (head.slice(4, 12) === 'ftypavif') return 'AVIF'
  if (head.slice(4, 8) === 'ftyp') return 'HEIC'
  return ''
}

/** Why a picture cannot be studied, in words Em can pass on: what it is, and what the person can do. */
function unreadableReason(src, source) {
  const fix = 'To trace it, the person can paste it again as a PNG or JPEG (a screenshot of it works). Tell them that in one line; until then you can only redraw it by eye.'
  if (/^https?:/.test(src)) return `this picture is linked from the web, not kept on the board, so it cannot be studied here. ${fix}`
  const kind = pictureKind(source?.bytes)
  return `this picture ${kind ? `is a ${kind} file, which ` : ''}cannot be studied here: only PNG and JPEG pictures kept on the board can. ${fix}`
}

/** A board image's pixels, at most STUDY_MAX_SIDE on its longer side, or { error }. PNG and JPEG only. */
/** A picture kept in the vault: its bytes and, for PNG or JPEG, its type. Null when it is not there. */
async function vaultPictureBytes(src, vaultRoot) {
  const { readAsset, parseAssetHref } = await import('../vault/assets.js')
  const hash = parseAssetHref(src)
  const asset = hash && vaultRoot ? await readAsset(vaultRoot, hash).catch(() => null) : null
  if (!asset?.bytes) return null
  const ext = String(asset.abs || '').split('.').pop()?.toLowerCase()
  return { bytes: asset.bytes, mime: ext === 'png' ? 'image/png' : /^jpe?g$/.test(ext) ? 'image/jpeg' : '' }
}

/** The part of a picture inside a box, as its own picture. The box is clamped to the picture. */
function cropPixels(pixels, box) {
  const x0 = Math.max(0, Math.min(pixels.width - 1, Math.round(box.x)))
  const y0 = Math.max(0, Math.min(pixels.height - 1, Math.round(box.y)))
  const w = Math.max(1, Math.min(pixels.width - x0, Math.round(box.w)))
  const h = Math.max(1, Math.min(pixels.height - y0, Math.round(box.h)))
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y += 1) data.set(pixels.data.subarray(((y0 + y) * pixels.width + x0) * 4, ((y0 + y) * pixels.width + x0 + w) * 4), y * w * 4)
  return { data, width: w, height: h, box: { x: x0, y: y0, w, h } }
}

/**
 * The part of each picture Em is working on: a box in the picture's pixels,
 * set when she looks at that part (glance with `part`). Its study is
 * /canvases/_images/<id>.part.*: the same three files, of that part alone.
 */
const STUDY_PARTS_MAX = 24
const studyParts = new Map()
export function setStudyPart(shapeId, box) {
  studyParts.delete(shapeId)
  if (box) studyParts.set(shapeId, box)
  while (studyParts.size > STUDY_PARTS_MAX) studyParts.delete(studyParts.keys().next().value)
}
export const studyPartOf = shapeId => studyParts.get(shapeId) || null

export async function boardImagePixels(shape, vaultRoot, part = null) {
  const { decodeRgba, parseDataUrl, shrinkOntoWhite } = await import('../../server/agent-v2/tools/visionImage.js')
  const src = String(shape.props?.src || '')
  const source = src.startsWith('a6-asset://') ? await vaultPictureBytes(src, vaultRoot) : src.startsWith('data:image/') ? parseDataUrl(src) : null
  const pixels = source ? decodeRgba(source.bytes, source.mime) : null
  if (!pixels) return { error: unreadableReason(src, source) }
  // Studied small for speed, reported in the picture's own pixels: `scale` takes one back to the other.
  const whole = part ? cropPixels(pixels, part) : pixels
  const small = shrinkOntoWhite(whole, STUDY_MAX_SIDE)
  return { ...small, scale: whole.width / small.width, ...(part ? { part: whole.box } : {}) }
}

/**
 * /canvases/_images/<id>.measure.txt, <id>.trace.json and <id>.lines.json for
 * each picture on the open board, worked out when first read: what the picture
 * is made of (shared/imageMeasure.js), its outlines as path data
 * (shared/imageTrace.js) and, for a line drawing, the centre line of every
 * stroke (shared/imageCentreline.js), in the picture's own pixels. Em rebuilds a picture as an SVG graphic from these.
 */
const STUDY_CACHE_MAX = 36 // twelve pictures' three files
const STUDY_CACHE_CHARS = 20_000_000 // and never more than this much text in all
const studyCache = new Map()
let studyCacheChars = 0

/** Which picture this is, cheaply: its id, where it comes from and how long that is, and the two ends of it. */
function studyKey(shape, kind) {
  const src = String(shape.props?.src || shape.props?.assetId || '')
  return `${kind}|${shape.id}|${src.length}|${src.slice(0, 96)}|${src.slice(-96)}`
}

/**
 * A study file's text, worked out once per picture and kept: Em reads the
 * same picture's study on every round of a redraw, and the study of a large
 * picture takes seconds of the sandbox's ten.
 */
/** Studies being worked out now, by key: two readers of one study share the one piece of work. */
const studiesInWork = new Map()

function keepStudy(key, text) {
  if (text.startsWith('{"error"') || /^this picture |^no /.test(text)) return
  studyCache.set(key, text)
  studyCacheChars += text.length
  while (studyCache.size > 1 && (studyCache.size > STUDY_CACHE_MAX || studyCacheChars > STUDY_CACHE_CHARS)) {
    const oldest = studyCache.keys().next().value
    studyCacheChars -= studyCache.get(oldest).length
    studyCache.delete(oldest)
  }
}

function keptStudy(shape, kind, make) {
  return async () => {
    const key = studyKey(shape, kind)
    if (studyCache.has(key)) return studyCache.get(key)
    if (studiesInWork.has(key)) return studiesInWork.get(key)
    const work = make().then(text => { keepStudy(key, text); return text }).finally(() => studiesInWork.delete(key))
    studiesInWork.set(key, work)
    return work
  }
}

/** The last line of every measure file: Em lands on the numbers first, and the way to use them is one file away. */
const REDRAW_GUIDE_NOTE = 'To redraw from this: cat /canvases/_lib/guides/redraw.md first (the steps, true lines with nothing moved, how far to tidy).'

const boxText = box => `{ x: ${box.x}, y: ${box.y}, w: ${box.w}, h: ${box.h} }`

/**
 * A first version of the redraw as a program Em can run as it stands: every
 * colour area, solid, dot and line of the study, painted. It is the start she
 * improves part by part, not the result.
 */
/** The first-version program of a picture (or part): everything the study found, drawn in true lines. */
/** A whole picture's redraw is placed at the size the picture has on the board, not its size in pixels. */
function sizeOnBoard(shape, part) {
  if (part || !(shape.w > 0) || !(shape.h > 0)) return ''
  return `, w: ${Math.round(shape.w)}, h: ${Math.round(shape.h)}`
}

function starterProgram({ shape, stem, part }) {
  return [
    `import { lines, drawing, stage, INK } from '${SVG_KIT_FILE}'`,
    `const art = lines('${stem}.lines.json')`,
    `const d = drawing({ width: art.width, height: art.height, redraws: '${shape.id}'${part ? `, crop: ${boxText(part)}` : ''} })`,
    "// Each colour area spreads a little under the lines beside it, so no paper shows in the seam. A small spot of colour (area.accent) keeps its size.",
    "art.fills.forEach((area, i) => d.part(`area-${i + 1}`, area.shape, { fill: area.colour, ...(area.accent ? {} : { stroke: area.colour, strokeWidth: art.lineWidth * 1.5, linejoin: 'round' }) }))",
    "// Dots are in the picture's own ink colour, as its lines are. A solid shape is in its own colour.",
    "const ink = art.inks[0]?.colour ?? INK",
    "art.solids.forEach((solid, i) => d.part(`solid-${i + 1}`, solid.shape, { fill: solid.colour ?? ink }))",
    "const pen = { linecap: 'round', linejoin: 'round' }",
    "art.pen(art.dots).forEach((dots, i) => d.part(`dots-${i + 1}`, dots.shape, { ...pen, stroke: ink, strokeWidth: dots.width }))",
    "art.inks.forEach((ink, i) => art.pen(art.true(ink.strokes)).forEach((line, k) => d.part(`lines-${i + 1}-${k + 1}`, line.shape, { ...pen, stroke: ink.colour, strokeWidth: line.width })))",
    `stage(d, { place: { beside: '${shape.id}'${sizeOnBoard(shape, part)} } })`,
  ]
}

function starterLines({ shape, stem, part }) {
  return [
    `first version. It is saved as ${stem}.first.mjs: run \`js-exec ${stem}.first.mjs\`, then canvas_bash_apply, and it is on the board. Do that before studying more, then improve it part by part. The program:`,
    ...starterProgram({ shape, stem, part }),
    '// What you have to work with, all in these pixels, each thing with its box { x, y, w, h }:',
    '//   art.strokes { name, colour, width, length, closed, box, shape }   art.solids { colour, area, box, shape }   art.fills { colour, area, box, shape, accent }   art.dots { at, r, box }',
    '//   art.only(box, …) and art.except(box, …) give the same study with only, or without, what lies in those boxes (a page\'s text, a note)',
    '//   art.inBox(box) and art.assign({ name: box, … }).parts[name].strokes pick strokes by place',
    '//   art.true(strokes) whole true lines { kind, width, closed, shape }   art.gestures(strokes) whole lines as the hand drew them',
    '//   art.pen(lines) sorts strokes, true lines or dots by weight, to draw with a stroke   art.brush(strokes) keeps a swelling line, as a fill',
  ]
}

const NO_LINES_NOTE = `This picture is a photograph or a painting: many soft colours and no lines of its own, so the study below is patches of colour, not a drawing. To redraw it, draw it first: /canvases/_lib/guides/redraw.md, "When the lines are not in the picture".`

/** The three study files of one picture, or of one part of it, under `stem`. */
function studySet(files, shape, vaultRoot, stem, part) {
  const kind = name => (part ? `${name}@${[part.x, part.y, part.w, part.h].join(',')}` : name)
  let pixels = null
  const read = () => { pixels ??= boardImagePixels(shape, vaultRoot, part); return pixels }
  files[`${stem}.measure.txt`] = keptStudy(shape, kind('measure'), async () => {
    const image = await read()
    if (image.error) return `${image.error}\n`
    const { measureImage, measurementLines, scaleMeasurement, hasNoLines, crowding } = await import('../../shared/imageMeasure.js')
    const { structureLines, thingLines } = await import('../../shared/imageStructure.js')
    const measured = scaleMeasurement(measureImage(image), image.scale)
    const lead = image.part ? [`This is the part ${image.part.x},${image.part.y} ${image.part.w}×${image.part.h} of picture ${shape.id}, studied on its own. Everything here and in ${stem}.lines.json and ${stem}.trace.json is in the part's own pixels: 0,0 is the part's top left corner.`] : []
    // The way to start comes first: a reader who takes only the top of a long measure still has it.
    const crowded = hasNoLines(measured) ? null : crowding(measured)
    if (hasNoLines(measured)) lead.push(NO_LINES_NOTE, '')
    else if (crowded) lead.push(`This drawing is crowded for an SVG redraw: ${crowded}. A redraw is truest of a subject on plain paper. If this is a study you made, make a simpler one (the subject and its key details only, no background) before you redraw it.`, '')
    // The first version reads the lines next, inside its 10 s: start them now, while Em reads this.
    // Not for a photograph: Em draws that first and redraws the drawing.
    if (!hasNoLines(measured)) setTimeout(() => files[`${stem}.lines.json`]().catch(() => {}), 0)
    return `${[...lead, ...starterLines({ shape, stem, part: image.part }), '', ...measurementLines(measured), ...thingLines(measured), ...structureLines(measured), '', REDRAW_GUIDE_NOTE].join('\n')}\n`
  })
  files[`${stem}.first.mjs`] = `${starterProgram({ shape, stem, part }).join('\n')}\n`
  files[`${stem}.lines.json`] = keptStudy(shape, kind('lines'), async () => {
    const image = await read()
    if (image.error) return `${JSON.stringify({ error: image.error })}\n`
    const { traceCentrelines, scaleCentrelines } = await import('../../shared/imageCentreline.js')
    return `${JSON.stringify(scaleCentrelines(traceCentrelines(image), image.scale))}\n`
  })
  files[`${stem}.trace.json`] = keptStudy(shape, kind('trace'), async () => {
    const image = await read()
    if (image.error) return `${JSON.stringify({ error: image.error })}\n`
    const { traceImage, scaleTrace } = await import('../../shared/imageTrace.js')
    return `${JSON.stringify(scaleTrace(traceImage(image), image.scale))}\n`
  })
}

export function imageStudyFiles(shapes, vaultRoot) {
  const files = {}
  const list = Array.isArray(shapes) ? shapes : Object.values(shapes || {})
  for (const shape of list) {
    if (shape?.type !== 'image') continue
    const stem = `${IMAGES_DIR}/${safeFileStem(shape.id)}`
    studySet(files, shape, vaultRoot, stem, null)
    const part = studyPartOf(shape.id)
    if (part) studySet(files, shape, vaultRoot, `${stem}.part`, part)
  }
  return files
}
