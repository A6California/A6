/**
 * Turn-end camera handoff: after an Em turn that made or changed work outside
 * the part of the canvas the person can see (the board minus the Em panel),
 * the view moves to bring that work in. It never fights the person: when the
 * camera moved during the turn by anything but Em's own navigation, it stays.
 * Deliberate camera work by Em (zoom to a region, focus) that nothing changed
 * after is left alone too. Pure bookkeeping around museVisibleViewport.js.
 */

import { getMapNodes, isHidden } from '../canvas-engine/mindmap/graphCore.js'
import {
  collectEmChangedShapeIds,
  frameShapeIdsInVisibleCanvas,
  nextPreserveExplicitNavigation,
} from './museVisibleViewport.js'

const POSITION_EPSILON = 1
const ZOOM_EPSILON = 0.001

function cameraOf(editor) {
  const camera = editor?.getCamera?.()
  if (!camera || ![camera.x, camera.y, camera.z].every(Number.isFinite)) return null
  return { x: camera.x, y: camera.y, z: camera.z }
}

function sameCamera(a, b) {
  if (!a || !b) return false
  return Math.abs(a.x - b.x) <= POSITION_EPSILON
    && Math.abs(a.y - b.y) <= POSITION_EPSILON
    && Math.abs(a.z - b.z) <= ZOOM_EPSILON
}

/** The camera Em's own navigation just asked for, when the result says. */
function cameraFromResult(result) {
  const camera = result?.visualHandoff?.camera ?? result?.camera
  return camera && [camera.x, camera.y, camera.z].every(Number.isFinite) ? camera : null
}

/** Steps asked of a whole map: more or less room, or another direction. */
const WHOLE_MAP_STEPS = new Set(['set_spacing', 'set_direction'])

/** The map a step of a list re-spaced or turned, or null. `line` is what the step answered. */
function tidiedMapId(step, line) {
  if (step?.actionType !== 'mindmap' || !WHOLE_MAP_STEPS.has(step.params?.action)) return null
  // A new gap that is the old gap moves nothing: there is no work to show.
  if (!line?.success || line.mindmap?.moved === 0) return null
  return line.mindmap?.mapId || null
}

/**
 * The nodes of every map that a list re-spaced or turned. The list's answer
 * does not list them: such a step names the map, not its nodes. The whole map
 * is Em's work then, as it is when she moves one, so the view finds its nodes
 * on the board. A node under a collapsed branch is not shown and the layout
 * does not place it: it is left out, or its old place would stretch the frame.
 */
function nodesOfTidiedMaps(editor, params, result) {
  const steps = (params?.batch || params)?.operations
  const lines = result?.operationResults
  if (!Array.isArray(steps) || !Array.isArray(lines)) return []
  const mapIds = new Set(steps.map((step, index) => tidiedMapId(step, lines[index])).filter(Boolean))
  if (!mapIds.size) return []
  const shapes = editor?.readBoard?.().shapes || {}
  return [...mapIds].flatMap((mapId) => getMapNodes(shapes, mapId).map((node) => node.id)).filter((id) => !isHidden(shapes, id))
}

/**
 * Starts tracking a turn. `note` every action result as it lands; `finish`
 * once at the end moves the view when new work is out of sight.
 *
 * @param {object} editor
 * @param {{ frame?: Function }} [options]
 */
export function startTurnHandoff(editor, { frame = frameShapeIdsInVisibleCanvas } = {}) {
  const changed = new Set()
  const emCameras = []
  const start = cameraOf(editor)
  if (start) emCameras.push(start)
  let preserve = false

  return {
    note(actionType, params, result) {
      if (!result || result.success === false) return
      preserve = nextPreserveExplicitNavigation(preserve, { actionType, params, result })
      const camera = cameraFromResult(result)
      if (camera) emCameras.push(camera)
      for (const id of collectEmChangedShapeIds([result])) changed.add(id)
      const tidied = nodesOfTidiedMaps(editor, params, result)
      // Work after Em's own view move brings the view to the work, as any other change of hers does.
      if (tidied.length) preserve = false
      for (const id of tidied) changed.add(id)
    },

    /** Moves the view to the turn's work when it is out of sight. Returns what it did. */
    finish() {
      if (!changed.size) return { moved: false, reason: 'no-new-work' }
      if (preserve) return { moved: false, reason: 'em-navigated' }
      const now = cameraOf(editor)
      if (now && emCameras.length && !emCameras.some((camera) => sameCamera(camera, now))) {
        return { moved: false, reason: 'person-moved-camera' }
      }
      const live = [...changed].filter((id) => editor?.getShape?.(id))
      if (!live.length) return { moved: false, reason: 'no-new-work' }
      const handoff = frame(editor, live, { force: false })
      return { moved: Boolean(handoff?.framed), reason: handoff?.reason || 'unknown' }
    },
  }
}
