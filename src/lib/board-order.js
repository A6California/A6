// Newest board on top. Boards made before creation times were recorded have
// none, so they keep their existing order below the dated ones.
export function newestFirst(boards) {
  return boards
    .map((board, index) => ({ board, index }))
    .sort((a, b) => {
      const ta = Number.isFinite(a.board.createdAt) ? a.board.createdAt : -Infinity
      const tb = Number.isFinite(b.board.createdAt) ? b.board.createdAt : -Infinity
      return tb - ta || a.index - b.index
    })
    .map(({ board }) => board)
}
