import { describe, expect, it } from 'vitest'
import { GLANCE_IMAGE, dropUsedGlanceImages, toolMessageContent } from '../memory/boardGlance.js'
import { GLANCE_IMAGE_CAP, IMAGE_READ_NOTE, captionOf, handler, imageTargetSchema, schema } from './glance.js'
import { CAPTION_CUT_NOTE, VISUAL_SUMMARY_DETAILED_SCENE_CHARS, VISUAL_SUMMARY_DETAILED_STORE_CHARS, clipDetailedCaption, detailedCaptionForReading } from '../../../shared/imagePayloadBudgets.js'
import { executeToolCall } from './index.js'
import { validateCoreToolArgs } from './toolArgsValidation.js'

const PNG = 'data:image/png;base64,iVBORw0KGgo='

function ctxWith(shapes, imageSources = {}, { readsImages = true } = {}) {
  const drawn = []
  return {
    drawn,
    glanceReadsImages: readsImages,
    getStoreState: () => ({ shapes, imageSources }),
    glanceTurn: { tool: async (args) => { drawn.push(args); return { ok: true, key: 'k' } } },
  }
}

describe('glance on one image (what see_image did)', () => {
  const shapes = {
    img1: { id: 'img1', type: 'image', props: { src: '[image]' }, meta: { visualSummary: 'A flow on a whiteboard' } },
    note1: { id: 'note1', type: 'note', props: { content: 'hi' } },
  }

  it('the lean schema keeps the board targets, no extra one, and says one image id shows the image', () => {
    expect(imageTargetSchema.function.name).toBe('glance')
    expect(imageTargetSchema.function.parameters.properties.target.enum).toEqual(['changes', 'selection', 'view', 'shapeIds', 'area'])
    expect(imageTargetSchema.function.description).toMatch(/target shapeIds and one image's id you see that image itself/)
    expect(schema.function.parameters.properties.target.enum).not.toContain('image')
    expect(schema.function.description).not.toMatch(/image itself/)
  })

  it('target shapeIds with one image id shows the image itself with its caption, as a picture in the tool message', async () => {
    const ctx = ctxWith(shapes, { img1: PNG })
    const result = await handler({ target: 'shapeIds', shapeIds: ['img1'] }, ctx)
    expect(result).toMatchObject({ ok: true, shapeId: 'img1', caption: 'A flow on a whiteboard' })
    expect(result[GLANCE_IMAGE].dataUrl).toBe(PNG)
    expect(ctx.drawn).toEqual([])
    const content = toolMessageContent(result)
    expect(content.find((part) => part.type === 'image_url').image_url.url).toBe(PNG)
    expect(JSON.stringify(result)).not.toContain('base64')
  })

  it('says the picture is the source, and marks a cached caption that was stored cut short', async () => {
    const full = 'x'.repeat(VISUAL_SUMMARY_DETAILED_STORE_CHARS)
    const cut = { id: 'img2', type: 'image', props: { src: '[image]' }, meta: { visualSummaryDetailed: full } }
    const ctx = ctxWith({ img2: cut }, { img2: PNG })
    const result = await handler({ target: 'shapeIds', shapeIds: ['img2'] }, ctx)
    expect(result.note).toBe(IMAGE_READ_NOTE)
    expect(result.caption.endsWith(CAPTION_CUT_NOTE)).toBe(true)
    // A short caption, or one already marked, stays as it is.
    expect(captionOf({ meta: { visualSummaryDetailed: 'A page of text' } })).toBe('A page of text')
    const marked = clipDetailedCaption('y'.repeat(5000))
    expect(marked.length).toBe(VISUAL_SUMMARY_DETAILED_STORE_CHARS)
    expect(captionOf({ meta: { visualSummaryDetailed: marked } })).toBe(marked)
    expect(clipDetailedCaption('short')).toBe('short')
  })

  it('a caption cut for the scene, or for classic see_image, says it was cut', () => {
    const stored = 'z'.repeat(1500)
    const scene = detailedCaptionForReading(stored, VISUAL_SUMMARY_DETAILED_SCENE_CHARS)
    expect(scene.length).toBe(VISUAL_SUMMARY_DETAILED_SCENE_CHARS)
    expect(scene.endsWith(CAPTION_CUT_NOTE)).toBe(true)
    // Whole and short: as it is. Marked already and short enough: as it is.
    expect(detailedCaptionForReading('A page', VISUAL_SUMMARY_DETAILED_SCENE_CHARS)).toBe('A page')
    expect(detailedCaptionForReading(stored)).toBe(stored)
    const marked = clipDetailedCaption('q'.repeat(5000))
    expect(detailedCaptionForReading(marked)).toBe(marked)
    const markedScene = detailedCaptionForReading(marked, VISUAL_SUMMARY_DETAILED_SCENE_CHARS)
    expect(markedScene.length).toBe(VISUAL_SUMMARY_DETAILED_SCENE_CHARS)
    expect(markedScene.split(CAPTION_CUT_NOTE).length).toBe(2)
    expect(detailedCaptionForReading(undefined)).toBe('')
  })

  it('an image read with glance stays for the rest of the turn; a board glance is sent once', async () => {
    const ctx = ctxWith(shapes, { img1: PNG })
    const read = await handler({ target: 'shapeIds', shapeIds: ['img1'] }, ctx)
    const board = { ok: true, key: 'k', [GLANCE_IMAGE]: { dataUrl: PNG, mime: 'image/png' } }
    const messages = [
      { role: 'tool', content: toolMessageContent(read) },
      { role: 'tool', content: toolMessageContent(board) },
    ]
    const images = (message) => (Array.isArray(message.content) ? message.content.filter((part) => part.type === 'image_url').length : 0)
    for (let round = 0; round < 3; round += 1) dropUsedGlanceImages(messages)
    expect(images(messages[0])).toBe(1)
    expect(images(messages[1])).toBe(0)
  })

  it('target image, from older messages, still reads the image', async () => {
    const ctx = ctxWith(shapes, { img1: PNG })
    expect(await handler({ target: 'image', shapeIds: ['img1'] }, ctx)).toMatchObject({ ok: true, shapeId: 'img1' })
    expect(ctx.drawn).toEqual([])
  })

  it('an older target image call passes validation and shows the image', async () => {
    const args = { target: 'image', shapeIds: ['img1'] }
    expect(validateCoreToolArgs('glance', args)).toBeNull()
    const ctx = ctxWith(shapes, { img1: PNG })
    const result = await executeToolCall({ name: 'glance', arguments: args }, ctx)
    expect(result).toMatchObject({ ok: true, shapeId: 'img1', caption: 'A flow on a whiteboard' })
    expect(result[GLANCE_IMAGE].dataUrl).toBe(PNG)
    expect(ctx.drawn).toEqual([])
    const missing = validateCoreToolArgs('glance', { target: 'image', shapeIds: [] })
    expect(missing?.errors?.[0]).toMatch(/exactly one image id/)
    const rejected = await executeToolCall({ name: 'glance', arguments: { target: 'poster' } }, ctx)
    expect(rejected).toMatchObject({ error: 'Validation failed' })
    expect(rejected.errors?.[0]).toBe('target must be one of changes, selection, view, shapeIds, area')
    expect(ctx.drawn).toEqual([])
  })

  it('a non-image id, or several ids, is drawn as usual', async () => {
    const ctx = ctxWith(shapes, { img1: PNG })
    expect(await handler({ target: 'shapeIds', shapeIds: ['note1'] }, ctx)).toEqual({ ok: true, key: 'k' })
    expect(await handler({ target: 'shapeIds', shapeIds: ['img1', 'note1'] }, ctx)).toEqual({ ok: true, key: 'k' })
    expect(ctx.drawn).toEqual([{ target: 'shapeIds', shapeIds: ['note1'] }, { target: 'shapeIds', shapeIds: ['img1', 'note1'] }])
  })

  it('classic (no glanceReadsImages) draws an image id as before', async () => {
    const ctx = ctxWith(shapes, { img1: PNG }, { readsImages: false })
    expect(await handler({ target: 'shapeIds', shapeIds: ['img1'] }, ctx)).toEqual({ ok: true, key: 'k' })
    expect(ctx.drawn).toEqual([{ target: 'shapeIds', shapeIds: ['img1'] }])
  })

  it('classic, through validation, does not read a legacy target image', async () => {
    // The draw mock accepts any target. Production's planner rejects "image".
    // This locks the branch: classic does not attach the image itself.
    const ctx = ctxWith(shapes, { img1: PNG }, { readsImages: false })
    const result = await executeToolCall({ name: 'glance', arguments: { target: 'image', shapeIds: ['img1'] } }, ctx)
    expect(result).toEqual({ ok: true, key: 'k' })
    expect(result[GLANCE_IMAGE]).toBeUndefined()
    expect(ctx.drawn).toEqual([{ target: 'image', shapeIds: ['img1'] }])
  })

  it('answers plainly for a non-image, a missing picture, or the wrong number of ids', async () => {
    const ctx = ctxWith(shapes)
    expect(await handler({ target: 'image', shapeIds: ['note1'] }, ctx)).toMatchObject({ ok: false, reason: 'note1 is a note, not an image' })
    expect(await handler({ target: 'image', shapeIds: ['img1'] }, ctx)).toMatchObject({ ok: false, reason: 'the image file is not reachable here', caption: 'A flow on a whiteboard' })
    expect(await handler({ target: 'image', shapeIds: ['img1', 'img2'] }, ctx)).toMatchObject({ ok: false, reason: 'to read an image, give exactly one image id in shapeIds' })
  })

  it(`allows ${GLANCE_IMAGE_CAP} image looks per turn; a failed look does not use one`, async () => {
    const ctx = ctxWith(shapes, { img1: PNG })
    await handler({ target: 'image', shapeIds: ['note1'] }, ctx)
    for (let i = 0; i < GLANCE_IMAGE_CAP; i += 1) expect((await handler({ target: 'shapeIds', shapeIds: ['img1'] }, ctx)).ok).toBe(true)
    expect(await handler({ target: 'shapeIds', shapeIds: ['img1'] }, ctx)).toMatchObject({ ok: false, reason: `limit reached: ${GLANCE_IMAGE_CAP} image looks per turn` })
  })

  it('other targets still go to the board glance', async () => {
    const ctx = ctxWith(shapes)
    expect(await handler({ target: 'view' }, ctx)).toEqual({ ok: true, key: 'k' })
    expect(ctx.drawn).toEqual([{ target: 'view' }])
  })
})
