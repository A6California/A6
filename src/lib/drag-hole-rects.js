/**
 * Rectangles to exclude from the desktop window-drag region.
 *
 * Coordinates are viewport pixels. The returned left/top are relative to the
 * header, which is where the no-drag holes are drawn.
 *
 * A menu that does not overlap the header contributes nothing.
 */
export function dragHoleRects(header, menus) {
  const holes = []
  for (let index = 0; index < menus.length; index += 1) {
    const menu = menus[index]
    const left = Math.max(menu.left, header.left)
    const right = Math.min(menu.right, header.right)
    const top = Math.max(menu.top, header.top)
    const bottom = Math.min(menu.bottom, header.bottom)
    const width = right - left
    const height = bottom - top
    if (width < 1 || height < 1) continue
    holes.push({
      id: `${menu.id || 'menu'}-${index}`,
      left: left - header.left,
      top: top - header.top,
      width,
      height,
    })
  }
  return holes
}
