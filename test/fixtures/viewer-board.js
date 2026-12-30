/**
 * A board document as the vault stores it, with every kind of item on it, for
 * the read-only viewer's proof (test/viewer-read-only.test.js and
 * scripts/viewer-shot.mjs). Two pages; one image keeps its vault address.
 */
const PIXELS = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><rect width="240" height="160" fill="#7BB3D6"/><circle cx="120" cy="80" r="48" fill="#F5CA49"/></svg>',
)
const DIAGRAM = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 120" width="300" height="120"><rect x="10" y="35" width="110" height="50" rx="8" fill="#fff" stroke="#2A2929"/><text x="65" y="65" text-anchor="middle" font-family="Inter, sans-serif" font-size="14">Backup</text><rect x="180" y="35" width="110" height="50" rx="8" fill="#fff" stroke="#2A2929"/><text x="235" y="65" text-anchor="middle" font-family="Inter, sans-serif" font-size="14">Viewer</text><path d="M120 60H176" stroke="#2A2929" fill="none"/><path d="M170 55l8 5-8 5z" fill="#2A2929"/></svg>'

export const VAULT_IMAGE_SRC = 'a6-asset://3f8a1c5d9e7b2a4c6d8e0f1a3b5c7d9e1f2a4b6c8d0e2f4a6b8c0d2e4f6a8b0c.png'
export const VIEWER_PIXELS = PIXELS

const PAGE_1 = 'page-1'
const PAGE_2 = 'page-two'
const mind = (parentId, order) => ({
  mindmap: { mapId: 'map-1', parentId, order, pinned: false, author: 'human', ghost: false, collapsed: false, createdAt: 1, updatedAt: 1 },
})

const SHAPES = [
  { id: 'frame-1', type: 'frame', x: 40, y: 80, w: 520, h: 340, props: { label: 'Section A', background: '#ffffff' } },
  { id: 'note-1', type: 'note', x: 70, y: 130, w: 200, h: 160, parentId: 'frame-1', props: { content: 'Yellow note\nkept as written', color: 'yellow' } },
  { id: 'note-2', type: 'note', x: 320, y: 130, w: 200, h: 200, parentId: 'frame-1', props: { content: 'A sticky', color: 'blue', variant: 'sticky', fontFamily: 'serif', textAlign: 'center', fontSize: 32 } },
  { id: 'arrow-1', type: 'arrow', x: 70, y: 130, w: 450, h: 200, parentId: 'frame-1', props: { startX: 0, startY: 0, endX: 1, endY: 1, startBinding: { shapeId: 'note-1' }, endBinding: { shapeId: 'note-2' }, color: '#2A2929', strokeWidth: 1.5, arrowheadStart: 'none', arrowheadEnd: 'arrow', bend: 0 } },
  { id: 'text-1', type: 'text', x: 600, y: 80, w: 320, h: 60, props: { content: 'Every kind of item', fontSize: 28, color: 'rgba(0,0,0,0.85)' } },
  { id: 'prim-1', type: 'primitive', x: 600, y: 170, w: 140, h: 90, props: { geo: 'rectangle', fill: '#7BB3D6', stroke: 'rgba(0,0,0,0.15)', strokeWidth: 1.5, borderRadius: 12, label: 'Box' } },
  { id: 'prim-2', type: 'primitive', x: 770, y: 170, w: 110, h: 90, props: { geo: 'ellipse', fill: '#F5CA49', stroke: 'rgba(0,0,0,0.15)', strokeWidth: 1.5 } },
  { id: 'line-1', type: 'line', x: 600, y: 290, w: 280, h: 8, props: { points: [{ x: 0, y: 4 }, { x: 280, y: 4 }], spline: 'line', color: '#E61414', strokeWidth: 2 } },
  { id: 'draw-1', type: 'draw', x: 600, y: 320, w: 280, h: 80, props: { tool: 'draw', color: '#1a1a1a', size: 4, opacity: 0.88, points: [{ x: 4, y: 60 }, { x: 60, y: 10 }, { x: 120, y: 64 }, { x: 190, y: 14 }, { x: 274, y: 58 }] } },
  { id: 'image-1', type: 'image', x: 40, y: 460, w: 240, h: 160, props: { src: PIXELS, alt: 'A drawn picture' } },
  { id: 'image-2', type: 'image', x: 300, y: 460, w: 240, h: 160, props: { src: VAULT_IMAGE_SRC, alt: 'A picture kept in the vault' } },
  { id: 'portal-1', type: 'portal', x: 600, y: 440, w: 220, h: 72, props: { label: 'Sprint board', href: '/project/sprint', type: 'project' } },
  { id: 'computed-1', type: 'computed', x: 600, y: 540, w: 320, h: 140, props: { renderer: 'svg', source: DIAGRAM, sourceRevision: 1, renderedRevision: 1, lastGoodOutput: DIAGRAM, rendererTheme: 'a6' } },
  { id: 'doc-1', type: 'document', x: 960, y: 110, w: 420, h: 420, props: { title: 'Meeting notes', content: '<h2>Planning</h2><p>Topics for today, with a <a href="https://example.com/spec">link</a>.</p><ul><li><p>Review progress</p></li><li><p>Pick owners</p></li></ul><ul data-type="taskList"><li data-type="taskItem" data-checked="true"><label><input type="checkbox" checked /><span></span></label><div><p>Send the summary</p></div></li></ul>', tags: ['Q1'] } },
  { id: 'mind-root', type: 'mindnode', x: 960, y: 580, w: 150, h: 44, props: { content: 'Central idea' }, meta: mind(null, 0) },
  { id: 'mind-a', type: 'mindnode', x: 1180, y: 550, w: 130, h: 40, props: { content: 'First branch' }, meta: mind('mind-root', 0) },
  { id: 'mind-b', type: 'mindnode', x: 1180, y: 620, w: 150, h: 40, props: { content: 'Second branch' }, meta: mind('mind-root', 1) },
]

const PAGE_2_SHAPES = [
  { id: 'p2-note', type: 'note', x: 120, y: 120, w: 240, h: 180, props: { content: 'Only on page two', color: 'green' } },
  { id: 'p2-text', type: 'text', x: 400, y: 140, w: 300, h: 50, props: { content: 'Second page', fontSize: 28, color: 'rgba(0,0,0,0.85)' } },
]

function stored(list, pageId, from) {
  return list.map((shape, i) => [shape.id, { rotation: 0, locked: false, parentId: null, meta: {}, ...structuredClone(shape), pageId, zIndex: from + i }])
}

/** Every item type the canvas draws, as `data-type` on a card (arrows and lines draw as SVG). */
export const VIEWER_CARD_TYPES = ['note', 'text', 'image', 'primitive', 'frame', 'document', 'portal', 'mindnode', 'computed', 'draw']

export function viewerBoardDocument() {
  return {
    version: 2,
    shapes: Object.fromEntries([...stored(SHAPES, PAGE_1, 1), ...stored(PAGE_2_SHAPES, PAGE_2, 100)]),
    pages: {
      [PAGE_1]: { id: PAGE_1, name: 'Idea', index: 0 },
      [PAGE_2]: { id: PAGE_2, name: 'Second', index: 1 },
    },
    currentPageId: PAGE_1,
  }
}
