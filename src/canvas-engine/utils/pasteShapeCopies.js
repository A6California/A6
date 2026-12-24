/**
 * Add copies of shapes to the board as ONE undo step: paste, Cmd+D and the
 * context menu's Duplicate all come through here, so one Cmd+Z takes the
 * whole copy back and never reaches the edit made before it.
 *
 * Copies attach to the current page and stack on top (pageId / zIndex are
 * left for addShape). A parent copied along keeps its children; a child whose
 * parent stayed behind becomes top-level. Mind-map edges are remapped through
 * the same id mapping so pasted maps keep their tree.
 */
import { history, addShapeCommand } from '../core/history'
import { expandGroupSources, orderContainersFirst } from '../core/groups'
import { remapPastedMindNodes } from '../mindmap/paste'
import { withResolvedArrowBox } from './connectorGeometry'
import { copyData, rebind } from '../core/shapeCopy.js'
import { asPersonsCopy } from '../core/ownership.js'

function bindingIdOf(binding) {
  if (!binding) return null
  return typeof binding === 'string' ? binding : (binding.shapeId || binding.boundShapeId || null)
}

function remapArrowCopyData(data, oldToNew, liveShapes) {
  const props = data.props || {}
  if (props.startBinding) props.startBinding = rebind(props.startBinding, oldToNew)
  if (props.endBinding) props.endBinding = rebind(props.endBinding, oldToNew)
  if (props.start) props.start = rebind(props.start, oldToNew)
  if (props.end) props.end = rebind(props.end, oldToNew)
  const startId = bindingIdOf(props.startBinding || props.start)
  const endId = bindingIdOf(props.endBinding || props.end)
  const hasLiveEnd = (startId && liveShapes?.[startId]) || (endId && liveShapes?.[endId])
  return hasLiveEnd ? withResolvedArrowBox(data, liveShapes) : data
}

/**
 * @param {{ getState: () => any }} canvasStore the zustand store (useCanvasStore)
 * @param {object[]} sources shapes to copy
 * @param {{ dx?: number, dy?: number, label?: string }} [options]
 * @returns {{ newIds: string[], oldToNew: Map<string, string> }}
 */
export function pasteShapeCopies(canvasStore, sources, { dx = 0, dy = 0, label = 'Paste' } = {}) {
  const oldToNew = new Map()
  if (!sources?.length) return { newIds: [], oldToNew }
  const expanded = expandGroupSources(sources, canvasStore.getState().shapes)
  const ordered = orderContainersFirst(expanded)
  // A live view, so undo snapshots the copy as it is then (parent, mind-map
  // edges, remapped arrow bindings) and redo puts back exactly that.
  const live = {
    getState: () => canvasStore.getState(),
    addShape: (data) => canvasStore.getState().addShape(data),
    deleteShape: (id) => canvasStore.getState().deleteShape(id),
  }
  history.transact(label, () => {
    for (const source of ordered) {
      let data = asPersonsCopy(copyData(source, dx, dy))
      if (source.parentId && oldToNew.has(source.parentId)) {
        data.parentId = oldToNew.get(source.parentId)
      }
      if (source.type === 'arrow') {
        data = remapArrowCopyData(data, oldToNew, canvasStore.getState().shapes)
      }
      const cmd = addShapeCommand(live, data)
      history.execute(cmd)
      if (!cmd.id) continue
      oldToNew.set(source.id, cmd.id)
    }
    const store = canvasStore.getState()
    for (const source of ordered) {
      const newId = oldToNew.get(source.id)
      const newParentId = source.parentId ? oldToNew.get(source.parentId) : null
      if (newId && newParentId && store.shapes[newId]?.parentId !== newParentId) {
        store.updateShape(newId, { parentId: newParentId })
      }
    }
    remapPastedMindNodes(oldToNew)
  })
  const newIds = expanded.map((source) => oldToNew.get(source.id)).filter(Boolean)
  return { newIds, oldToNew }
}
