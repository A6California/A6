/**
 * sample_colors — exact hex color eyedropper for images and board shapes.
 *
 * Reads exact resolved #rrggbb hexes for board shapes directly from storeState,
 * and samples live rendered pixels from images (full palette or named regions)
 * via the browser clientBridge so Em can match colors 100% hex-exact without
 * guessing by eye.
 */

import { readShapeColors } from '../../../src/canvas-engine/utils/sampleShapeColorsCore.js'

const MAX_SHAPES = 20
const MAX_REGIONS = 12

export const schema = {
  type: 'function',
  function: {
    name: 'sample_colors',
    description:
      'Sample exact #rrggbb hex colors from images (full palette or specific regions/points) and board shapes (notes, rectangles, frames, text, arrows). Use before creating or styling notes, shapes, or tokens that should match colors on the board 100% verbatim.',
    parameters: {
      type: 'object',
      properties: {
        shapeIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Board item IDs (images, notes, shapes, frames, text, arrows) to sample exact hex colors from.',
        },
        shapeId: {
          type: 'string',
          description: 'Optional single image item ID when sampling specific `regions` inside that image.',
        },
        regions: {
          type: 'array',
          description: 'Optional regions or points inside `shapeId` to sample exact pixel hexes at.',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: 'Short label for this swatch (e.g. "Pixel 10a card").' },
              rx: { type: 'number', description: 'Horizontal position 0..1 within the image shape.' },
              ry: { type: 'number', description: 'Vertical position 0..1 within the image shape.' },
              rw: { type: 'number', description: 'Optional normalized box width 0..1.' },
              rh: { type: 'number', description: 'Optional normalized box height 0..1.' },
              rect: {
                type: 'object',
                description: 'Optional page-space box { x, y, w, h } (e.g. from find_image_visual_anchors).',
                properties: {
                  x: { type: 'number' },
                  y: { type: 'number' },
                  w: { type: 'number' },
                  h: { type: 'number' },
                },
              },
            },
          },
        },
        maxColors: {
          type: 'number',
          description: 'Max distinct palette swatches for whole-image sampling (default 6, max 12).',
        },
      },
    },
  },
}

function collectRequestedIds(args) {
  const ids = []
  if (Array.isArray(args?.shapeIds)) {
    for (const id of args.shapeIds) if (typeof id === 'string' && id.trim()) ids.push(id.trim())
  }
  if (typeof args?.shapeId === 'string' && args.shapeId.trim()) ids.push(args.shapeId.trim())
  return [...new Set(ids)].slice(0, MAX_SHAPES)
}

function normalizeRegions(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((r) => r && typeof r === 'object')
    .slice(0, MAX_REGIONS)
    .map((r) => ({
      ...(typeof r.label === 'string' && r.label.trim() ? { label: r.label.trim() } : {}),
      ...(r.rect && typeof r.rect === 'object' ? { rect: r.rect } : {}),
      ...(Number.isFinite(Number(r.rx)) ? { rx: Number(r.rx) } : {}),
      ...(Number.isFinite(Number(r.ry)) ? { ry: Number(r.ry) } : {}),
      ...(Number.isFinite(Number(r.rw)) ? { rw: Number(r.rw) } : {}),
      ...(Number.isFinite(Number(r.rh)) ? { rh: Number(r.rh) } : {}),
    }))
}

function buildRegionsByShape(args, imageIds) {
  const regions = normalizeRegions(args?.regions)
  const target = typeof args?.shapeId === 'string' ? args.shapeId.trim() : ''
  return target && imageIds.includes(target) && regions.length ? { [target]: regions } : {}
}

async function sampleImageColors(imageIds, args, ctx) {
  if (!imageIds.length) return []
  const bridgeFn = ctx.clientBridge?.sampleColors
  const regionsByShape = buildRegionsByShape(args, imageIds)
  const maxColors = Math.max(1, Math.min(12, Number(args?.maxColors) || 6))
  const live = typeof bridgeFn === 'function'
    ? await bridgeFn({ shapeIds: imageIds, regionsByShape, maxColors }).catch(() => null)
    : null
  if (Array.isArray(live?.images) && live.images.length) return live.images
  return imageIds.map((id) => ({ id, type: 'image', error: 'Open board window required to sample image pixels.' }))
}

export async function handler(args, ctx) {
  const shapesMap = ctx.getStoreState?.()?.shapes || {}
  const ids = collectRequestedIds(args)
  if (!ids.length) return { error: 'Provide at least one shapeId or shapeIds to sample colors from.' }

  const missing = ids.filter((id) => !shapesMap[id])
  const found = ids.map((id) => shapesMap[id]).filter(Boolean)
  if (!found.length) return { error: `Shapes not found on the board: ${missing.join(', ')}` }

  const shapeColors = found.filter((s) => s.type !== 'image').map(readShapeColors).filter(Boolean)
  const imageIds = found.filter((s) => s.type === 'image').map((s) => s.id)
  const imageColors = await sampleImageColors(imageIds, args, ctx)

  return {
    shapes: shapeColors,
    images: imageColors,
    ...(missing.length ? { missing } : {}),
    note: 'Pass these exact #rrggbb hex values directly as color, fill, stroke, or textColor in change_board.',
  }
}
