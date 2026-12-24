/** Local vault: no size cap. Keep the hosted save call-shape so CanvasRoot stays intact. */

export const CLOUD_SAVE_MAX_BYTES = 16 * 1024 * 1024

export function hydrateIncomingCloudSnapshot(cloudSnapshot, _localSnapshot) {
  return { snapshot: cloudSnapshot, restored: 0, merged: 0 }
}

export function mergeLocalOnlyShapes(localSnapshot, _cloudSnapshot) {
  return { snapshot: localSnapshot, merged: 0 }
}

function shapeMap(snapshot) {
  const shapes = snapshot?.shapes
  return shapes && typeof shapes === 'object' && !Array.isArray(shapes) ? shapes : null
}

/** Pages from `extra` that the copied shapes sit on and `pages` lacks. */
function pagesFor(ids, shapes, pages, extraPages) {
  if (!extraPages || typeof extraPages !== 'object') return pages
  let out = pages
  for (const id of ids) {
    const pageId = shapes[id]?.pageId
    if (pageId != null && extraPages[pageId] && !(out && pageId in out)) out = { ...(out || {}), [pageId]: extraPages[pageId] }
  }
  return out
}

/**
 * "Pull latest" after a sync conflict (A6-629): the vault copy, plus every
 * shape that exists only in this window. Those are edits that never reached
 * the vault, and Pull latest used to drop every one of them. Shapes both
 * copies have take the vault's version. A kept shape's page comes along, and
 * one whose parent is gone becomes top-level. A shape the other window
 * deleted can come back; that is safer than losing unsaved work.
 */
export function keepUnsavedShapesOnPull(vaultSnapshot, localSnapshot) {
  const vaultShapes = shapeMap(vaultSnapshot)
  const localShapes = shapeMap(localSnapshot)
  if (!vaultShapes || !localShapes) return { snapshot: vaultSnapshot, kept: 0 }
  const missing = Object.keys(localShapes).filter((id) => !(id in vaultShapes))
  if (!missing.length) return { snapshot: vaultSnapshot, kept: 0 }
  const shapes = { ...vaultShapes }
  for (const id of missing) shapes[id] = localShapes[id]
  for (const id of missing) {
    const parentId = shapes[id]?.parentId
    if (parentId != null && !(parentId in shapes)) shapes[id] = { ...shapes[id], parentId: null }
  }
  const pages = pagesFor(missing, shapes, vaultSnapshot.pages, localSnapshot.pages)
  return { snapshot: { ...vaultSnapshot, shapes, ...(pages ? { pages } : {}) }, kept: missing.length }
}

export function reduceSnapshotForCloudSave(snapshot, { wrap } = {}) {
  const body = wrap ? wrap(snapshot) : { snapshot }
  const payload = JSON.stringify(body)
  return {
    snapshot,
    payload,
    payloadLength: payload.length,
    stillTooLarge: false,
    strippedImages: 0,
    strippedComputed: 0,
  }
}
