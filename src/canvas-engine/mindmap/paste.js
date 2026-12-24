/**
 * A6 Canvas Engine — Mind-map paste repair.
 *
 * Mind-map edges are render-only projections of `meta.mindmap.{mapId, parentId}`
 * (MindEdgeLayer) — there are no edge shapes for the clipboard to carry. When
 * pasteShapes clones mindnode shapes under fresh ids, the copied meta still
 * points at the SOURCE ids and map, so parentage references shapes that don't
 * exist on the target canvas and the nodes render as disconnected orphans.
 *
 * This module rewrites the pasted nodes' mindmap meta through the same
 * old→new id mapping the paste used for the shapes themselves, then relayouts
 * so the tree reads immediately.
 */
import { isMindNode, mm, updateNode } from './graph'
import { applyLayout } from './layout'
import { isTreeArrow } from './treeEdges'
import { useCanvasStore } from '../core/store'
import { nanoid } from '../utils/nanoid'

/**
 * Repair mind-map structure on freshly pasted shapes.
 *
 * - `parentId` is remapped through `oldToNew`; nodes whose parent was not part
 *   of the paste become roots of the pasted map.
 * - Each source map gets a fresh `mapId`, so a paste never merges into an
 *   existing map with the same id (same-canvas duplicate) and maps copied from
 *   another canvas stay distinct.
 * - `order` / `pinned` / `collapsed` / `author` survive the paste;
 *   `ghost` / `pendingDelete` are cleared — a paste is a deliberate human act,
 *   not a pending Em suggestion.
 * - `applyLayout` runs once per pasted map, anchored on the pasted root's
 *   position, so edges and tree shape appear immediately.
 *
 * @param {Map<string, string>} oldToNew source shape id → pasted shape id
 * @returns {string[]} fresh mapIds created by this paste (empty if no mindnodes)
 */
export function remapPastedMindNodes(oldToNew) {
  const shapes = useCanvasStore.getState().shapes
  const freshMapIds = new Map() // source mapId → pasted mapId

  for (const newId of oldToNew.values()) {
    const node = shapes[newId]
    if (!isMindNode(node)) continue
    const meta = mm(node) // still carries the source mapId/parentId here
    if (!freshMapIds.has(meta.mapId)) freshMapIds.set(meta.mapId, `map-${nanoid()}`)
    const parentId = meta.parentId != null ? (oldToNew.get(meta.parentId) ?? null) : null
    updateNode(newId, {
      mapId: freshMapIds.get(meta.mapId),
      parentId,
      ghost: false,
      pendingDelete: false,
    })
  }

  // Flow main-path lines (treeEdges.js) follow their child into the paste, or
  // are dropped when the child stayed behind.
  const strays = []
  const lines = []
  for (const newId of oldToNew.values()) {
    const arrow = shapes[newId]
    if (!isTreeArrow(arrow)) continue
    const childId = oldToNew.get(arrow.meta.mindEdge.childId)
    const child = useCanvasStore.getState().shapes[childId]
    if (!isMindNode(child)) { strays.push(newId); continue }
    lines.push({ id: newId, meta: { ...arrow.meta, mindEdge: { mapId: mm(child).mapId, childId } } })
  }
  if (lines.length) useCanvasStore.getState().updateShapes(lines)
  if (strays.length) useCanvasStore.getState().deleteShapes(strays)

  const newMapIds = [...freshMapIds.values()]
  for (const mapId of newMapIds) applyLayout(mapId)
  return newMapIds
}
