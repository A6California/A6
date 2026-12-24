/**
 * navigate_canvas — Camera control, selection, and guided tours.
 *
 * Covers everything about "what the user sees and focuses on":
 * - Zoom / pan / center (camera)
 * - Select / deselect items (focus)
 * - Narrated tours across the board (presentation)
 */

export const schema = {
  type: 'function',
  function: {
    name: 'navigate_canvas',
    description: `Control what the user sees and what's selected.

Camera: zoom_to_fit (show all), zoom_to_selection, focus_on_shape (frame one item — or pass shapeIds to frame a whole group/cluster so it fills the view), center_on_point, zoom_in, zoom_out, zoom_to_bounds (specific area), zoom_to_region (a fixed screen area like "top-left" — always include the region name).
To zoom into a cluster or region you're discussing, pass that group's shapeIds to focus_on_shape — it reliably frames exactly those items. Don't use zoom_to_region for that; it only knows fixed screen areas, not the user's groups.
Selection: select (highlight items by ID), select_by_text (find + select by content), clear_selection.
Highlight: highlight_group (draw a faint, temporary hull around a set of items so the user can SEE which group you mean). Use this when you reference a spatial cluster/grouping the user made — it makes your reading of the layout visible and checkable. Pass an optional short label (e.g. "Risks?") to name your read of the group; the user can confirm or correct it.
Tour: narrate_shapes (guided walkthrough of canvas items with camera animation).`,
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'zoom_to_fit', 'zoom_to_selection', 'focus_on_shape', 'center_on_point',
            'zoom_in', 'zoom_out', 'zoom_to_bounds', 'zoom_to_region',
            'narrate_shapes', 'select', 'select_by_text', 'clear_selection',
            'highlight_group',
          ],
          description: 'The navigation action to perform.',
        },
        shapeId: {
          type: 'string',
          description: 'Single item id from scene graph (for focus_on_shape)',
        },
        shapeIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Array of item ids from scene graph (for select, narrate_shapes, highlight_group, and focus_on_shape when framing a whole group)',
        },
        label: {
          type: 'string',
          description: 'Optional short label naming your read of the group (for highlight_group), e.g. "Risks?" or "Foundation".',
        },
        tone: {
          type: 'string',
          enum: ['default', 'accent', 'warm', 'cool'],
          description: 'Optional hull color tone (for highlight_group).',
        },
        query: {
          type: 'string',
          description: 'Text search query (for select_by_text)',
        },
        x: { type: 'number', description: 'X coordinate (for center_on_point, zoom_to_bounds)' },
        y: { type: 'number', description: 'Y coordinate (for center_on_point, zoom_to_bounds)' },
        width: { type: 'number', description: 'Width (for zoom_to_bounds)' },
        height: { type: 'number', description: 'Height (for zoom_to_bounds)' },
        region: {
          type: 'string',
          enum: ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'center', 'top', 'bottom', 'left', 'right'],
          description: 'Named region (for zoom_to_region)',
        },
        holdMs: { type: 'number', description: 'Milliseconds to hold on each item (for narrate_shapes, default 2000)' },
        transitionMs: { type: 'number', description: 'Transition animation ms (for narrate_shapes, default 600)' },
      },
      required: ['action'],
    },
  },
}

export async function handler(args, ctx) {
  const { action, shapeId, shapeIds, query, x, y, width, height, region, holdMs, transitionMs, label, tone } = args

  switch (action) {
    // ── Camera ──
    case 'zoom_to_fit':
      await ctx.clientBridge.navigate('zoom_to_fit')
      return { navigated: 'zoom_to_fit' }

    case 'zoom_to_selection':
      await ctx.clientBridge.navigate('zoom_to_selection')
      return { navigated: 'zoom_to_selection' }

    case 'focus_on_shape': {
      // Accept one id or a whole group — framing a cluster by its members is the
      // reliable way to "zoom into the group we're discussing" (vs. fuzzy regions).
      const ids = (shapeIds?.length ? shapeIds : (shapeId ? [shapeId] : []))
        .filter(id => typeof id === 'string' && id)
      if (!ids.length) return { error: 'focus_on_shape requires shapeId or shapeIds' }
      await ctx.clientBridge.navigate('camera_focus_on_shape', { shape_id: ids[0], shape_ids: ids })
      return { navigated: 'focus_on_shape', count: ids.length }
    }

    case 'center_on_point':
      await ctx.clientBridge.navigate('camera_center_on_point', { x, y })
      return { navigated: 'center_on_point', x, y }

    case 'zoom_in':
      await ctx.clientBridge.navigate('camera_zoom_in')
      return { navigated: 'zoom_in' }

    case 'zoom_out':
      await ctx.clientBridge.navigate('camera_zoom_out')
      return { navigated: 'zoom_out' }

    case 'zoom_to_bounds':
      await ctx.clientBridge.navigate('camera_zoom_to_bounds', { x, y, width, height })
      return { navigated: 'zoom_to_bounds', bounds: { x, y, width, height } }

    case 'zoom_to_region':
      await ctx.clientBridge.navigate('camera_zoom_to_region', { region, x, y })
      return { navigated: 'zoom_to_region', region }

    case 'narrate_shapes':
      if (!shapeIds?.length) return { error: 'narrate_shapes requires shapeIds array' }
      await ctx.clientBridge.navigate('camera_narrate_shapes', {
        shape_ids: shapeIds,
        hold_ms: holdMs || 2000,
        transition_ms: transitionMs || 600,
      })
      return { navigated: 'narrate_shapes', count: shapeIds.length }

    // ── Selection ──
    case 'select':
      if (!shapeIds?.length) return { error: 'select requires shapeIds array' }
      await ctx.clientBridge.selectShapes(shapeIds)
      return { selected: shapeIds.length }

    case 'select_by_text':
      if (!query) return { error: 'select_by_text requires a query string' }
      await ctx.clientBridge.navigate('select_by_text', { query })
      return { selected_by: query }

    case 'clear_selection':
      await ctx.clientBridge.clearSelection()
      return { cleared: true }

    // ── Highlight ──
    case 'highlight_group': {
      if (!shapeIds?.length) return { error: 'highlight_group requires shapeIds array' }
      await ctx.clientBridge.navigate('highlight_group', { shape_ids: shapeIds, label, tone })
      return { highlighted: shapeIds.length, label: label || null }
    }

    default:
      return { error: `Unknown navigate action: ${action}` }
  }
}
