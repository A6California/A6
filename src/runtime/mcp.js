import { buildBoardIndex } from '../../shared/boardIndex.js'
import { GLANCE_TARGETS, planGlancePictures } from '../../shared/boardGlance.js'
import { packageInfo } from '../lib/package-info.js'
import { GLANCE_ACTION, GLANCE_RENDER_TIMEOUT_MS } from './glance.js'
import { askWindow, BOARD_STATE_ACTION, createBoardLinks, createWindowWriter } from './mcp-boards.js'
import { changeClosedBoard, runAskingFirst } from './closed-board-change.js'
import { buildEditResult, EDIT_TOOLS } from '../../server/agent-v2/scene/editResult.js'
import { loadMcpPolicy, MCP_POLICY_DEFAULT } from './mcp-policy.js'
import { fromOwnPage } from './origin-guard.js'
import { MAX_LARGE_JSON_BYTES, readJsonBody } from './request.js'
import { buildStoreState } from './store-state.js'

/**
 * A6 as an MCP server, so an outside agent (Claude Code, Claude Desktop, a
 * benchmark harness) can work on an open board with the same canvas tools Em
 * uses. Streamable HTTP at `POST /mcp`, JSON responses, no sessions.
 *
 * Only Em's canvas tools are offered: no web, memory, model, shell or
 * filesystem tools. Every change runs in the open board window through Em's
 * client bridge, so it lands, saves and undoes like one of Em's edits. One
 * exception: change_board on a named board that no window shows adds and
 * changes items in the board's file (closed-board-bridge.js).
 * The agent policy (playbook and guides) comes from src/runtime/mcp-policy/,
 * chosen by `A6_MCP_POLICY`. `A6_MCP=0` turns the endpoint off.
 */

export const MCP_PATH = '/mcp'
export const MCP_PROTOCOL_VERSIONS = Object.freeze(['2025-06-18', '2025-03-26', '2024-11-05'])

/**
 * Em's tools an outside agent may call: they read or change the board and nothing else.
 * change_board is Em's own write path: the list is checked whole, then applied step by
 * step, as one undo step on an open board. Since policy v1.8 it is the only tool that
 * draws, edits, links or removes loose items. `place` went the same way: change_board
 * puts a new item beside another or into a box.
 */
export const MCP_CANVAS_TOOLS = Object.freeze([
  'change_board',
  'observe_canvas',
  'execute_canvas_program',
  'mind_map',
  'read_map',
  'read_shape_content',
  'edit_shape_content',
  'navigate_canvas',
])

const BOARD_ARG = {
  type: 'string',
  description: 'Board id from list_boards. Omit to use the board the person looked at last. change_board also takes the id of a board that is not open, to add items to it or change them.',
}

const LIST_BOARDS_TOOL = {
  name: 'list_boards',
  description: 'List the A6 boards open in a window right now, most recently focused first. Canvas tools act on one of these boards. If none is open, ask the person to open a board in A6.',
  inputSchema: { type: 'object', properties: {} },
}

// The window could not capture the live board and drew a schematic instead.
const SCHEMATIC_NOTE = ' This picture is a schematic, not the live board: text sizes and clipping may differ from what the person sees.'

const SEE_BOARD_TOOL = {
  name: 'see_board',
  description: 'Get a picture of the board: what the person sees ("view"), the whole board ("board"), the selection, named shapes, or a closer look at one box ("area"). The picture is the board as the person sees it (real fonts, sizes, colours, clipped text), with numbered tags keyed to shape ids in the text part. Use it to check layout after changes.',
  inputSchema: {
    type: 'object',
    properties: {
      board: BOARD_ARG,
      target: { type: 'string', enum: ['view', 'board', 'selection', 'shapeIds', 'area'], description: 'What to draw. Default "view".' },
      shapeIds: { type: 'array', items: { type: 'string' }, description: 'Shape ids when target is "shapeIds".' },
      area: {
        type: 'object',
        description: 'When target is "area": a box in board coordinates. The smaller the box, the larger everything in it is drawn. A long narrow box comes back as up to 3 pictures in order. When handwriting or a sketch would show clearly larger up close, the text part gives its area.',
        properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } },
        required: ['x', 'y', 'w', 'h'],
      },
    },
  },
}

// A6-586: added to Em's description of each edit tool, for an outside agent.
export const EDIT_RESULT_NOTE = ' Over MCP the receipt\'s "result" is the board after the change, read back from the window once layouts re-solve: each item it touched (id, name, type, text, parent, index in the parent, x/y/w/h) and each layout box it touched with its children in order. Plan the next step from it. Look again (observe_canvas, see_board) only to check how it looks.'

/** Only offered when the policy has guides. Its description lists them. */
function readGuideTool(guides) {
  const names = Object.keys(guides)
  return {
    name: 'read_guide',
    description: `Read A6's guide for one kind of job before you start it. Guides: ${names.join(', ')}.`,
    inputSchema: {
      type: 'object',
      properties: { topic: { type: 'string', enum: names, description: 'Which guide.' } },
      required: ['topic'],
    },
  }
}

// Em's tools load on first use, as they do for Em's own route, so boot stays light.
const emTools = () => import('../../server/agent-v2/tools/index.js')
const emBridge = () => import('./client-bridge.js')
const closedBoards = () => import('./closed-board-bridge.js')
const emChangeBoard = () => import('../../server/agent-v2/tools/changeBoard.js')
/** Em's asking rule, from the default profile (src/runtime/em-profiles.js). */
const emApprovalRule = async () => (await import('./em-profiles.js')).resolveEmProfile().approval

/** A tool's arguments without change_board's `board`, which speaks to Em: over MCP every tool has BOARD_ARG. */
function ownProperties(fn) {
  const { board: _board, ...rest } = fn.parameters?.properties || {}
  return rest
}

/** MCP tool list: Em's canvas schemas plus `board`, the MCP-only tools, and read_guide when the policy has guides. */
export async function listMcpTools(policy = loadMcpPolicy(MCP_POLICY_DEFAULT)) {
  const [{ CORE_TOOLS }, { schema: changeBoardSchema }] = await Promise.all([emTools(), emChangeBoard()])
  // change_board is not a core tool: Em's profiles add it (src/runtime/em-profiles.js), and so does MCP.
  const em = [changeBoardSchema, ...CORE_TOOLS]
    .map((tool) => tool.function)
    .filter((fn) => MCP_CANVAS_TOOLS.includes(fn.name))
    .map((fn) => ({
      name: fn.name,
      description: EDIT_TOOLS.includes(fn.name) ? `${fn.description}${EDIT_RESULT_NOTE}` : fn.description,
      inputSchema: {
        ...(fn.parameters || { type: 'object' }),
        properties: { board: BOARD_ARG, ...ownProperties(fn) },
      },
    }))
  const guideTool = Object.keys(policy.guides || {}).length ? [readGuideTool(policy.guides)] : []
  return [LIST_BOARDS_TOOL, SEE_BOARD_TOOL, ...guideTool, ...em]
}

export function mcpEnabled(env = process.env) {
  return String(env.A6_MCP || '').trim() !== '0'
}

function textResult(value, isError = false) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  return { content: [{ type: 'text', text }], isError }
}

function looksLikeError(result) {
  return Boolean(result && (result.error || result.status === 'error' || result.success === false))
}

/** The person said no (or did not answer) on the card: the agent gets an error. */
function answeredAsError(result) {
  return looksLikeError(result) || result?.declined === true
}

const NO_BOARD = 'No A6 board is open. Ask the person to open a board in A6 (in the app or at the local address), then try again.'

const noOneToApprove = (board) => `Board "${board}" is not open in A6, so nobody can approve this change there. Open the board in A6 and try again.`

/** The pictures see_board asks the window for, or the answer when there is nothing to draw. */
function planSeeBoard(args, current, viewport) {
  const asked = String(args.target || 'view')
  const ids = Object.keys(current.shapes || {})
  const planned = asked === 'board'
    ? planGlancePictures({ target: 'shapeIds', current, shapeIds: ids })
    : planGlancePictures({ target: GLANCE_TARGETS.includes(asked) ? asked : 'view', current, viewport, shapeIds: args.shapeIds || [], area: args.area })
  if (planned.ok) return { plans: planned.plans }
  const empty = asked === 'board' && !ids.length
  return { answer: textResult(empty ? 'The board is empty.' : `Nothing to draw: ${planned.reason}.`, !empty) }
}

/** One drawn picture and its key as MCP content, or null when the window sent no picture. */
function pictureContent(image, plan, surfaceId) {
  const match = typeof image?.dataUrl === 'string' && image.dataUrl.match(/^data:(image\/(?:png|webp|jpeg));base64,(.+)$/)
  if (!match) return null
  return [
    { type: 'image', data: match[2], mimeType: match[1] },
    { type: 'text', text: `Board "${surfaceId}".${image.source === 'schematic' ? SCHEMATIC_NOTE : ''}\n${plan.key || ''}`.trim() },
  ]
}

/**
 * The tool runner. `links` knows the open windows; `events` reaches them.
 * `options.actionTimeoutMs` is how long one canvas action may take in the window.
 * `vaultRoot` and `ctx` reach the board files; without them only open boards change.
 */
export function createMcpTools({ links, events, actionTimeoutMs = 8000, policy = loadMcpPolicy(MCP_POLICY_DEFAULT), approvalRule = null, vaultRoot = null, ctx = {} } = {}) {
  // The name the agent gave on `initialize`, for the card. No sessions: the last one wins.
  let agentName = null
  const askingRule = async () => approvalRule ?? emApprovalRule()
  // `settle` asks the window to let its layout controller run first (boardLink.js).
  async function boardNow(target, params = {}) {
    const context = await askWindow(events, target, BOARD_STATE_ACTION, params, { timeoutMs: actionTimeoutMs })
    if (context?.error) return { error: context.error }
    return { storeState: buildStoreState(context), viewport: context.viewport || null }
  }

  async function runInWindow(name, toolArgs, target, storeState, viewport) {
    const { createClientBridge } = await emBridge()
    const sse = createWindowWriter(events, target, { agent: agentName })
    const clientBridge = createClientBridge(sse, () => storeState, { actionTimeoutMs })
    return runAskingFirst(name, toolArgs, { surfaceId: target.surfaceId, storeState, viewport, sse, clientBridge, rule: await askingRule() })
  }

  /** change_board on a board's file. Where the window would show a card, nobody can answer, so the call is refused. */
  async function changeByFile(toolArgs, board) {
    const answer = await changeClosedBoard(toolArgs, board, { rule: await askingRule(), events })
    if (answer.declined) return textResult(noOneToApprove(board.surfaceId), true)
    return textResult(answer, looksLikeError(answer))
  }

  /** The answer when no window shows the board: a change to its file if there is one, else an error. */
  async function answerWithNoWindow(name, { board, ...toolArgs }) {
    if (!board) return textResult(NO_BOARD, true)
    if (name === 'change_board' && vaultRoot) {
      const { withClosedBoard } = await closedBoards()
      const answer = await withClosedBoard(vaultRoot, board, ctx, (closed) => changeByFile(toolArgs, closed))
      if (answer) return answer
    }
    return textResult(`Board "${board}" is not open in A6. Call list_boards to see open boards.`, true)
  }

  async function seeBoard(args, target, storeState, viewport) {
    const planned = planSeeBoard(args, buildBoardIndex(storeState), viewport)
    if (planned.answer) return planned.answer
    const content = []
    for (const plan of planned.plans) {
      const image = await askWindow(events, target, GLANCE_ACTION, { plan }, { timeoutMs: Math.max(GLANCE_RENDER_TIMEOUT_MS, actionTimeoutMs) })
      const picture = pictureContent(image, plan, target.surfaceId)
      if (!picture) return textResult(`Could not draw the board: ${image?.error || 'no image'}.`, true)
      content.push(...picture)
    }
    return { content, isError: false }
  }

  /** What the board holds after an edit, read back from the window (server/agent-v2/scene/editResult.js). */
  async function editResult(target, before, receipt) {
    const after = await boardNow(target, { settle: true })
    if (after.error) return { unavailable: `Could not read the board back: ${after.error}` }
    return buildEditResult({ before, after: after.storeState.shapes, receipt })
  }

  return {
    policy,
    list: () => listMcpTools(policy),

    async call(name, args = {}) {
      const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      if (name === LIST_BOARDS_TOOL.name) {
        const boards = links.list().map((entry, i) => ({
          board: entry.surfaceId,
          ...(entry.title ? { title: entry.title } : {}),
          lastFocused: i === 0,
        }))
        return textResult(boards.length ? { boards, policy: policy.version } : NO_BOARD, false)
      }
      if (name === 'read_guide') {
        const guide = policy.guides?.[String(input.topic || '')]
        const names = Object.keys(policy.guides || {})
        if (!guide) return textResult(names.length ? `No guide "${input.topic}". Guides: ${names.join(', ')}.` : 'This policy has no guides.', true)
        return textResult(guide, false)
      }
      const known = name === SEE_BOARD_TOOL.name || MCP_CANVAS_TOOLS.includes(name)
      if (!known) return textResult(`Unknown tool: ${name}`, true)

      const target = links.pick(input.board)
      if (!target) return answerWithNoWindow(name, input)
      const now = await boardNow(target)
      if (now.error) return textResult(now.error, true)
      const { storeState, viewport } = now

      if (name === SEE_BOARD_TOOL.name) return seeBoard(input, target, storeState, viewport)

      const { board: _board, ...toolArgs } = input
      const edits = EDIT_TOOLS.includes(name)
      // The board before the call, kept apart from the copy the bridge updates.
      const before = edits ? structuredClone(storeState.shapes || {}) : null
      const result = await runInWindow(name, toolArgs, target, storeState, viewport)
      const receipt = result && typeof result === 'object' ? result : { result }
      if (edits && !looksLikeError(result)) {
        const shown = await editResult(target, before, receipt)
        if (shown) receipt.result = shown
      }
      return textResult({ board: target.surfaceId, ...receipt }, answeredAsError(result))
    },
    /** Remember who is asking, from `initialize`'s clientInfo. */
    introduce(clientInfo) {
      const named = String(clientInfo?.title || clientInfo?.name || '').trim().slice(0, 60)
      if (named) agentName = named
    },
  }
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result }
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } }
}

/** Answer one JSON-RPC message. Returns null for notifications. */
export async function answerMcpMessage(message, tools) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return rpcError(message?.id, -32600, 'Invalid request')
  }
  const { id, method, params = {} } = message
  const isNotification = id === undefined || id === null
  if (isNotification) return null

  switch (method) {
    case 'initialize': {
      tools.introduce?.(params.clientInfo)
      const asked = String(params.protocolVersion || '')
      return rpcResult(id, {
        protocolVersion: MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'a6', title: 'A6', version: packageInfo().version },
        instructions: tools.policy?.instructions || loadMcpPolicy(MCP_POLICY_DEFAULT).instructions,
      })
    }
    case 'ping':
      return rpcResult(id, {})
    case 'tools/list':
      return rpcResult(id, { tools: await tools.list() })
    case 'tools/call': {
      if (typeof params.name !== 'string') return rpcError(id, -32602, 'tools/call needs a tool name')
      return rpcResult(id, await tools.call(params.name, params.arguments || {}))
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method}`)
  }
}

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(body === undefined ? '' : JSON.stringify(body))
}

/** One set of board links and tools per runtime. */
export function createMcpServer({ events, links = createBoardLinks(), actionTimeoutMs, policy = loadMcpPolicy(MCP_POLICY_DEFAULT), vaultRoot, ctx } = {}) {
  const tools = createMcpTools({ links, events, policy, vaultRoot, ctx, ...(actionTimeoutMs ? { actionTimeoutMs } : {}) })
  return {
    links,
    tools,
    async handle(req, res) {
      if (new URL(req.url, 'http://127.0.0.1').pathname !== MCP_PATH) return false
      // A web page on another site must not drive the board (DNS rebinding).
      if (!fromOwnPage(req)) {
        sendJson(res, 403, rpcError(null, -32000, 'A6 only accepts MCP from this machine.'))
        return true
      }
      if (req.method === 'GET') {
        // No server-initiated stream: every answer comes back on the POST.
        sendJson(res, 405, undefined, { allow: 'POST' })
        return true
      }
      if (req.method === 'DELETE') {
        sendJson(res, 405, undefined, { allow: 'POST' })
        return true
      }
      if (req.method !== 'POST') return false

      let body
      try {
        body = await readJsonBody(req, { maxBytes: MAX_LARGE_JSON_BYTES })
      } catch (error) {
        if (error?.status === 413) throw error
        sendJson(res, 400, rpcError(null, -32700, 'Parse error'))
        return true
      }
      const batch = Array.isArray(body)
      const messages = batch ? body : [body]
      const answers = (await Promise.all(messages.map((m) => answerMcpMessage(m, tools)))).filter(Boolean)
      if (!answers.length) {
        sendJson(res, 202, undefined)
        return true
      }
      sendJson(res, 200, batch ? answers : answers[0])
      return true
    },
  }
}
