/** Shared 12×12 / 480px grid. Origin-aligned. Humans and Em share addresses like E-6. */

export const GRID_CELL = 480
export const GRID_COLS = 12
export const GRID_ROWS = 12

const ADDRESS = /^([A-La-l])-(\d{1,2})$/

export function parseGridRef(value) {
  if (typeof value !== 'string') return null
  const match = value.trim().match(ADDRESS)
  if (!match) return null
  const col = match[1].toUpperCase().charCodeAt(0) - 65
  const row = Number(match[2]) - 1
  if (col < 0 || col >= GRID_COLS || row < 0 || row >= GRID_ROWS) return null
  return { col, row, address: `${match[1].toUpperCase()}-${row + 1}` }
}

export function gridRefToPixels(value) {
  const parsed = parseGridRef(value)
  if (!parsed) return null
  return { x: parsed.col * GRID_CELL, y: parsed.row * GRID_CELL }
}

export function pixelsToGridRef(x, y) {
  const col = Math.max(0, Math.min(GRID_COLS - 1, Math.floor(Number(x) / GRID_CELL)))
  const row = Math.max(0, Math.min(GRID_ROWS - 1, Math.floor(Number(y) / GRID_CELL)))
  return `${String.fromCharCode(65 + col)}-${row + 1}`
}

export function gridCellCenter(value) {
  const origin = gridRefToPixels(value)
  if (!origin) return null
  return { x: origin.x + GRID_CELL / 2, y: origin.y + GRID_CELL / 2 }
}
