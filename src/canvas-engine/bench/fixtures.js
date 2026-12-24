/**
 * Canvas Bench Fixtures
 *
 * Shared fixture shapes used by both bench pages (native + tldraw reference).
 * Designed to showcase every shape type and UX state clearly.
 */

export const BENCH_FIXTURES = [
  // ── Frame (background container) ─────────────────────────────────────────
  {
    id: 'bench-frame-1',
    type: 'frame',
    x: 40, y: 60,
    w: 480, h: 320,
    props: { label: 'Section A', background: '#ffffff' },
    meta: { zIndexHint: 'background' },
  },

  // ── Notes (inside frame — parentId assigned) ──────────────────────────────
  {
    id: 'bench-note-yellow',
    type: 'note',
    x: 60, y: 100,
    w: 200, h: 160,
    parentId: 'bench-frame-1',
    props: { content: 'Yellow note\nDouble-click to edit', color: 'yellow' },
  },
  {
    id: 'bench-note-blue',
    type: 'note',
    x: 280, y: 100,
    w: 200, h: 160,
    parentId: 'bench-frame-1',
    props: { content: 'Blue note\nFor contrast', color: 'blue' },
  },
  {
    id: 'bench-note-orange',
    type: 'note',
    x: 60, y: 280,
    w: 200, h: 120,
    parentId: 'bench-frame-1',
    props: { content: 'Orange', color: 'orange' },
  },
  {
    id: 'bench-note-green',
    type: 'note',
    x: 280, y: 280,
    w: 200, h: 120,
    parentId: 'bench-frame-1',
    props: { content: 'Green', color: 'green' },
  },

  // ── Sticky note (for export fidelity testing) ───────────────────────────
  {
    id: 'bench-sticky-1',
    type: 'note',
    x: 40, y: 440,
    w: 200, h: 200,
    props: { content: 'hello\nworld,\nthis is me', color: 'yellow', variant: 'sticky', fontFamily: 'serif', textAlign: 'center', fontSize: 36 },
  },

  // ── Text shape ────────────────────────────────────────────────────────────
  {
    id: 'bench-text-1',
    type: 'text',
    x: 560, y: 80,
    w: 260, h: 60,
    props: { content: 'A6 Canvas Engine', fontSize: 22, color: 'rgba(0,0,0,0.85)' },
  },
  {
    id: 'bench-text-2',
    type: 'text',
    x: 560, y: 150,
    w: 260, h: 40,
    props: { content: 'UX Parity Bench', fontSize: 14, color: 'rgba(0,0,0,0.45)' },
  },

  // ── Primitive shapes ──────────────────────────────────────────────────────
  {
    id: 'bench-rect-1',
    type: 'primitive',
    x: 560, y: 220,
    w: 120, h: 80,
    props: { geo: 'rectangle', fill: '#7BB3D6', stroke: 'rgba(0,0,0,0.15)', strokeWidth: 1.5, borderRadius: 0 },
  },
  {
    id: 'bench-ellipse-1',
    type: 'primitive',
    x: 700, y: 220,
    w: 100, h: 80,
    props: { geo: 'ellipse', fill: '#F5CA49', stroke: 'rgba(0,0,0,0.15)', strokeWidth: 1.5 },
  },
  {
    id: 'bench-diamond-1',
    type: 'primitive',
    x: 560, y: 320,
    w: 100, h: 80,
    props: { geo: 'diamond', fill: '#8ECFA0', stroke: 'rgba(0,0,0,0.15)', strokeWidth: 1.5 },
  },
  {
    id: 'bench-rounded-1',
    type: 'primitive',
    x: 680, y: 320,
    w: 120, h: 80,
    props: { geo: 'rectangle', fill: '#CEBFE8', stroke: 'rgba(0,0,0,0.15)', strokeWidth: 1.5, borderRadius: 12 },
  },

  // ── Arrow ─────────────────────────────────────────────────────────────────
  {
    id: 'bench-arrow-1',
    type: 'arrow',
    x: 250, y: 190,
    w: 20, h: 20,
    parentId: 'bench-frame-1',
    props: {
      startX: 0, startY: 0,
      endX: 60, endY: 0,
      color: '#2A2929',
      strokeWidth: 1.5,
      arrowheadStart: 'none',
      arrowheadEnd: 'arrow',
    },
  },

  // ── Connected arrow (bound to the two notes inside Section A) ─────────────
  {
    id: 'bench-arrow-connected',
    type: 'arrow',
    x: 60, y: 100,
    w: 420, h: 160,
    parentId: 'bench-frame-1',
    props: {
      startX: 0, startY: 0,
      endX: 1, endY: 1,
      startBinding: { shapeId: 'bench-note-yellow' },
      endBinding: { shapeId: 'bench-note-blue' },
      color: 'rgba(25, 113, 194, 0.7)',
      strokeWidth: 1.5,
      arrowheadStart: 'none',
      arrowheadEnd: 'arrow',
      bend: 0,
    },
  },

  // ── Overlapping shapes (for z-order testing) ──────────────────────────────
  {
    id: 'bench-overlap-back',
    type: 'primitive',
    x: 560, y: 430,
    w: 140, h: 100,
    props: { geo: 'rectangle', fill: '#F5CA49', stroke: 'none', strokeWidth: 0, borderRadius: 0 },
  },
  {
    id: 'bench-overlap-front',
    type: 'primitive',
    x: 610, y: 460,
    w: 140, h: 100,
    props: { geo: 'rectangle', fill: '#DF5003', stroke: 'none', strokeWidth: 0, borderRadius: 8 },
  },

  // ── Document shape (rich text) ───────────────────────────────────────────
  {
    id: 'bench-document-1',
    type: 'document',
    x: 840, y: 60,
    w: 420, h: 520,
    props: {
      title: 'Meeting Notes',
      content: '<h2>Q1 Planning</h2><p>Key topics for today\'s session:</p><ul><li><p>Review OKR progress</p></li><li><p>Discuss roadmap priorities</p></li><li><p>Assign owners for #Q1 initiatives</p></li></ul><p>Action items:</p><ul data-type="taskList"><li data-type="taskItem" data-checked="false"><label><input type="checkbox" /><span></span></label><div><p>Update the product spec</p></div></li><li data-type="taskItem" data-checked="true"><label><input type="checkbox" checked /><span></span></label><div><p>Send out meeting summary</p></div></li></ul><blockquote><p>Move fast, but build things that last.</p></blockquote>',
      tags: ['Q1'],
    },
  },

  // ── Second frame (z-order test, no children initially) ───────────────────
  {
    id: 'bench-frame-2',
    type: 'frame',
    x: 560, y: 400,
    w: 260, h: 180,
    props: { label: 'Z-order test', background: 'rgba(245,149,107,0.06)' },
    meta: { zIndexHint: 'background' },
  },
]

/**
 * Apply fixtures to the native canvas store.
 * Call this from useEffect in CanvasBenchPage.
 */
export function applyFixtures(store) {
  // Clear any existing shapes first
  const existing = Object.keys(store.shapes)
  if (existing.length > 0) {
    store.deleteShapes(existing)
  }
  // Add fixtures in order
  for (const shape of BENCH_FIXTURES) {
    store.addShape(shape)
  }
  // Reset camera to show everything
  store.setCamera({ x: 20, y: 20, z: 1 })
}
