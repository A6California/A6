import { afterEach, describe, expect, it } from 'vitest'
import {
  BOARD_BRIDGE_ACTIONS,
  BOARD_BRIDGE_MANIFEST,
  BOARD_READ_TIMEOUT_MS,
  BOARD_STATE_ACTION,
  BRIDGE_ACTION_NAMES,
  BRIDGE_TRACE_LABELS,
  DIRECT_CLIENT_READ_ACTIONS,
  GLANCE_ACTION,
  GLANCE_RENDER_TIMEOUT_MS,
  MEASURE_TEXT_ANCHORS_ACTION,
  NOOP_ACK_BRIDGE_ACTIONS,
  OFF_BOARD_BRIDGE_ACTIONS,
  SETTLE_BEFORE_RUN_ACTIONS,
  getBridgeActionSpec,
  isDirectClientReadAction,
  isNoopAckBridgeAction,
  isOffBoardBridgeAction,
  isSilentBridgeAction,
  resolveBridgeTimeoutMs,
  shouldSettleBeforeAction,
} from '../shared/boardBridgeManifest.js'
import { createClientBridge } from '../src/runtime/client-bridge.js'
import { __resetActionRegistryForTests, resolvePendingAction } from '../src/runtime/action-registry.js'
import { BOARD_STATE_ACTION as MCP_BOARD_STATE_ACTION } from '../src/runtime/mcp-boards.js'
import { GLANCE_ACTION as RUNTIME_GLANCE_ACTION, GLANCE_RENDER_TIMEOUT_MS as RUNTIME_GLANCE_TIMEOUT_MS } from '../src/runtime/glance.js'
import {
  BOARD_STATE_ACTION as CLIENT_BOARD_STATE_ACTION,
  MEASURE_TEXT_ANCHORS_ACTION as CLIENT_MEASURE_TEXT_ANCHORS_ACTION,
  executeLocalAction,
} from '../src/services/museLocalClient.js'
import { describeBoardAction, describeThinkingTrace } from '../src/services/museBoardAction.js'

afterEach(() => __resetActionRegistryForTests())

describe('shared/boardBridgeManifest single source of truth', () => {
  it('defines every bridge action with valid kind, timeoutClass, and frozen metadata', () => {
    expect(BOARD_BRIDGE_ACTIONS.length).toBe(Object.keys(BRIDGE_ACTION_NAMES).length)
    for (const actionType of Object.values(BRIDGE_ACTION_NAMES)) {
      const spec = getBridgeActionSpec(actionType)
      expect(spec, actionType).toBeTruthy()
      expect(['read', 'write']).toContain(spec.kind)
      expect(['action', 'batch', 'glance']).toContain(spec.timeoutClass)
      expect(typeof spec.directClientRead).toBe('boolean')
      expect(typeof spec.offBoard).toBe('boolean')
      expect(typeof spec.noopAck).toBe('boolean')
      expect(typeof spec.settleBeforeRun).toBe('boolean')
      expect(BOARD_BRIDGE_MANIFEST[actionType]).toBe(spec)
    }
    expect(getBridgeActionSpec('unknown_action')).toBeNull()
  })

  it('matches action name constants exported across server and client modules', () => {
    expect(MCP_BOARD_STATE_ACTION).toBe(BOARD_STATE_ACTION)
    expect(CLIENT_BOARD_STATE_ACTION).toBe(BOARD_STATE_ACTION)
    expect(CLIENT_MEASURE_TEXT_ANCHORS_ACTION).toBe(MEASURE_TEXT_ANCHORS_ACTION)
    expect(RUNTIME_GLANCE_ACTION).toBe(GLANCE_ACTION)
    expect(RUNTIME_GLANCE_TIMEOUT_MS).toBe(GLANCE_RENDER_TIMEOUT_MS)
  })

  it('classifies direct client reads, off-board actions, noop acks, and settle actions accurately', () => {
    expect([...DIRECT_CLIENT_READ_ACTIONS].sort()).toEqual([
      'board_glance',
      'mcp_board_state',
      'measure_text_anchors',
      'sample_colors',
    ])
    for (const actionType of DIRECT_CLIENT_READ_ACTIONS) {
      expect(isDirectClientReadAction(actionType)).toBe(true)
      expect(getBridgeActionSpec(actionType).kind).toBe('read')
    }
    expect([...OFF_BOARD_BRIDGE_ACTIONS].sort()).toEqual([
      'save_custom_skill',
      'save_memory',
      'save_user_preference',
      'workflow',
    ])
    expect([...NOOP_ACK_BRIDGE_ACTIONS].sort()).toEqual([
      'save_memory',
      'save_user_preference',
      'workflow',
    ])
    expect([...SETTLE_BEFORE_RUN_ACTIONS].sort()).toEqual([
      'capture_shapes_as_png',
      'mcp_board_state',
    ])
    expect(isOffBoardBridgeAction('save_custom_skill')).toBe(true)
    expect(isOffBoardBridgeAction('create')).toBe(false)
    expect(isNoopAckBridgeAction('workflow')).toBe(true)
    expect(isNoopAckBridgeAction('save_custom_skill')).toBe(false)
    expect(shouldSettleBeforeAction(BOARD_STATE_ACTION)).toBe(true)
    expect(shouldSettleBeforeAction('create')).toBe(false)
    expect(isSilentBridgeAction(BOARD_STATE_ACTION)).toBe(true)
    expect(isSilentBridgeAction('manipulate')).toBe(false)
  })

  it('resolves timeout budgets by timeoutClass and per-bridge overrides', () => {
    expect(resolveBridgeTimeoutMs('create', { actionTimeoutMs: 8000 })).toBe(8000)
    expect(resolveBridgeTimeoutMs('manipulate', { actionTimeoutMs: 8000 })).toBe(1500)
    expect(resolveBridgeTimeoutMs('save_custom_skill', { actionTimeoutMs: 8000 })).toBe(5000)
    expect(resolveBridgeTimeoutMs(GLANCE_ACTION)).toBe(GLANCE_RENDER_TIMEOUT_MS)
    expect(resolveBridgeTimeoutMs(BOARD_STATE_ACTION, { actionTimeoutMs: 8000 })).toBe(BOARD_READ_TIMEOUT_MS)
    expect(resolveBridgeTimeoutMs(BOARD_STATE_ACTION, { actionTimeoutMs: 400 })).toBe(400)
    expect(resolveBridgeTimeoutMs(MEASURE_TEXT_ANCHORS_ACTION, { actionTimeoutMs: 500 })).toBe(500)
    expect(resolveBridgeTimeoutMs('sample_colors', { actionTimeoutMs: 600 })).toBe(600)
    expect(resolveBridgeTimeoutMs('batch', { operationCount: 2 })).toBe(10000)
    expect(resolveBridgeTimeoutMs('batch', { operationCount: 20 })).toBe(15000)
    expect(resolveBridgeTimeoutMs('batch', { operationCount: 200 })).toBe(45000)
    expect(resolveBridgeTimeoutMs('batch', { batchTimeoutMs: 1234, operationCount: 20 })).toBe(1234)
    expect(resolveBridgeTimeoutMs('manipulate', { overrideMs: 15000 })).toBe(15000)
  })

  it('keeps server bridge emitted actionTypes aligned with the manifest', async () => {
    const sent = []
    const shapes = { n1: { id: 'n1', type: 'note', x: 0, y: 0, w: 100, h: 100, props: { content: 'hi' } } }
    const sse = {
      write(event) {
        if (event.type !== 'action_request') return
        sent.push(event.actionType)
        const answer = event.actionType === BOARD_STATE_ACTION
          ? { shapes: Object.values(shapes) }
          : event.actionType === MEASURE_TEXT_ANCHORS_ACTION
            ? { anchors: [] }
            : { id: 'created-1', success: true, applied: 0 }
        void resolvePendingAction(event.actionId, answer)
      },
    }
    const bridge = createClientBridge(sse, () => ({ shapes }), { actionTimeoutMs: 500 })
    await bridge.readBoardSnapshot()
    await bridge.measureTextAnchors('n1', ['hi'])
    await bridge.sampleColors({ shapeId: 'n1' })
    // Every change to the board goes as a list (BATCH), whatever it makes.
    await bridge.applyCanvasBatch({ operations: [{ id: 'make', actionType: 'create', params: { type: 'note', config: { x: 0, y: 0, content: 'a' } } }] })
    await bridge.applyCanvasBatch({ operations: [] })
    await bridge.navigateAndConfirm('zoom_fit')
    await bridge.navigate('zoom_fit')
    await bridge.selectShapes(['n1'])
    await bridge.clearSelection()
    await bridge.captureShapes(['n1'])
    await bridge.saveCustomSkill({ name: 'weekly-plan' })

    for (const actionType of sent) {
      expect(getBridgeActionSpec(actionType), `emitted action ${actionType} must be in manifest`).toBeTruthy()
    }
    expect(new Set(sent)).toEqual(new Set([
      BOARD_STATE_ACTION,
      MEASURE_TEXT_ANCHORS_ACTION,
      BRIDGE_ACTION_NAMES.SAMPLE_COLORS,
      BRIDGE_ACTION_NAMES.BATCH,
      BRIDGE_ACTION_NAMES.NAVIGATE,
      BRIDGE_ACTION_NAMES.MANIPULATE,
      BRIDGE_ACTION_NAMES.CAPTURE_SHAPES,
      BRIDGE_ACTION_NAMES.SAVE_CUSTOM_SKILL,
    ]))
    // The bridge has no single-change door left: a create only ever travels inside a list.
    expect(sent).not.toContain(BRIDGE_ACTION_NAMES.CREATE)
  })

  it('keeps client executeLocalAction aligned with noop-ack and direct-read manifest rules', async () => {
    for (const actionType of NOOP_ACK_BRIDGE_ACTIONS) {
      const res = await executeLocalAction(null, actionType, {})
      expect(res).toEqual({ action: actionType, success: true, acknowledged: true })
    }
    // Direct reads run without requiring the canvas mutation executor when editor is minimal/null.
    expect(await executeLocalAction(null, MEASURE_TEXT_ANCHORS_ACTION, { shapeId: 'missing' })).toMatchObject({ anchors: [], missing: [] })
    expect(await executeLocalAction(null, BOARD_STATE_ACTION, {})).toMatchObject({ shapes: [], selectedIds: [] })
  })

  it('keeps trace descriptions aligned with manifest labels and never leaks raw action names', () => {
    expect(describeBoardAction({ actionType: BOARD_STATE_ACTION })).toBe('')
    for (const entry of BOARD_BRIDGE_ACTIONS) {
      const label = describeBoardAction({ actionType: entry.actionType })
      if (entry.traceLabel === '') {
        expect(label).toBe('')
        continue
      }
      expect(label).toBeTruthy()
      expect(label).not.toContain(entry.actionType)
      if (entry.traceLabel && entry.actionType !== 'create' && entry.actionType !== 'navigate') {
        expect(label).toBe(entry.traceLabel)
      }
      for (const alias of entry.traceAliases) {
        expect(BRIDGE_TRACE_LABELS[alias]).toBe(entry.traceLabel)
        const aliasLabel = describeBoardAction({ actionType: alias })
        expect(aliasLabel).not.toContain(alias)
      }
    }
    expect(describeThinkingTrace({ text: 'Using board_glance.' })).toBe('Glancing at the board')
    expect(describeThinkingTrace({ text: 'Using measure_text_anchors.' })).toBe('Locating phrases on the board')
    expect(describeThinkingTrace({ text: 'Using snapshot_request.' })).toBe('Taking a closer look')
  })
})
