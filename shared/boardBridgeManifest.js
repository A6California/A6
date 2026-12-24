/**
 * Shared declarative manifest for A6's runtime ↔ browser board bridge actions.
 *
 * Single source of truth for:
 * - Server bridge dispatch & timeouts (`src/runtime/client-bridge.js`, `client-bridge-dispatch.js`, `mcp-boards.js`, `glance.js`)
 * - Client execution routing & board-wait policy (`src/services/museLocalClient.js`)
 * - Human-readable Em sidebar trace labels (`src/services/museBoardAction.js`)
 */

export const BRIDGE_ACTION_NAMES = Object.freeze({
  BOARD_STATE: 'mcp_board_state',
  BOARD_GLANCE: 'board_glance',
  MEASURE_TEXT_ANCHORS: 'measure_text_anchors',
  SAMPLE_COLORS: 'sample_colors',
  CAPTURE_SHAPES: 'capture_shapes_as_png',
  CREATE: 'create',
  UPDATE: 'update',
  MANIPULATE: 'manipulate',
  BATCH: 'batch',
  DELETE: 'delete',
  NAVIGATE: 'navigate',
  SAVE_CUSTOM_SKILL: 'save_custom_skill',
  WORKFLOW: 'workflow',
  SAVE_MEMORY: 'save_memory',
  SAVE_USER_PREFERENCE: 'save_user_preference',
})

/** The window answers with the board as it is right now. */
export const BOARD_STATE_ACTION = BRIDGE_ACTION_NAMES.BOARD_STATE
/** The window measures rendered DOM boxes for phrases inside a shape. */
export const MEASURE_TEXT_ANCHORS_ACTION = BRIDGE_ACTION_NAMES.MEASURE_TEXT_ANCHORS
/** The browser draws a glance image of the board for Em. */
export const GLANCE_ACTION = BRIDGE_ACTION_NAMES.BOARD_GLANCE

// A board read is a small answer; a window that is slower than this is not there.
export const BOARD_READ_TIMEOUT_MS = 1500
/** How long a turn waits for the browser to draw a glance (a pre-rendered glance answers at once). */
export const GLANCE_RENDER_TIMEOUT_MS = 2500

const RAW_ACTIONS = [
  {
    actionType: BRIDGE_ACTION_NAMES.BOARD_STATE,
    kind: 'read',
    directClientRead: true,
    offBoard: false,
    noopAck: false,
    settleBeforeRun: true,
    timeoutClass: 'action',
    defaultTimeoutMs: BOARD_READ_TIMEOUT_MS,
    capByActionTimeout: true,
    traceLabel: '',
    traceAliases: [],
  },
  {
    actionType: BRIDGE_ACTION_NAMES.BOARD_GLANCE,
    kind: 'read',
    directClientRead: true,
    offBoard: false,
    noopAck: false,
    settleBeforeRun: false,
    timeoutClass: 'glance',
    defaultTimeoutMs: GLANCE_RENDER_TIMEOUT_MS,
    capByActionTimeout: false,
    traceLabel: 'Glancing at the board',
    traceAliases: ['glance'],
  },
  {
    actionType: BRIDGE_ACTION_NAMES.MEASURE_TEXT_ANCHORS,
    kind: 'read',
    directClientRead: true,
    offBoard: false,
    noopAck: false,
    settleBeforeRun: false,
    timeoutClass: 'action',
    defaultTimeoutMs: BOARD_READ_TIMEOUT_MS,
    capByActionTimeout: true,
    traceLabel: 'Locating phrases on the board',
    traceAliases: ['find_text_anchors'],
  },
  {
    actionType: BRIDGE_ACTION_NAMES.SAMPLE_COLORS,
    kind: 'read',
    directClientRead: true,
    offBoard: false,
    noopAck: false,
    settleBeforeRun: false,
    timeoutClass: 'action',
    defaultTimeoutMs: BOARD_READ_TIMEOUT_MS,
    capByActionTimeout: true,
    traceLabel: 'Sampling colors',
    traceAliases: [],
  },
  {
    actionType: BRIDGE_ACTION_NAMES.CAPTURE_SHAPES,
    kind: 'read',
    directClientRead: false,
    offBoard: false,
    noopAck: false,
    settleBeforeRun: true,
    timeoutClass: 'action',
    defaultTimeoutMs: 8000,
    capByActionTimeout: false,
    traceLabel: null,
    traceAliases: [],
  },
  {
    actionType: BRIDGE_ACTION_NAMES.CREATE,
    kind: 'write',
    directClientRead: false,
    offBoard: false,
    noopAck: false,
    settleBeforeRun: false,
    timeoutClass: 'action',
    defaultTimeoutMs: null,
    capByActionTimeout: false,
    traceLabel: 'Placing a shape',
    traceAliases: ['create_shape', 'place'],
  },
  {
    actionType: BRIDGE_ACTION_NAMES.UPDATE,
    kind: 'write',
    directClientRead: false,
    offBoard: false,
    noopAck: false,
    settleBeforeRun: false,
    timeoutClass: 'action',
    defaultTimeoutMs: null,
    capByActionTimeout: false,
    traceLabel: 'Editing a shape on the board',
    traceAliases: ['update_shape', 'edit_shape_content', 'edit_content'],
  },
  {
    actionType: BRIDGE_ACTION_NAMES.MANIPULATE,
    kind: 'write',
    directClientRead: false,
    offBoard: false,
    noopAck: false,
    settleBeforeRun: false,
    timeoutClass: 'action',
    defaultTimeoutMs: 1500,
    capByActionTimeout: false,
    traceLabel: 'Updating the board',
    traceAliases: [],
  },
  {
    actionType: BRIDGE_ACTION_NAMES.BATCH,
    kind: 'write',
    directClientRead: false,
    offBoard: false,
    noopAck: false,
    settleBeforeRun: false,
    timeoutClass: 'batch',
    defaultTimeoutMs: null,
    capByActionTimeout: false,
    traceLabel: 'Working on the board',
    traceAliases: [],
  },
  {
    actionType: BRIDGE_ACTION_NAMES.DELETE,
    kind: 'write',
    directClientRead: false,
    offBoard: false,
    noopAck: false,
    settleBeforeRun: false,
    timeoutClass: 'action',
    defaultTimeoutMs: 1500,
    capByActionTimeout: false,
    traceLabel: 'Removing shapes',
    traceAliases: ['delete_shapes'],
  },
  {
    actionType: BRIDGE_ACTION_NAMES.NAVIGATE,
    kind: 'write',
    directClientRead: false,
    offBoard: false,
    noopAck: false,
    settleBeforeRun: false,
    timeoutClass: 'action',
    defaultTimeoutMs: 1500,
    capByActionTimeout: false,
    traceLabel: 'Moving the camera',
    traceAliases: ['navigate_canvas'],
  },
  {
    actionType: BRIDGE_ACTION_NAMES.SAVE_CUSTOM_SKILL,
    kind: 'write',
    directClientRead: false,
    offBoard: true,
    noopAck: false,
    settleBeforeRun: false,
    timeoutClass: 'action',
    defaultTimeoutMs: 5000,
    capByActionTimeout: false,
    traceLabel: 'Saving a skill',
    traceAliases: [],
  },
  {
    actionType: BRIDGE_ACTION_NAMES.WORKFLOW,
    kind: 'write',
    directClientRead: false,
    offBoard: true,
    noopAck: true,
    settleBeforeRun: false,
    timeoutClass: 'action',
    defaultTimeoutMs: null,
    capByActionTimeout: false,
    traceLabel: null,
    traceAliases: [],
  },
  {
    actionType: BRIDGE_ACTION_NAMES.SAVE_MEMORY,
    kind: 'write',
    directClientRead: false,
    offBoard: true,
    noopAck: true,
    settleBeforeRun: false,
    timeoutClass: 'action',
    defaultTimeoutMs: null,
    capByActionTimeout: false,
    traceLabel: 'Saving a note',
    traceAliases: ['remember'],
  },
  {
    actionType: BRIDGE_ACTION_NAMES.SAVE_USER_PREFERENCE,
    kind: 'write',
    directClientRead: false,
    offBoard: true,
    noopAck: true,
    settleBeforeRun: false,
    timeoutClass: 'action',
    defaultTimeoutMs: null,
    capByActionTimeout: false,
    traceLabel: null,
    traceAliases: [],
  },
]

export const BOARD_BRIDGE_ACTIONS = Object.freeze(
  RAW_ACTIONS.map((entry) => Object.freeze({
    ...entry,
    traceAliases: Object.freeze([...entry.traceAliases]),
  })),
)

export const BOARD_BRIDGE_MANIFEST = Object.freeze(
  Object.fromEntries(BOARD_BRIDGE_ACTIONS.map((entry) => [entry.actionType, entry])),
)

function buildActionSet(predicate) {
  return Object.freeze(new Set(BOARD_BRIDGE_ACTIONS.filter(predicate).map((entry) => entry.actionType)))
}

function buildTraceLabels(actions) {
  const labels = {}
  for (const entry of actions) {
    if (typeof entry.traceLabel !== 'string' || !entry.traceLabel) continue
    labels[entry.actionType] = entry.traceLabel
    for (const alias of entry.traceAliases) labels[alias] = entry.traceLabel
  }
  return Object.freeze(labels)
}

export const DIRECT_CLIENT_READ_ACTIONS = buildActionSet((entry) => entry.directClientRead)
export const OFF_BOARD_BRIDGE_ACTIONS = buildActionSet((entry) => entry.offBoard)
export const NOOP_ACK_BRIDGE_ACTIONS = buildActionSet((entry) => entry.noopAck)
export const SETTLE_BEFORE_RUN_ACTIONS = buildActionSet((entry) => entry.settleBeforeRun)
// Labels for names that are no longer bridge actions: the connect_shapes tool, and
// create_arrow, create_line and snapshot_request (older turn journals still name them).
const RETIRED_TRACE_LABELS = Object.freeze({
  create_arrow: 'Connecting shapes',
  connect_shapes: 'Connecting shapes',
  create_line: 'Placing a shape',
  snapshot_request: 'Taking a closer look',
})

export const BRIDGE_TRACE_LABELS = Object.freeze({ ...RETIRED_TRACE_LABELS, ...buildTraceLabels(BOARD_BRIDGE_ACTIONS) })

export function getBridgeActionSpec(actionType) {
  return BOARD_BRIDGE_MANIFEST[actionType] || null
}

export function isDirectClientReadAction(actionType) {
  return DIRECT_CLIENT_READ_ACTIONS.has(actionType)
}

export function isOffBoardBridgeAction(actionType) {
  return OFF_BOARD_BRIDGE_ACTIONS.has(actionType)
}

export function isNoopAckBridgeAction(actionType) {
  return NOOP_ACK_BRIDGE_ACTIONS.has(actionType)
}

export function shouldSettleBeforeAction(actionType) {
  return SETTLE_BEFORE_RUN_ACTIONS.has(actionType)
}

export function isSilentBridgeAction(actionType) {
  return getBridgeActionSpec(actionType)?.traceLabel === ''
}

function resolveBatchTimeoutMs(batchTimeoutMs, operationCount) {
  if (batchTimeoutMs) return batchTimeoutMs
  return Math.min(45000, Math.max(10000, 5000 + operationCount * 500))
}

function resolveActionSpecTimeoutMs(spec, actionTimeoutMs) {
  if (!spec) return actionTimeoutMs
  if (spec.timeoutClass === 'glance') return spec.defaultTimeoutMs
  if (spec.capByActionTimeout && spec.defaultTimeoutMs != null) {
    return Math.min(actionTimeoutMs, spec.defaultTimeoutMs)
  }
  return spec.defaultTimeoutMs ?? actionTimeoutMs
}

/**
 * Resolve the acknowledgement deadline (ms) for a bridge action from the
 * manifest's timeoutClass and per-bridge overrides.
 */
export function resolveBridgeTimeoutMs(actionType, opts = {}) {
  const { actionTimeoutMs = 8000, batchTimeoutMs = null, operationCount = 0, overrideMs = null } = opts
  if (overrideMs != null && Number.isFinite(overrideMs)) return overrideMs
  const spec = getBridgeActionSpec(actionType)
  if (spec?.timeoutClass === 'batch') return resolveBatchTimeoutMs(batchTimeoutMs, operationCount)
  return resolveActionSpecTimeoutMs(spec, actionTimeoutMs)
}
