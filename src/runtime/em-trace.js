/**
 * Full traces of Em turns, for beta testers.
 *
 * Off unless beta tester mode is on (Settings → Privacy and Feedback). Unlike
 * the turn journal and shared diagnostics, which hold counts only, a trace
 * holds the whole turn: the prompt, every model reply, every tool call with
 * its arguments and result. It contains board content, so it is sent only
 * while the person has chosen to take part, and only to A6.
 *
 * One turn is one trace: a root run for the turn, with a child run per model
 * call and per tool call, in order. The root's metadata carries the journal's
 * counts (profile, time, tokens, approvals) so traces can be filtered and
 * compared without opening them.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { egressFetch } from './outbound-egress.js'

export const DEFAULT_TRACE_ENDPOINT = 'https://api.smith.langchain.com'
export const DEFAULT_TRACE_PROJECT = 'A6-local-traces'
/** Longest single string kept in a trace: enough for Em's whole prompt. Longer ones are cut, and say so. */
export const MAX_TRACE_STRING = 150_000
/** A whole trace as JSON, in bytes. A6's intake takes 3.5 MB; a trace over this is cut down until it fits. */
export const MAX_TRACE_BYTES = 3_000_000
const SHORT_TRACE_STRING = 12_000
const MAX_DEPTH = 8
const MAX_ARRAY = 400
const SEND_TIMEOUT_MS = 15_000
/** Copies kept on this Mac in beta tester mode: the newest turns, the rest removed. */
export const MAX_KEPT_TRACES = 200
const CUT_NOTE_RE = /… <cut, (\d+) chars in all>$/
const DATA_URL_RE = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)?;base64,/i

/** Where A6 takes full traces from beta testers, on the A6 Beta origin. */
export const A6_TRACE_PATH = '/api/traces/ingest'

/**
 * Where traces go and whether they go at all.
 *
 * Nothing is sent unless beta tester mode is on (src/runtime/beta-tester.js).
 * With it on, traces go to A6. A developer who sets A6_LANGSMITH_API_KEY in
 * the environment sends them to a LangSmith project of their own instead.
 */
export function traceSettings(keys = {}, { betaTester = false, a6Origin = '', installId = null, dir = '', keepDir = '' } = {}) {
  const apiKey = String(keys.langsmith || '').trim()
  const project = String(keys.traceProject || '').trim() || DEFAULT_TRACE_PROJECT
  // A folder on this Mac (A6_TRACE_DIR): every turn's trace is written there as a file and sent nowhere.
  // For a developer or a test run; it wins over beta tester mode, so nothing leaves the Mac.
  const folder = String(dir || '').trim().replace(/^~(?=[/\\]|$)/, homedir())
  if (folder) return { enabled: true, betaTester: false, to: 'dir', apiKey: '', project, endpoint: '', dir: folder }
  if (!betaTester) return { enabled: false, betaTester: false, to: null, apiKey: '', project, endpoint: '' }
  // Beta tester mode also keeps a copy on this Mac (the last MAX_KEPT_TRACES turns),
  // so a turn can be read here without fetching it back from A6.
  const keep = String(keepDir || '').trim().replace(/^~(?=[/\\]|$)/, homedir())
  const kept = keep ? { keepDir: keep } : {}
  if (apiKey) {
    return {
      enabled: true,
      betaTester: true,
      to: 'langsmith',
      apiKey,
      project,
      endpoint: String(keys.traceEndpoint || '').trim().replace(/\/+$/, '') || DEFAULT_TRACE_ENDPOINT,
      ...kept,
    }
  }
  const origin = String(a6Origin || '').trim().replace(/\/+$/, '')
  return { enabled: Boolean(origin) || Boolean(keep), betaTester: true, to: origin ? 'a6' : 'dir', apiKey: '', project, endpoint: origin, installId, ...(origin ? kept : { dir: keep, keepLast: MAX_KEPT_TRACES }) }
}

/**
 * A copy that is safe to send: long strings cut, pictures replaced by their
 * size, depth and list length bounded. Keys and tokens are not expected in a
 * turn, but anything named like one is dropped.
 */
export function sanitizeForTrace(value, depth = 0, maxString = MAX_TRACE_STRING) {
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'string') {
    if (DATA_URL_RE.test(value)) return `<${value.slice(5, value.indexOf(';'))} data, ${value.length} chars>`
    if (value.length <= maxString) return value
    // A string cut once already keeps its first count: the length before any cut.
    const before = value.match(CUT_NOTE_RE)
    return `${value.slice(0, maxString)}… <cut, ${before ? before[1] : value.length} chars in all>`
  }
  if (typeof value !== 'object') return String(value)
  if (depth >= MAX_DEPTH) return '<nested too deep>'
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY).map((item) => sanitizeForTrace(item, depth + 1, maxString))
    if (value.length > MAX_ARRAY) items.push(`<${value.length - MAX_ARRAY} more>`)
    return items
  }
  const out = {}
  for (const [key, item] of Object.entries(value)) {
    if (/api[_-]?key|authorization|secret|password|token$/i.test(key) && typeof item === 'string') continue
    out[key] = sanitizeForTrace(item, depth + 1, maxString)
  }
  return out
}

/** LangSmith orders runs in a trace by this: start time, then id, parent first. */
function dottedOrder(startMs, id, parent = '') {
  const stamp = new Date(startMs).toISOString().replace(/[-:.]/g, '').replace('Z', '000Z')
  return `${parent ? `${parent}.` : ''}${stamp}${id}`
}

const toolNames = (tools) => (Array.isArray(tools) ? tools.map((tool) => tool?.function?.name || tool?.name).filter(Boolean) : [])

function traceEgressOpen(settings) {
  return Boolean(settings?.enabled) && settings?.betaTester !== false
}

/**
 * A tracer for one turn. With tracing off every method is a pass-through and
 * nothing is kept. `finish` sends the trace and never throws: a trace that
 * cannot be sent must not break the turn.
 */
export function createEmTrace({ settings = traceSettings(), fetchImpl = globalThis.fetch, now = () => Date.now(), newId = randomUUID, tags = [] } = {}) {
  if (!settings?.enabled) {
    return {
      enabled: false,
      wrapModel: (llm) => llm,
      wrapTool: (dispatch) => dispatch,
      wrapCritic: (critic) => critic,
      async finish() { return { sent: false, reason: 'off' } },
    }
  }

  const traceId = newId()
  const startedAt = now()
  const rootOrder = dottedOrder(startedAt, traceId)
  const children = []
  // The model is sent the whole conversation each round. After the first call
  // only what is new is recorded, so a 12-round turn is not 12 copies of the prompt.
  let messagesSeen = 0

  const child = ({ name, runType, inputs, startMs, endMs, outputs, error, metadata }) => {
    const id = newId()
    children.push({
      id,
      trace_id: traceId,
      parent_run_id: traceId,
      dotted_order: dottedOrder(startMs, id, rootOrder),
      name,
      run_type: runType,
      start_time: new Date(startMs).toISOString(),
      end_time: new Date(endMs).toISOString(),
      inputs: sanitizeForTrace(inputs),
      outputs: sanitizeForTrace(outputs),
      ...(error ? { error: String(error).slice(0, 2000) } : {}),
      extra: { metadata: { ...(metadata || {}) } },
      session_name: settings.project,
    })
  }

  return {
    enabled: true,
    traceId,

    /** Wrap the turn's model function: each call becomes an `llm` run. */
    wrapModel(llm, { model = null, provider = 'openrouter' } = {}) {
      let round = 0
      return async (request = {}, ...rest) => {
        round += 1
        const startMs = now()
        const messages = Array.isArray(request.messages) ? request.messages : []
        const fresh = messages.slice(messagesSeen)
        const inputs = {
          messages: messagesSeen === 0 ? messages : fresh,
          ...(messagesSeen > 0 ? { note: `Only the ${fresh.length} messages added since the last model call; ${messagesSeen} earlier ones are in the calls above.` } : {}),
          tools: toolNames(request.tools),
          ...(request.toolChoice ? { toolChoice: request.toolChoice } : {}),
          ...(request.reasoningMode ? { reasoningMode: request.reasoningMode } : {}),
        }
        messagesSeen = messages.length
        try {
          const result = await llm(request, ...rest)
          child({
            name: `model call ${round}`,
            runType: 'llm',
            inputs,
            startMs,
            endMs: now(),
            outputs: { content: result?.content || '', toolCalls: result?.toolCalls || [], ...(result?.usage ? { usage: result.usage } : {}) },
            metadata: { ...(model ? { ls_model_name: model, ls_provider: provider } : {}), round },
          })
          return result
        } catch (error) {
          child({ name: `model call ${round}`, runType: 'llm', inputs, startMs, endMs: now(), outputs: {}, error: error?.message || error, metadata: { round } })
          throw error
        }
      }
    },

    /** Wrap the tool dispatcher: each call becomes a `tool` run with its arguments and result. */
    wrapTool(dispatch) {
      return async (toolCall, ...rest) => {
        const startMs = now()
        const name = String(toolCall?.name || 'tool').slice(0, 80)
        try {
          const result = await dispatch(toolCall, ...rest)
          // Tools that bring schemas into the turn (a loaded skill) carry them in the result; names are enough here.
          const shown = result && typeof result === 'object' && Array.isArray(result.companionTools)
            ? { ...result, companionTools: toolNames(result.companionTools) }
            : result
          child({ name, runType: 'tool', inputs: toolCall?.arguments ?? {}, startMs, endMs: now(), outputs: { result: shown }, error: result?.error || null })
          return result
        } catch (error) {
          child({ name, runType: 'tool', inputs: toolCall?.arguments ?? {}, startMs, endMs: now(), outputs: {}, error: error?.message || error })
          throw error
        }
      }
    },

    /**
     * Wrap the outcome critic (critic/outcomeCritic.js): one `llm` run with
     * the text it read and its verdict, so a trace shows why a turn got one
     * more round, or why it did not.
     */
    wrapCritic(critic) {
      if (typeof critic !== 'function') return critic
      return async (...args) => {
        const startMs = now()
        try {
          const verdict = await critic(...args)
          const { input, ...shown } = verdict && typeof verdict === 'object' ? verdict : { verdict }
          child({
            name: 'outcome critic',
            runType: 'llm',
            inputs: input ? { input } : {},
            startMs,
            endMs: now(),
            outputs: verdict ? shown : { verdict: null, note: 'no verdict (no key, an error or too slow): the turn ended as it would have' },
            metadata: shown?.model ? { ls_model_name: shown.model } : {},
          })
          return verdict
        } catch (error) {
          child({ name: 'outcome critic', runType: 'llm', inputs: {}, startMs, endMs: now(), outputs: {}, error: error?.message || error })
          throw error
        }
      }
    },

    /**
     * Close the turn and send it. `metadata` is the journal's counts for the
     * turn; `userMessage` and `reply` are what the person typed and read.
     */
    async finish({ userMessage = '', reply = '', ok = true, error = null, metadata = {}, surfaceId = '' } = {}) {
      const endMs = now()
      const root = {
        id: traceId,
        trace_id: traceId,
        dotted_order: rootOrder,
        name: 'Em turn',
        run_type: 'chain',
        start_time: new Date(startedAt).toISOString(),
        end_time: new Date(endMs).toISOString(),
        inputs: sanitizeForTrace({ message: userMessage, board: surfaceId }),
        outputs: sanitizeForTrace({ reply, ok }),
        ...(error ? { error: String(error).slice(0, 2000) } : {}),
        extra: { metadata: sanitizeForTrace({ ...metadata, steps: children.length }) },
        tags: ['a6-local', 'em-turn', ...tags].filter(Boolean),
        session_name: settings.project,
      }
      if (settings.to === 'dir') return writeTraceFile(settings.dir, { traceId, startedAt, runs: [root, ...children] }, { keepLast: settings.keepLast || 0 })
      // The copy on this Mac is whole, never cut for size, and written whatever happens to the send.
      const keeping = settings.keepDir
        ? writeTraceFile(settings.keepDir, { traceId, startedAt, runs: [root, ...children] }, { keepLast: MAX_KEPT_TRACES })
        : null
      const sent = await sendRuns(root)
      const kept = keeping ? await keeping : null
      return kept?.path ? { ...sent, keptAt: kept.path } : sent
    },
  }

  async function sendRuns(root) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS)
      timer.unref?.()
      // A6's intake counts bytes, and text outside ASCII is more than one byte a character.
      const bytes = (list) => Buffer.byteLength(JSON.stringify(list), 'utf8')
      const shorter = (list, max) => list.map((run) => ({ ...run, inputs: sanitizeForTrace(run.inputs, 0, max), outputs: sanitizeForTrace(run.outputs, 0, max) }))
      let runs = [root, ...children]
      // A very long turn: keep every step with shorter text in each, and check again after each cut.
      for (const max of [SHORT_TRACE_STRING, 1_500]) {
        if (bytes(runs) <= MAX_TRACE_BYTES) break
        runs = shorter(runs, max)
      }
      // Still too big: send the turn itself, and say the steps were left out.
      if (bytes(runs) > MAX_TRACE_BYTES) {
        runs = shorter([{ ...root, extra: { metadata: { ...root.extra.metadata, stepsLeftOut: children.length } } }], 1_500)
      }
      // To A6 with this install's random id and no key. A developer's environment key sends to their own LangSmith project instead.
      const request = settings.to === 'a6'
        ? {
            url: `${settings.endpoint}${A6_TRACE_PATH}`,
            headers: { 'content-type': 'application/json' },
            body: { v: 1, installId: settings.installId || null, post: runs },
          }
        : {
            url: `${settings.endpoint}/runs/batch`,
            headers: { 'content-type': 'application/json', 'x-api-key': settings.apiKey },
            body: { post: runs },
          }
      const res = await egressFetch(
        'beta-trace',
        request.url,
        { method: 'POST', headers: request.headers, body: JSON.stringify(request.body), signal: controller.signal },
        { enabled: traceEgressOpen(settings), fetchImpl },
      )
      clearTimeout(timer)
      const who = settings.to === 'a6' ? 'A6' : 'LangSmith'
      if (!res.ok) return { sent: false, to: settings.to, reason: `${who} answered ${res.status}`, traceId }
      // A6's intake answers 201 when it has passed the turn on. A site without the intake answers 200 with its home page, which is not a turn taken.
      if (settings.to === 'a6' && res.status !== 201) return { sent: false, to: settings.to, reason: `A6 did not take the turn (answered ${res.status})`, traceId }
      return { sent: true, to: settings.to, traceId, runs: runs.length, project: settings.project }
    } catch (sendError) {
      return { sent: false, to: settings.to, reason: String(sendError?.message || sendError).slice(0, 200), traceId }
    }
  }
}

/**
 * One turn as one JSON file in `dir`: the root run, then each step in order,
 * nothing cut for size. Named by time so a folder lists in turn order.
 */
async function writeTraceFile(dir, { traceId, startedAt, runs }, { keepLast = 0 } = {}) {
  const name = `${new Date(startedAt).toISOString().replace(/[:.]/g, '-')}-${traceId}.json`
  const path = join(dir, name)
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(path, `${JSON.stringify({ v: 1, traceId, runs }, null, 2)}\n`, 'utf8')
    if (keepLast > 0) await keepNewest(dir, keepLast)
    return { sent: true, to: 'dir', traceId, runs: runs.length, path }
  } catch (error) {
    return { sent: false, to: 'dir', reason: String(error?.message || error).slice(0, 200), traceId }
  }
}

/** Names start with the turn's time, so the oldest sort first. Best effort. */
async function keepNewest(dir, keep) {
  try {
    const names = (await readdir(dir)).filter((name) => name.endsWith('.json')).sort()
    await Promise.all(names.slice(0, Math.max(0, names.length - keep)).map((name) => rm(join(dir, name), { force: true })))
  } catch { /* a copy too many is harmless */ }
}
