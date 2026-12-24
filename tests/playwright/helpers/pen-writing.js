/**
 * Pen handwriting made of `draw` shapes, one per pen stroke, for specs that
 * need writing a person can read when it is large enough. A small single-line
 * alphabet: baseline at y 18, small letters from y 8, tall ones from y 0.
 */
const LETTERS = {
  a: [8, [[7, 9], [4, 8], [1, 10], [0, 13], [1, 17], [4, 18], [7, 15], [7, 9], [7, 15], [8, 18]]],
  b: [8, [[0, 0], [0, 18], [0, 12], [3, 8], [6, 9], [7, 13], [6, 17], [3, 18], [0, 16]]],
  c: [7, [[6, 9], [4, 8], [1, 10], [0, 13], [1, 17], [4, 18], [6, 17]]],
  d: [8, [[7, 9], [4, 8], [1, 10], [0, 13], [1, 17], [4, 18], [7, 15], [7, 0], [7, 18]]],
  e: [7, [[0, 13], [6, 12], [5, 9], [3, 8], [1, 10], [0, 13], [1, 17], [4, 18], [6, 16]]],
  f: [6, [[6, 1], [4, 0], [2, 2], [2, 18]], [[0, 8], [5, 8]]],
  g: [8, [[7, 9], [4, 8], [1, 10], [0, 13], [1, 16], [4, 17], [7, 14], [7, 9], [7, 21], [5, 25], [1, 24]]],
  h: [8, [[0, 0], [0, 18], [0, 12], [3, 8], [6, 9], [7, 12], [7, 18]]],
  i: [3, [[1, 8], [1, 18]], [[1, 3], [1, 4]]],
  k: [7, [[0, 0], [0, 18]], [[6, 8], [0, 13], [6, 18]]],
  l: [3, [[1, 0], [1, 17], [2, 18]]],
  m: [12, [[0, 8], [0, 18], [0, 11], [3, 8], [5, 10], [5, 18], [5, 11], [8, 8], [11, 10], [11, 18]]],
  n: [8, [[0, 8], [0, 18], [0, 11], [3, 8], [6, 9], [7, 12], [7, 18]]],
  o: [8, [[4, 8], [1, 10], [0, 13], [1, 17], [4, 18], [7, 16], [8, 13], [7, 9], [4, 8]]],
  p: [8, [[0, 8], [0, 25], [0, 11], [3, 8], [6, 9], [7, 13], [6, 17], [3, 18], [0, 16]]],
  r: [6, [[0, 8], [0, 18], [0, 12], [2, 9], [5, 8]]],
  s: [6, [[5, 9], [3, 8], [0, 9], [1, 12], [4, 13], [5, 16], [3, 18], [0, 17]]],
  t: [6, [[2, 2], [2, 16], [4, 18], [5, 17]], [[0, 8], [5, 8]]],
  u: [8, [[0, 8], [0, 15], [2, 18], [5, 17], [7, 14], [7, 8], [7, 18]]],
  v: [7, [[0, 8], [3, 18], [6, 8]]],
  w: [11, [[0, 8], [2, 18], [5, 10], [8, 18], [10, 8]]],
  y: [8, [[0, 8], [3, 17]], [[7, 8], [3, 18], [1, 25]]],
}

/** One line of writing as `draw` shapes. `unit` is board px per alphabet step (small letters are 10 steps tall). */
function writeLine(text, { id, x, y, unit, size }) {
  const shapes = []
  let left = x
  for (const char of text) {
    const [advance, ...strokes] = LETTERS[char] || [6]
    for (const points of strokes) {
      const xs = points.map(([px]) => px * unit)
      const ys = points.map(([, py]) => py * unit)
      const at = { x: Math.min(...xs), y: Math.min(...ys) }
      shapes.push({
        id: `${id}-${shapes.length}`, type: 'draw', x: left + at.x, y: y + at.y,
        w: Math.max(1, Math.max(...xs) - at.x), h: Math.max(1, Math.max(...ys) - at.y),
        props: { tool: 'draw', color: '#1a1a1a', size, opacity: 1, points: points.map(([px, py]) => ({ x: px * unit - at.x, y: py * unit - at.y, z: 0.5 })) },
      })
    }
    left += (advance + 3) * unit
  }
  return shapes
}

/** Lines of writing under each other. */
export function penWriting(lines, { id = 'ink', x, y, unit = 1, size = 2, lineHeight = 40 }) {
  return lines.flatMap((line, i) => writeLine(line, { id: `${id}-${i}`, x, y: y + i * lineHeight, unit, size }))
}
