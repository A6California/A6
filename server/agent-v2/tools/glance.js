/**
 * glance — a small picture of part of the board, drawn by the client.
 *
 * The per-turn state (caps, the render bridge, the journal counts) lives in
 * ctx.glanceTurn (memory/boardGlance.js). Hosts that cannot draw a glance, or
 * whose model does not take images, do not offer the tool (capability
 * boardGlance) and the handler answers plainly if it is called anyway.
 *
 * Glancing at one image is the one look that is not drawn: on a profile
 * without see_image (ctx.glanceReadsImages), target shapeIds with exactly one
 * image's id shows Em that image as itself, at reading size, with its cached
 * caption. Em's own model reads it, so there is no second vision call. This
 * is what see_image did; the lean profiles offer glance in its place
 * (`imageTargetSchema`, src/runtime/em-profiles.js). Target "image" is not in
 * the schema anymore. validateCoreToolArgs still accepts it with exactly one
 * id, so an older message reaches this handler. Classic keeps see_image, the
 * plain schema, and a drawn glance for every target.
 */

import { GLANCE_AREA_TEXT, GLANCE_IMAGE, glanceToolSchema } from '../memory/boardGlance.js'
import { boardImageForVision, fitImageForVision } from './visionImage.js'
import { detailedCaptionForReading } from '../../../shared/imagePayloadBudgets.js'

export const GLANCE_IMAGE_TARGET = 'image'
/** Image looks per turn, apart from the board glances (an image costs more than a glance). */
export const GLANCE_IMAGE_CAP = 2

const base = glanceToolSchema.function

export const schema = glanceToolSchema

/** The glance a profile without see_image offers: same targets, and one image's id shows the image itself. */
export const imageTargetSchema = Object.freeze({
  type: 'function',
  function: {
    ...base,
    description: `${base.description} With target shapeIds and one image's id you see that image itself at reading size, with its caption, to read its text, a diagram, a chart or a screenshot. The cached caption in the scene is enough for what an image is about; look only when you need what is in it. Up to ${GLANCE_IMAGE_CAP} images per turn.`,
  },
})

/** The glance the empowered profile offers: no preview caveat, the live board, more looks. */
export const EMPOWERED_GLANCE_CAP = 6

export const empoweredGlanceSchema = Object.freeze({
  type: 'function',
  function: {
    ...base,
    parameters: {
      ...base.parameters,
      properties: {
        ...base.parameters.properties,
        regions: { type: 'boolean', description: 'With one image id: show the image with its measured regions numbered (tag 7 is r7 in its measure.txt), for redrawing it.' },
        part: {
          type: 'object',
          description: 'With one image id: look closer at one part of the image, a box in the image\'s own pixels. You see that part large, and it becomes the part you are redrawing: its own study appears as /canvases/_images/<id>.part.measure.txt (with .part.lines.json and .part.trace.json), free of everything outside the box.',
          properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } },
          required: ['x', 'y', 'w', 'h'],
        },
      },
    },
    description: `A picture of the live board with numbered tags and a key (tag → shape id and label). Changed shapes are outlined; removed shapes and the old places of moved shapes show as dashed boxes. target: changes (since your last reply, or since this turn began once you edited) | selection | view | shapeIds | area. Handwriting and sketches are rendered together as an image, including the surrounding strokes. ${GLANCE_AREA_TEXT} Use it to check arrows, clipping, spacing and layout, and to read sketches. A picture of each spatial edit also comes back with the edit itself. With target shapeIds and one image's id you see that image itself at reading size, with its caption; add regions: true to see it with its measured regions numbered, to tell which r-number in its measure.txt is which thing. Add part: { x, y, w, h } (image pixels) to look closer at one part and get that part's own study to redraw from. Up to ${EMPOWERED_GLANCE_CAP} per turn, plus 1 more after a change lands.`,
  },
})

const imageLooks = new WeakMap()

/**
 * The cached caption for an image. A detailed caption that was cut says so
 * (detailedCaptionForReading): without the mark, Em read a caption that stops
 * mid-sentence as the end of what she had checked.
 */
export function captionOf(shape) {
  const detailed = detailedCaptionForReading(shape?.meta?.visualSummaryDetailed)
  if (detailed) return detailed
  const short = shape?.meta?.visualSummary
  return typeof short === 'string' && short.trim() ? short.trim() : null
}

/** Said with the image itself: the picture is the source, the caption only an earlier summary. */
export const IMAGE_READ_NOTE = 'The picture is the image itself, at reading size: read its text and details from the picture. The caption is an earlier summary of it and may be shorter than the image.'

const keyLooks = new WeakMap()
export const REGION_KEY_NOTE = 'The picture, faded, with each measured region numbered: tag 7 is r7 in its measure.txt. Use it to say which regions make up each part before you build.'

/** The scene's copy of a picture is cut short; pair it with the full source kept beside it. */
function imageShapeWithSource(ctx, shapeId) {
  const storeState = ctx.getStoreState?.()
  const shape = storeState?.shapes?.[shapeId]
  return { ...shape, props: { ...shape?.props, src: storeState?.imageSources?.[shapeId] || shape?.props?.src } }
}

/** Validate a part box `{ x, y, w, h }` in image pixels (at least 8×8), or null. */
function parsePartBox(part) {
  const [x, y, w, h] = ['x', 'y', 'w', 'h'].map((key) => Number(part?.[key]))
  if ([x, y, w, h].some((v) => !Number.isFinite(v)) || w < 8 || h < 8) return null
  return { x, y, w, h }
}

/** Exactly one non-empty image id from `shapeIds`, or null. */
function singleImageId(shapeIds) {
  const ids = Array.isArray(shapeIds) ? shapeIds.filter((id) => typeof id === 'string' && id) : []
  return ids.length === 1 ? ids[0] : null
}

/**
 * One image with its measured regions numbered on it (shared/imageRegionKey.js).
 * Once per image per turn, and apart from the two plain image looks: it is the
 * same picture again, shown so the numbers in the study and the things Em sees
 * are one list.
 */
async function lookAtRegions(shapeId, ctx) {
  const seen = keyLooks.get(ctx.glanceTurn) || new Set()
  if (seen.has(shapeId)) return { ok: false, reason: 'you already have the numbered picture of this image this turn' }
  const whole = imageShapeWithSource(ctx, shapeId)
  const { boardImagePixels } = await import('../../../src/runtime/canvas-bash-script.js')
  const pixels = await boardImagePixels(whole, ctx.vaultRoot || null)
  if (pixels.error) return { ok: false, reason: pixels.error }
  const [{ measureImage }, { regionKeyImage }, { PNG }] = await Promise.all([import('../../../shared/imageMeasure.js'), import('../../../shared/imageRegionKey.js'), import('pngjs')])
  const measured = measureImage(pixels)
  if (!measured.regions.length) return { ok: false, reason: 'no regions were measured in this picture' }
  const key = regionKeyImage(pixels, measured)
  const png = PNG.sync.write({ width: key.width, height: key.height, data: Buffer.from(key.data.buffer, key.data.byteOffset, key.data.byteLength) })
  const dataUrl = fitImageForVision(`data:image/png;base64,${png.toString('base64')}`)
  keyLooks.set(ctx.glanceTurn, seen.add(shapeId))
  return { ok: true, shapeId, regions: measured.regions.length, note: REGION_KEY_NOTE, [GLANCE_IMAGE]: { dataUrl, mime: dataUrl.slice(5, dataUrl.indexOf(';')), keep: true } }
}

const partLooks = new WeakMap()
export const GLANCE_PART_CAP = 4

/**
 * One part of an image, seen large, and made the part Em is redrawing: its
 * study is then /canvases/_images/<id>.part.* (src/runtime/canvas-bash-script.js).
 * A magazine cover's illustration without its text; one vase of three.
 */
async function lookAtPart(shapeId, part, ctx) {
  const box = parsePartBox(part)
  if (!box) return { ok: false, reason: 'part needs x, y, w and h in the image\'s pixels, at least 8 wide and tall' }
  const used = partLooks.get(ctx.glanceTurn) || 0
  if (used >= GLANCE_PART_CAP) return { ok: false, reason: `limit reached: ${GLANCE_PART_CAP} closer looks per turn` }
  const whole = imageShapeWithSource(ctx, shapeId)
  const { boardImagePixels, setStudyPart, IMAGES_DIR, safeFileStem } = await import('../../../src/runtime/canvas-bash-script.js')
  const pixels = await boardImagePixels(whole, ctx.vaultRoot || null, box)
  if (pixels.error) return { ok: false, reason: pixels.error }
  partLooks.set(ctx.glanceTurn, used + 1)
  setStudyPart(shapeId, pixels.part)
  const { PNG } = await import('pngjs')
  const png = PNG.sync.write({ width: pixels.width, height: pixels.height, data: Buffer.from(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength) })
  const dataUrl = fitImageForVision(`data:image/png;base64,${png.toString('base64')}`)
  const stem = `${IMAGES_DIR}/${safeFileStem(shapeId)}.part`
  return {
    ok: true,
    shapeId,
    part: pixels.part,
    note: `This is that part of the image, on its own. Its study is ${stem}.measure.txt (start there: it ends with a first version to run), ${stem}.lines.json and ${stem}.trace.json, in the part's own pixels. If the box cuts the thing off or lets in something that is not part of it, look again with a better box.`,
    [GLANCE_IMAGE]: { dataUrl, mime: dataUrl.slice(5, dataUrl.indexOf(';')), keep: true },
  }
}

async function lookAtImage(args, ctx) {
  const shapeId = singleImageId(args.shapeIds)
  if (!shapeId) return { ok: false, reason: 'to read an image, give exactly one image id in shapeIds' }
  if (args.part && typeof args.part === 'object') return lookAtPart(shapeId, args.part, ctx)
  if (args.regions === true) return lookAtRegions(shapeId, ctx)
  const used = imageLooks.get(ctx.glanceTurn) || 0
  if (used >= GLANCE_IMAGE_CAP) return { ok: false, reason: `limit reached: ${GLANCE_IMAGE_CAP} image looks per turn` }
  // Calls in one round run side by side: hold the slot before reading.
  imageLooks.set(ctx.glanceTurn, used + 1)
  const storeState = ctx.getStoreState?.()
  const shape = storeState?.shapes?.[shapeId]
  const image = await boardImageForVision(storeState, shapeId, { vaultRoot: ctx.vaultRoot || null })
  const caption = captionOf(shape)
  if (!image.dataUrl) {
    imageLooks.set(ctx.glanceTurn, (imageLooks.get(ctx.glanceTurn) || 1) - 1)
    return { ok: false, reason: image.error, ...(caption ? { caption } : {}) }
  }
  return {
    ok: true,
    shapeId,
    note: IMAGE_READ_NOTE,
    ...(caption ? { caption } : {}),
    // Kept for the rest of the turn (not dropped after one round): Em often finds where to write before writing.
    [GLANCE_IMAGE]: { dataUrl: image.dataUrl, mime: image.mime, keep: true },
  }
}

/** One image's id on a profile that reads images with glance: show the image, do not draw it. */
function wantsImage(args, ctx) {
  if (!ctx.glanceReadsImages) return false
  if (args?.target === GLANCE_IMAGE_TARGET) return true
  if (args?.target !== 'shapeIds' || !Array.isArray(args.shapeIds) || args.shapeIds.length !== 1) return false
  return ctx.getStoreState?.()?.shapes?.[args.shapeIds[0]]?.type === 'image'
}

export async function handler(args, ctx) {
  if (!ctx?.glanceTurn) return { ok: false, reason: 'glance is not available here' }
  if (wantsImage(args, ctx)) return lookAtImage(args, ctx)
  return ctx.glanceTurn.tool(args || {})
}
