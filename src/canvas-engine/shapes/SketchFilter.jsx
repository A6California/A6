/**
 * Hand-drawn line character for styles read as "sketchy".
 *
 * A seeded turbulence displaces the clean SVG outline by a couple of page
 * units, so boxes and connectors wobble like a pen line while staying the
 * same editable shapes underneath. Each shape seeds from its id, so two boxes
 * never wobble alike and a shape keeps its wobble across renders.
 */

export function sketchFilterId(shapeId) {
  return `nce-sketch-${String(shapeId).replace(/[^\w-]/g, '_')}`
}

export function sketchSeed(key) {
  let h = 0
  for (const ch of String(key)) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return (h % 997) + 1
}

/**
 * @param {{ id: string, seed: string, x: number, y: number, width: number, height: number, scale?: number }} props
 *   Region is in user space, so straight horizontal or vertical lines (zero
 *   height or width) still filter instead of disappearing.
 */
export function SketchFilter({ id, seed, x, y, width, height, scale = 2.6 }) {
  return (
    <defs>
      <filter id={id} filterUnits="userSpaceOnUse" x={x} y={y} width={width} height={height}>
        <feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed={sketchSeed(seed)} result="noise" />
        <feDisplacementMap in="SourceGraphic" in2="noise" scale={scale} xChannelSelector="R" yChannelSelector="G" />
      </filter>
    </defs>
  )
}
