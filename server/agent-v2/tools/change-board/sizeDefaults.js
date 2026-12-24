/**
 * How big a new item is when Em gives no size: one box per type.
 * (From the create_shape tool, which change_board replaced.)
 */

import { CREATE_SHAPE_NOTE_SIZES, PLAIN_BOX_SIZE_DEFAULTS } from '../../../../src/canvas-engine/utils/noteSizeDefaults.js'
import { COMPUTED_SIZE_DEFAULTS } from '../../../../src/canvas-engine/computed/computedObject.js'

export const SIZE_DEFAULTS = {
  note: { ...CREATE_SHAPE_NOTE_SIZES.note },
  card: { ...CREATE_SHAPE_NOTE_SIZES.card },
  document: { ...PLAIN_BOX_SIZE_DEFAULTS.document },
  text: { ...PLAIN_BOX_SIZE_DEFAULTS.text },
  image: { w: 300, h: 300 },
  frame: { ...PLAIN_BOX_SIZE_DEFAULTS.frame },
  primitive: { w: 100, h: 100 },
  computed: { ...COMPUTED_SIZE_DEFAULTS },
}
