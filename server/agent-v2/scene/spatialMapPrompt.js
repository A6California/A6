/**
 * Spatial map prompt — always-on scaffolding the model interprets.
 *
 * Turns the deterministic spatialGraph (clusters, alignment, color, reading order)
 * into Tier-0 prompt lines and nudges the model to read the *arc* and to make its
 * read VISIBLE via navigate_canvas(highlight_group, …). Layout is a hypothesis, not
 * a verdict — humans are messy and shift intent mid-stream, so Em should name
 * ambiguity and ask rather than assert a tidy story.
 *
 * Pure + side-effect free so it's unit-testable: buildSpatialMapLines() returns the
 * lines; appendSpatialMap() pushes them onto an existing prompt parts array.
 */

export function buildSpatialMapLines(spatial) {
  if (!spatial) return []
  const { clusters, alignments, colorGroups, readingOrder, densityGradient } = spatial
  const lines = ['', '### Spatial map (how the canvas is arranged — interpret, don\'t assert)']
  lines.push('Layout encodes meaning: proximity = correlated group, alignment = related/sequenced, color = cross-cutting theme. Position defines the group; color is a softer, cross-cutting hint.')

  if (clusters?.length) {
    lines.push('**Clusters (proximity groups):**')
    for (const c of clusters) {
      const bits = [`\`${c.id}\`: ${c.memberCount} items`]
      if (c.dominantColor) bits.push(`mostly ${c.dominantColor}`)
      bits.push(`cohesion=${c.cohesion}`)
      bits.push(`members: ${c.memberIds.join(', ')}`)
      lines.push(`- ${bits.join(' · ')}`)
    }
    lines.push('When you reference a cluster in words, also call navigate_canvas(highlight_group, shapeIds=[…], label="your read") so the user can SEE the group you mean and confirm or correct it. Make your interpretation visible, not just stated.')
  }
  if (alignments?.length) {
    lines.push('**Alignments (rows/columns — ordered):**')
    for (const a of alignments) {
      lines.push(`- \`${a.id}\` (${a.axis}, regularity=${a.regularity}): ${a.memberIds.join(' → ')}`)
    }
  }
  if (colorGroups?.length) {
    lines.push('**Color themes:**')
    for (const g of colorGroups) {
      const span = g.spansClusters ? ' (spans clusters — a cross-cutting theme)' : ''
      lines.push(`- ${g.color}: ${g.memberCount} items${span}`)
    }
  }
  if (readingOrder?.length > 1) {
    lines.push(`**Reading order (left→right, top→bottom):** ${readingOrder.join(' → ')}${densityGradient ? ` · density ${densityGradient}` : ''}`)
    lines.push('Layout often encodes a thinking arc (e.g. foundation → synthesis → application → reflection). Offer the arc you read as a hypothesis and ask if it matches their intent.')
  }
  return lines
}

export function appendSpatialMap(parts, spatial) {
  const lines = buildSpatialMapLines(spatial)
  for (const line of lines) parts.push(line)
}
