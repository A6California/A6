/**
 * Stands in for the canvas engine's Mermaid renderer in the viewer bundle
 * (vite.viewer.config.js). The viewer shows the drawing a diagram was saved
 * with; rendering one would load Mermaid from a CDN, and the viewer makes no
 * request of its own.
 */
export async function renderMermaidToSvg() {
  throw new Error('The board viewer does not render diagrams')
}
