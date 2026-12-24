/** Small readers an oracle uses, the way a model reads a tool result. */

export function sceneShapes(observeEntry) {
  return observeEntry?.result?.shapes || []
}

export function findByText(shapes, text) {
  const want = String(text).toLowerCase()
  return shapes.find(s => String(s.content ?? s.label ?? '').toLowerCase().includes(want)) || null
}

export function childrenOf(shapes, parentId) {
  return shapes.filter(s => s.parentId === parentId)
}

/** The live layout box that holds a text, i.e. the text's parent frame. */
export function boxOfText(shapes, text) {
  const leaf = findByText(shapes, text)
  return leaf ? shapes.find(s => s.id === leaf.parentId) || null : null
}

export function contentOf(board, id) {
  const shape = board[id]
  return String(shape?.props?.content ?? shape?.props?.label ?? '')
}

export function textIds(board, text, { exact = false } = {}) {
  const want = String(text).toLowerCase()
  const plain = id => contentOf(board, id).replace(/<[^>]+>/g, '').trim().toLowerCase()
  return Object.values(board)
    .filter(s => (exact ? plain(s.id) === want : plain(s.id).includes(want)))
    .map(s => s.id)
}

/** Is a inside b's rect (page coordinates)? */
export function inside(a, b, slack = 1) {
  return a && b
    && a.x >= b.x - slack && a.y >= b.y - slack
    && a.x + a.w <= b.x + b.w + slack && a.y + a.h <= b.y + b.h + slack
}
