/**
 * The check on composed layout pages: which list of changes calls for it, and
 * what is wrong with the pages on a board (pages on top of each other, parts
 * with no page, text boxes that do not fill their panel). The window runs it
 * for an open board and the runtime for a closed one. Board core: no React, no
 * store, no page.
 */
const LAYOUT_SOURCE_PREFIX = 'layout:'
const OVERLAP_FRAME_THRESHOLD = 0.85

function isLayoutShape(shape) {
  return String(shape?.meta?.source || '').startsWith(LAYOUT_SOURCE_PREFIX)
}

function area(shape) {
  return Math.max(1, Number(shape?.w ?? shape?.width ?? 0) * Number(shape?.h ?? shape?.height ?? 0))
}

function rect(shape) {
  return {
    x: Number(shape?.x || 0),
    y: Number(shape?.y || 0),
    w: Number(shape?.w ?? shape?.width ?? 0),
    h: Number(shape?.h ?? shape?.height ?? 0),
  }
}

function intersectionArea(a, b) {
  const ar = rect(a)
  const br = rect(b)
  const left = Math.max(ar.x, br.x)
  const top = Math.max(ar.y, br.y)
  const right = Math.min(ar.x + ar.w, br.x + br.w)
  const bottom = Math.min(ar.y + ar.h, br.y + br.h)
  return Math.max(0, right - left) * Math.max(0, bottom - top)
}

function overlapRatio(a, b) {
  return Number((intersectionArea(a, b) / Math.min(area(a), area(b))).toFixed(3))
}

function rectContains(container, item, tolerance = 2) {
  const c = rect(container)
  const i = rect(item)
  return (
    i.x >= c.x - tolerance &&
    i.y >= c.y - tolerance &&
    i.x + i.w <= c.x + c.w + tolerance &&
    i.y + i.h <= c.y + c.h + tolerance
  )
}

function textContent(shape) {
  const props = shape?.props || {}
  return String(props.content || props.htmlContent || props.text || props.label || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function issue(type, data) {
  return {
    type,
    severity: data.severity || 'warning',
    recommendations: data.recommendations || [],
    ...data,
  }
}

function containingSurface(shape, surfaces) {
  return surfaces
    .filter(surface => rectContains(surface, shape))
    .sort((a, b) => area(a) - area(b))[0] || null
}

function minHeightFillForRole(role) {
  if (role === 'body') return 0.55
  if (role === 'insight') return 0.42
  if (role === 'quote') return 0.34
  return null
}

/** True when a layout shape is a frame, by type or by role. */
function isFrameShape(shape) {
  return shape.type === 'frame' || shape.meta?.role === 'frame'
}

/**
 * Adds a finding for each pair of top-level pages that overlap almost fully.
 * Boxes inside a page (layout frames) sit on the page by design; only
 * top-level pages can be duplicates of each other.
 */
function addDuplicatePageFindings(frames, findings) {
  const pages = frames.filter(frame => !frame.parentId)
  for (let i = 0; i < pages.length; i += 1) {
    for (let j = i + 1; j < pages.length; j += 1) {
      const ratio = overlapRatio(pages[i], pages[j])
      if (ratio >= OVERLAP_FRAME_THRESHOLD) {
        findings.push(issue('duplicate-overlapping-frame', {
          severity: 'error',
          frameId: pages[i].id,
          otherFrameId: pages[j].id,
          overlapRatio: ratio,
          recommendations: ['replace-frame', 'remove-duplicate-frame'],
          message: `Layout frames "${pages[i].id}" and "${pages[j].id}" overlap by ${ratio}.`,
        }))
      }
    }
  }
}

/**
 * Adds a finding when a connector is bound to a shape that is gone.
 * A connector between parts or screens sits on the board, not in a frame:
 * that is where arrows live, not an orphan (A6-589).
 * It is broken only when an end it is bound to is gone.
 */
function addDanglingConnectorFinding(shape, liveIds, findings) {
  const ends = [shape.props?.startBinding?.shapeId, shape.props?.endBinding?.shapeId].filter(Boolean)
  const gone = ends.filter(id => !liveIds.has(id))
  if (gone.length) {
    findings.push(issue('dangling-layout-connector', {
      severity: 'warning',
      shapeId: shape.id,
      missingIds: gone,
      recommendations: ['replace-frame'],
      message: `Connector "${shape.id}" is bound to ${gone.map(id => `"${id}"`).join(', ')}, which is no longer on the board.`,
    }))
  }
}

/** Adds findings for dangling connectors and for children with no live layout frame. */
function addUnattachedShapeFindings(layoutShapes, frameIds, liveIds, findings) {
  for (const shape of layoutShapes) {
    if (isFrameShape(shape)) continue
    if (shape.type === 'arrow' || shape.type === 'line') {
      addDanglingConnectorFinding(shape, liveIds, findings)
      continue
    }
    if (!shape.parentId || !frameIds.has(shape.parentId)) {
      findings.push(issue('orphaned-layout-child', {
        severity: 'error',
        shapeId: shape.id,
        slotId: shape.meta?.slotId,
        recommendations: ['replace-frame'],
        message: `Layout child "${shape.id}" is not parented to a live layout frame.`,
      }))
    }
  }
}

/** Groups a frame's children by role (or type) and slot (or id). */
function groupChildrenBySlot(children) {
  const duplicateGroups = new Map()
  for (const child of children) {
    const key = `${child.meta?.role || child.type}:${child.meta?.slotId || child.id}`
    const group = duplicateGroups.get(key) || []
    group.push(child)
    duplicateGroups.set(key, group)
  }
  return duplicateGroups
}

/** Adds a finding for each slot of a frame that holds overlapping duplicates. */
function addDuplicateSlotFindings(frame, children, findings) {
  for (const [key, group] of groupChildrenBySlot(children).entries()) {
    if (group.length < 2) continue
    const overlapping = group.some((a, index) => group.slice(index + 1).some(b => overlapRatio(a, b) > 0.8))
    if (overlapping) {
      findings.push(issue('duplicate-layout-slot', {
        severity: 'error',
        frameId: frame.id,
        slotKey: key,
        shapeIds: group.map(shape => shape.id),
        recommendations: ['replace-frame'],
        message: `Layout frame "${frame.id}" has overlapping duplicate slot "${key}".`,
      }))
    }
  }
}

/** True when a child carries copy: it has a role that is not frame, surface or motif. */
function isContentShape(shape) {
  const role = shape.meta?.role
  return role && !['frame', 'surface', 'motif'].includes(role)
}

/** The finding for a slot that no layout surface contains. */
function slotOutsideSurfaceFinding(frame, contentShape) {
  return issue('slot-panel-divergence', {
    severity: 'warning',
    frameId: frame.id,
    shapeId: contentShape.id,
    slotId: contentShape.meta?.slotId,
    recommendations: ['replace-frame'],
    message: `Slot "${contentShape.meta?.slotId || contentShape.id}" is not contained by a layout surface.`,
  })
}

/** True when the fit data or the amount of copy says the text box should fill its panel. */
function shouldFillPanel(fit, text) {
  const fitSaysFilled = ['ideal', 'dense'].includes(fit.label) || Number(fit.fitRatio || 0) >= 0.7
  const hasMeaningfulCopy = text.length >= 80
  return fitSaysFilled || hasMeaningfulCopy
}

/** Adds a finding when a text box is outside every surface or is too short for its panel. */
function addSlotPanelFinding(frame, contentShape, surfaces, findings) {
  const role = contentShape.meta?.role
  const threshold = minHeightFillForRole(role)
  if (!threshold) return
  const surface = containingSurface(contentShape, surfaces)
  if (!surface) {
    findings.push(slotOutsideSurfaceFinding(frame, contentShape))
    return
  }

  const text = textContent(contentShape)
  const fit = contentShape.meta?.fit || {}
  const hRatio = Number((rect(contentShape).h / Math.max(1, rect(surface).h)).toFixed(3))
  if (shouldFillPanel(fit, text) && hRatio < threshold) {
    findings.push(issue('text-box-underfills-panel', {
      severity: 'warning',
      frameId: frame.id,
      shapeId: contentShape.id,
      slotId: contentShape.meta?.slotId,
      surfaceId: surface.id,
      heightFillRatio: hRatio,
      recommendations: ['resize-text-box', 'replace-frame'],
      message: `Slot "${contentShape.meta?.slotId || contentShape.id}" text box fills only ${hRatio} of its panel height.`,
    }))
  }
}

/** Adds the duplicate-slot and slot-panel findings for one frame. */
function addFrameFindings(frame, layoutShapes, findings) {
  const children = layoutShapes.filter(shape => shape.parentId === frame.id)
  const surfaces = children.filter(shape => shape.meta?.role === 'surface')
  addDuplicateSlotFindings(frame, children, findings)

  const contentShapes = children.filter(isContentShape)
  for (const contentShape of contentShapes) {
    addSlotPanelFinding(frame, contentShape, surfaces, findings)
  }
}

/** True when a step of a list draws or replaces part of a layout page, so the list's answer carries the check. */
export function isLayoutBatchOperation(op) {
  const config = op?.params?.config || op?.params || {}
  return String(config?.meta?.source || '').startsWith(LAYOUT_SOURCE_PREFIX)
    || op?.params?.params?.reason === 'replace-layout-template'
}

export function verifyLayoutArtifactIntegrity({ shapes = [] } = {}) {
  const layoutShapes = shapes.filter(isLayoutShape)
  const frames = layoutShapes.filter(isFrameShape)
  const frameIds = new Set(frames.map(frame => frame.id))
  const liveIds = new Set(shapes.map(shape => shape?.id))
  const findings = []

  addDuplicatePageFindings(frames, findings)
  addUnattachedShapeFindings(layoutShapes, frameIds, liveIds, findings)
  for (const frame of frames) {
    addFrameFindings(frame, layoutShapes, findings)
  }

  return {
    ok: findings.length === 0,
    checked: {
      layoutShapeCount: layoutShapes.length,
      frameCount: frames.length,
    },
    findings,
    recommendations: [...new Set(findings.flatMap(finding => finding.recommendations || []))],
  }
}
