/**
 * Connector routing normalization — shared by native canvas, Em tools, and executors.
 * @typedef {'direct' | 'curved' | 'elbow'} ConnectorRouting
 */

/** Default matches arrow tool + store (`routing: 'curved'`). */
export const CONNECTOR_ROUTING_DEFAULT = 'curved'

/**
 * LLMs often set bend≈0.4 when they mean toolbar "Curved" (S-curve), not direct+bend arc.
 * @param {{ routing?: string, bend?: number }} args
 * @returns {{ routing: ConnectorRouting, bend: number }}
 */
export function normalizeConnectorRouting({ routing, bend } = {}) {
  const r = typeof routing === 'string' ? routing.toLowerCase() : ''
  if (r === 'curved' || r === 'elbow') {
    return { routing: r, bend: 0 }
  }
  if (r === 'direct') {
    return { routing: 'direct', bend: bend ?? 0 }
  }
  if (bend != null && Math.abs(bend) >= 0.005) {
    return { routing: 'curved', bend: 0 }
  }
  return { routing: CONNECTOR_ROUTING_DEFAULT, bend: 0 }
}
