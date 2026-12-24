import { randomUUID } from 'crypto'
import { getShapeRecords, recipeSourceTag } from './recipeShapeResolver.js'

const PAD = 24

function layoutOp(id, updates, recipeId) {
  return {
    opId: randomUUID(),
    actionType: 'update',
    params: {
      type: updates.type || 'document',
      id,
      config: {
        ...updates,
        meta: { source: recipeSourceTag(recipeId) },
      },
    },
  }
}

/**
 * Deterministic layout pass: fit document and image inside the recipe frame.
 * Server-side only — emits update ops for the client executor.
 */
export function buildRecipeLayoutOps({ recipeId, snapshot, artifactHint = null }) {
  const source = recipeSourceTag(recipeId)
  const allShapes = getShapeRecords(snapshot)
  const tagged = allShapes.filter((shape) => shape?.meta?.source === source)
  let shapes = tagged
  if (!shapes.length && artifactHint?.frameId) {
    const hintIds = new Set(
      [artifactHint.frameId, artifactHint.documentId, artifactHint.imageId].filter(Boolean),
    )
    shapes = allShapes.filter((shape) => hintIds.has(shape.id))
  }
  if (!shapes.length) return []

  const byId = Object.fromEntries(shapes.map((shape) => [shape.id, shape]))
  const frame = findRecipeFrame(byId[artifactHint?.frameId], shapes)
  if (!frame) return []

  const frameX = Number(frame.x || 0)
  const frameY = Number(frame.y || 0)
  const frameW = Number(frame.w || frame.props?.w || 920)
  const frameH = Number(frame.h || frame.props?.h || 640)

  const document = byId[artifactHint?.documentId]
    || shapes.find((shape) => shape.type === 'text-document' || shape.type === 'document')
  const image = byId[artifactHint?.imageId]
    || shapes.find((shape) => shape.type === 'image')

  const ops = []

  if (image) {
    const imageW = 200
    const imageH = 200
    ops.push(layoutOp(image.id, {
      type: 'image',
      x: frameX + frameW - imageW - PAD,
      y: frameY + PAD,
      w: imageW,
      h: imageH,
    }, recipeId))
  }

  if (document) {
    const docW = image ? frameW - 240 - PAD * 2 : frameW - PAD * 2
    const docH = frameH - PAD * 2
    ops.push(layoutOp(document.id, {
      type: 'document',
      x: frameX + PAD,
      y: frameY + PAD,
      w: docW,
      h: docH,
    }, recipeId))
  }

  return ops.slice(0, 6)
}

/** Only a real frame: a recipe delivered as one document has none, and is left as it is. */
function findRecipeFrame(hinted, shapes) {
  if (hinted?.type === 'frame') return hinted
  return shapes.find((shape) => shape.type === 'frame') || null
}

function shapeFromCreateOp(op) {
  const config = op?.params?.config || {}
  const type = op?.params?.type
  const recipeId = config.meta?.source?.replace(/^recipe:/, '') || null
  return {
    id: config.id,
    type,
    x: config.x,
    y: config.y,
    w: config.w,
    h: config.h,
    props: config,
    meta: config.meta || (recipeId ? { source: `recipe:${recipeId}` } : {}),
  }
}

/** Layout from pending compose queue (before client has applied ops). */
export function buildRecipeLayoutOpsFromQueue({ recipeId, composeOps = [] }) {
  const creates = (composeOps || []).filter((op) => op.actionType === 'create')
  if (!creates.length) return []

  const shapes = creates.map(shapeFromCreateOp).filter((shape) => shape.id)
  const frame = shapes.find((shape) => shape.type === 'frame')
  if (!frame) return []

  return buildRecipeLayoutOps({
    recipeId,
    snapshot: { shapes },
    artifactHint: {
      frameId: frame.id,
      documentId: shapes.find((shape) => shape.type === 'document')?.id,
      imageId: shapes.find((shape) => shape.type === 'image')?.id,
    },
  })
}

export async function runRecipeLayoutPass({ kv, job, recipeId, artifactHint, composeOps = [] }) {
  const fromQueue = buildRecipeLayoutOpsFromQueue({ recipeId, composeOps })
  if (fromQueue.length) return fromQueue

  if (!kv || !job?.userId || !job?.surfaceId) return []
  const canvasRecord = await kv.get(`canvas:${job.userId}:${job.surfaceId}`).catch(() => null)
  const snapshot = canvasRecord?.snapshot || canvasRecord
  return buildRecipeLayoutOps({ recipeId, snapshot, artifactHint })
}
