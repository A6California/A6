/**
 * Resolve existing recipe-tagged shapes from a canvas KV snapshot.
 */

export function getShapeRecords(snapshot) {
  const tldrawStore = snapshot?.store || snapshot?.document?.store
  if (tldrawStore && typeof tldrawStore === 'object') {
    return Object.values(tldrawStore).filter((record) => record?.id?.startsWith?.('shape:'))
  }
  const nativeShapes = snapshot?.shapes
  if (Array.isArray(nativeShapes)) return nativeShapes
  if (nativeShapes && typeof nativeShapes === 'object') return Object.values(nativeShapes)
  return []
}

export function recipeSourceTag(recipeId) {
  return `recipe:${recipeId}`
}

/**
 * @returns {Promise<{
 *   frameId?: string,
 *   documentId?: string,
 *   imageId?: string,
 *   x: number,
 *   y: number,
 *   w?: number,
 *   h?: number,
 *   shapeIds: string[],
 * } | null>}
 */
// A recipe delivered as one document has no frame; its document anchors the position.
function pickAnchor(realFrame, document, matches) {
  return realFrame || document || matches[0]
}

export async function loadRecipeArtifact(kv, userId, surfaceId, recipeId) {
  if (!kv || !userId || !surfaceId || !recipeId) return null
  const canvasRecord = await kv.get(`canvas:${userId}:${surfaceId}`).catch(() => null)
  if (!canvasRecord) return null

  const snapshot = canvasRecord?.snapshot || canvasRecord
  const source = recipeSourceTag(recipeId)
  const matches = getShapeRecords(snapshot).filter((shape) => shape?.meta?.source === source)
  if (!matches.length) return null

  const realFrame = matches.find((shape) => shape.type === 'frame')
  const document = matches.find((shape) => shape.type === 'text-document' || shape.type === 'document')
  const image = matches.find((shape) => shape.type === 'image')
  const frame = pickAnchor(realFrame, document, matches)

  const props = frame?.props || {}
  return {
    frameId: realFrame?.id,
    documentId: document?.id,
    imageId: image?.id,
    x: Math.round(Number(frame?.x || 0)),
    y: Math.round(Number(frame?.y || 0)),
    w: Math.round(Number(frame?.w || props.w || 0)),
    h: Math.round(Number(frame?.h || props.h || 0)),
    shapeIds: matches.map((shape) => shape.id).filter(Boolean),
  }
}
