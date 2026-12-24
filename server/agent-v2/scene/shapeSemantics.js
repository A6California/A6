/**
 * Shape Semantics Registry
 *
 * Per-type semantic descriptions for the native canvas shape library.
 * Each entry is the single source of truth for what a shape type IS —
 * role, affordances, typical use, how it relates to other types.
 *
 * These descriptions are merged into the scene graph so the model
 * understands shapes structurally, not just from opaque type strings.
 */

const SHAPE_SEMANTICS = {
  note: {
    role: 'idea-container',
    description: 'A colored card for capturing a single idea, thought, or piece of information. The primary unit of canvas content. variant "sticky" is a square note; the default variant is a wider card. props.shadow is the drop shadow (on unless false).',
    affordances: ['editable-text', 'colorable', 'movable', 'groupable'],
    typicalUse: 'Brainstorming, organizing thoughts, capturing meeting notes, task cards',
    relatesTo: {
      arrow: 'Notes are commonly connected by arrows to show relationships or flow.',
      frame: 'Notes are often grouped inside frames for thematic clustering.',
    },
    keyProps: ['content', 'color', 'variant', 'fontFamily', 'shadow', 'textAlign', 'verticalAlign'],
  },

  text: {
    role: 'label',
    description: 'A free-floating text element without card chrome. Used for headings, labels, annotations, and lightweight text.',
    affordances: ['editable-text', 'stylable-font', 'movable'],
    typicalUse: 'Section headings, axis labels, annotations on diagrams, titles',
    relatesTo: {
      note: 'Text is lighter than a note — no background card. Use text for labels, notes for content.',
    },
    keyProps: ['content', 'fontSize', 'color', 'fontFamily', 'fontWeight', 'textAlign'],
  },

  document: {
    role: 'long-form-content',
    description: 'A rich text document with title, body, and auto-extracted tags. Supports full formatting. The largest text container. props.shadow is the drop shadow (on unless false).',
    affordances: ['rich-text-editing', 'titled', 'taggable', 'scrollable', 'movable'],
    typicalUse: 'Writing drafts, meeting notes, research summaries, reference documents',
    relatesTo: {
      note: 'Documents hold long-form content; notes hold single ideas. Documents have titles and rich formatting.',
    },
    keyProps: ['title', 'content', 'tags', 'shadow', 'background'],
  },

  primitive: {
    role: 'geometric-shape',
    description: 'A vector shape (rectangle, pill/lozenge, icon, squircle, ellipse, triangle, diamond, hexagon, star, etc). A pill is a capsule: either a horizontal or vertical rectangle with perfectly rounded ends. An icon is a single-color Lucide stamp (props.icon, e.g. "lightbulb"). A squircle is a continuous-curvature rounded square — the right choice for tiles, chips and category swatches. Supports a centered **label** rendered inside the shape (e.g. "A", "B", "Step 1") — use props.label, NOT a separate text shape. The label sizes itself to the box, so a short phrase is fine.',
    affordances: ['resizable', 'colorable', 'strokeable', 'movable', 'labelable'],
    typicalUse: 'Diagram nodes, flowchart steps, lettered circles, visual hierarchy, decoration',
    relatesTo: {
      arrow: 'Primitives are connected by arrows in diagrams and flowcharts.',
      frame: 'Primitives can be grouped in frames.',
      text: 'Do NOT create a separate text shape to label a primitive — set props.label on the primitive instead.',
    },
    keyProps: ['geo', 'fill', 'stroke', 'strokeWidth', 'label', 'icon', 'opacity', 'dash'],
  },

  image: {
    role: 'visual-media',
    description: 'A raster image from URL or upload. You can see its position, dimensions, alt text, orientation, and—when available—a visualSummary field with an auto-generated one-sentence description of the image content. When visualSummary is present, use it to describe what the image shows. When absent, be honest that you cannot determine the visual content from metadata alone.',
    affordances: ['resizable', 'croppable-via-fit', 'movable'],
    typicalUse: 'Reference images, screenshots, generated artwork, mood boards',
    relatesTo: {
      frame: 'Images are often placed in frames alongside notes for context.',
    },
    keyProps: ['src', 'fit', 'alt', 'dimensions', 'orientation', 'visualSummary', 'matteFrame', 'hairlineBorder', 'rotation'],
  },

  arrow: {
    role: 'connector',
    description: 'A connector between two shapes. Routing modes (toolbar labels): curved = smooth S-curve (default), elbow = orthogonal flowchart, direct = straight line (optional bend for slight arc only).',
    affordances: ['bindable-to-shapes', 'labelable', 'bendable', 'stylable'],
    typicalUse: 'Connecting ideas, showing flow in diagrams, indicating relationships between notes',
    relatesTo: {
      note: 'Arrows commonly connect notes to show idea relationships.',
      primitive: 'Arrows connect primitives in flowcharts and diagrams.',
      mindnode: 'In a Flow mind map every line is an arrow. One tagged meta.mindEdge draws a main-path (parent to child) line and follows the tree: label or restyle it freely, but change structure with mind_map, not by moving or deleting it.',
    },
    keyProps: ['startBinding', 'endBinding', 'label', 'color', 'arrowheadStart', 'arrowheadEnd', 'bend', 'dash', 'routing', 'elbowAxis'],
  },

  line: {
    role: 'path',
    description: 'A multi-point vector path (polyline or smooth cubic spline). Used for curves, underlines, and decorative paths — not semantic connectors.',
    affordances: ['multi-point', 'spline', 'stylable'],
    typicalUse: 'S-curves, annotation underlines, freeform diagram paths, Em-drawn splines',
    relatesTo: {
      arrow: 'Use arrow for shape-to-shape connections; use line for freeform paths.',
      draw: 'Draw is freehand ink; line is structured multi-point geometry.',
    },
    keyProps: ['points', 'spline', 'color', 'dash', 'strokeWidth'],
  },

  draw: {
    role: 'ink',
    description: 'Freehand pen or highlighter stroke with pressure-simulated width. Not a structured connector.',
    affordances: ['freehand', 'pressure', 'erasable'],
    typicalUse: 'Sketching, circling, highlighting, informal markup',
    keyProps: ['points', 'tool', 'color', 'size', 'opacity'],
  },

  frame: {
    role: 'container',
    description: 'A labeled container that groups other shapes. Children are nested inside and move with the frame.',
    affordances: ['labelable', 'groups-children', 'resizable', 'movable'],
    typicalUse: 'Grouping related notes by theme, creating sections, organizing canvas regions',
    relatesTo: {
      note: 'Frames contain notes for thematic clustering.',
      primitive: 'Frames can contain any shape type.',
    },
    keyProps: ['label', 'background'],
  },

  portal: {
    role: 'navigation-link',
    description: 'A clickable link to another canvas, project, or URL. Cross-canvas navigation without leaving the spatial context.',
    affordances: ['clickable', 'navigable', 'movable'],
    typicalUse: 'Linking to related project canvases, daily canvases, or external resources',
    relatesTo: {
      document: 'Portals link out; documents hold content in-place.',
    },
    keyProps: ['label', 'href', 'type'],
  },

  computed: {
    role: 'durable-source-output',
    description: 'A computed object: inspectable source plus a pinned renderer and last-known-good output. The first proof renderer is Mermaid; other renderers can use the same fields. Do not treat this as a Mermaid tool. Failed renders keep the last good picture.',
    affordances: ['editable-source', 'explicit-render', 'last-known-good', 'movable'],
    typicalUse: 'Leave a generated picture that a later session can find, revise, and re-render without reconstructing it from chat',
    relatesTo: {
      note: 'A note holds a thought. A computed object holds source that can regenerate a picture.',
      image: 'An image is pixels only. A computed object keeps the source that made the picture.',
    },
    keyProps: ['renderer', 'rendererVersion', 'source', 'lastGoodOutput', 'renderError'],
  },

  mindnode: {
    role: 'mind-map-node',
    description: 'A node in a mind-map tree. The label is plain text in props.content; tree structure (mapId, parentNodeId) is included in the scene — parentNodeId links a node to its parent, mapRoot marks the root. Nodes are laid out automatically; do not move them manually. author "muse" marks a node Em made (settled on arrival, like nodes the human made); ghost marks an unaccepted Em suggestion the human can accept (Tab) or dismiss (Esc). Nodes support a custom background fill (props.fill, hex like "#fef9c3") — prefer soft tints so the label stays readable; "none" clears back to the default white.',
    affordances: ['editable-text', 'collapsible', 'auto-laid-out', 'colorable'],
    typicalUse: 'Ideation trees, topic breakdowns, structured brainstorming around a root theme; color-coding nodes to mark categories (focus areas, delegation, status)',
    relatesTo: {
      note: 'Mind-map nodes are structured (parent/child); notes are free-floating. Do not mix the two for one map.',
    },
    keyProps: ['content', 'mapId', 'parentNodeId', 'collapsed', 'fill'],
  },
}

/**
 * Get semantic description for a shape type.
 * Returns null for unknown types (graceful degradation).
 */
export function getShapeSemantics(type) {
  return SHAPE_SEMANTICS[type] || null
}

/**
 * Full type catalog — sent once per request as context.
 * Compact: ~800 tokens for all 8 types.
 */
export function getTypeCatalog() {
  return Object.entries(SHAPE_SEMANTICS).map(([type, sem]) => ({
    type,
    role: sem.role,
    description: sem.description,
    keyProps: sem.keyProps,
  }))
}

/**
 * Enrich a shape instance with its type's semantic summary.
 * Returns a shallow copy with _semantic field added.
 */
export function enrichShapeWithSemantics(shape) {
  const sem = SHAPE_SEMANTICS[shape.type]
  if (!sem) return shape
  return {
    ...shape,
    _semantic: { role: sem.role, description: sem.description },
  }
}

export { SHAPE_SEMANTICS }
