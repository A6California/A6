/**
 * A6 Canvas Engine — Mind-Map links (Flow), on the live board.
 *
 * The link rules are in linksCore.js, which runs without a window. This is the
 * window's way in: the readers as they are, and drawing a link on the live
 * store (liveMap.js). Neither function is an undo step of its own: callers wrap
 * the whole gesture in withHistory.
 */
import * as rules from './linksCore.js'
import { liveMap } from './liveMap.js'

export {
  LINK_STYLE,
  getMapLinks,
  isConnected,
  canLink,
  flowRowStep,
  flowRowAnchors,
  linkAnchorPatches,
} from './linksCore.js'

export function createLink(from, to) {
  return rules.createLink(liveMap, from, to)
}

export function addLinkArrow(from, to, options) {
  return rules.addLinkArrow(liveMap, from, to, options)
}
