/**
 * Mind-map D2 text in the window: the reading and writing of D2 text in
 * d2Core.js, plus the import that makes a new map on the live board.
 */
import { AUTHOR_HUMAN, createMap, createNode } from './graph'
import { applyLayout } from './layout'
import { parseD2 } from './d2Core.js'

export * from './d2Core.js'

/**
 * Import D2 text, creating a new map in the store. Returns the new ids.
 * (Merge-into-existing is a later extension; v1 creates.)
 * @returns {{ mapId: string, rootId: string } | null}
 */
export function importD2(text, opts = {}) {
  const parsed = parseD2(text)
  if (!parsed.length) return null
  const author = opts.author ?? AUTHOR_HUMAN
  const first = parsed[0]
  const { mapId, rootId } = createMap({
    label: first.label,
    x: opts.x ?? 0,
    y: opts.y ?? 0,
    author,
  })

  const addChildren = (parentId, kids) => {
    for (const k of kids) {
      const id = createNode({ mapId, parentId, label: k.label, author })
      addChildren(id, k.children)
    }
  }
  addChildren(rootId, first.children)

  // Additional top-level declarations become extra roots of the same map.
  for (let i = 1; i < parsed.length; i++) {
    const r = parsed[i]
    const id = createNode({ mapId, parentId: null, label: r.label, author })
    addChildren(id, r.children)
  }

  applyLayout(mapId)
  return { mapId, rootId }
}
