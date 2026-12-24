/** Spread 1000+ notes across many grid cells so viewport culling is measurable. */
export function buildStressShapes(count = 1000) {
  const shapes = []
  const cols = 40
  const gapX = 220
  const gapY = 180
  for (let i = 0; i < count; i++) {
    const col = i % cols
    const row = Math.floor(i / cols)
    const id = `stress-note-${i}`
    shapes.push({
      id,
      type: 'note',
      x: 40 + col * gapX,
      y: 60 + row * gapY,
      w: 180,
      h: 140,
      props: { content: `Note ${i + 1}`, color: 'yellow' },
    })
  }
  return shapes
}

export function applyStressFixtures(store, count = 1000) {
  const existing = Object.keys(store.shapes || {})
  if (existing.length && store.deleteShapes) store.deleteShapes(existing)
  for (const shape of buildStressShapes(count)) {
    store.addShape(shape)
  }
  store.setCamera?.({ x: 20, y: 20, z: 1 })
}
