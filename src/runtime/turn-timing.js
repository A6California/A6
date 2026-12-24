/**
 * Where an Em turn's time went: each model call, each tool, and the answer
 * check, in milliseconds. It goes into the turn journal row as `timing`, so
 * "that took 1:12" can be read as "4 model calls took 58 s, search took 2 s".
 * Names and numbers only; never arguments, results or text.
 */
const MAX_CALLS = 16
const MAX_TOOLS = 24

export function createTurnTiming({ now = () => Date.now(), model = null } = {}) {
  const startedAt = now()
  let firstModelAt = null
  const modelCalls = []
  const tools = new Map()
  let criticMs = 0
  let criticCalls = 0
  // Tokens the model reported, summed over the turn's calls. Null until one call reports them.
  let tokens = null
  const countTokens = (usage) => {
    if (!usage || typeof usage !== 'object') return
    const num = (...values) => values.map(Number).find((n) => Number.isFinite(n) && n >= 0) ?? 0
    const details = usage.prompt_tokens_details || usage.promptTokensDetails || {}
    tokens ??= { input: 0, output: 0, cached: 0 }
    tokens.input += num(usage.prompt_tokens, usage.promptTokens)
    tokens.output += num(usage.completion_tokens, usage.completionTokens)
    tokens.cached += num(details.cached_tokens, details.cachedTokens)
  }

  const track = async (run, done) => {
    const at = now()
    try {
      return await run()
    } finally {
      done(Math.max(0, now() - at))
    }
  }

  return {
    /** Wrap the turn's model function: every call is timed. */
    wrapModel(llm) {
      return (...args) => {
        firstModelAt ??= now()
        return track(async () => {
          const result = await llm(...args)
          countTokens(result?.usage)
          return result
        }, (ms) => modelCalls.push(ms))
      }
    },
    /** Wrap the tool dispatcher: time per tool name, summed over calls. */
    wrapTool(dispatch) {
      return (toolCall, ...rest) => track(() => dispatch(toolCall, ...rest), (ms) => {
        const name = String(toolCall?.name || 'unknown').slice(0, 60)
        const entry = tools.get(name) || { n: 0, ms: 0 }
        entry.n += 1
        entry.ms += ms
        tools.set(name, entry)
      })
    },
    /** Wrap the answer check (a separate model call after the reply). */
    wrapCritic(critic) {
      if (typeof critic !== 'function') return critic
      return (...args) => track(() => critic(...args), (ms) => { criticMs += ms; criticCalls += 1 })
    },
    summary() {
      const toolEntries = [...tools.entries()].sort((a, b) => b[1].ms - a[1].ms).slice(0, MAX_TOOLS)
      const sum = (list) => list.reduce((n, ms) => n + ms, 0)
      return {
        ...(model ? { model: String(model).slice(0, 80) } : {}),
        totalMs: Math.max(0, now() - startedAt),
        ...(firstModelAt != null ? { beforeModelMs: Math.max(0, firstModelAt - startedAt) } : {}),
        modelMs: sum(modelCalls),
        modelCalls: modelCalls.slice(0, MAX_CALLS),
        toolMs: sum(toolEntries.map(([, entry]) => entry.ms)),
        tools: Object.fromEntries(toolEntries),
        ...(criticCalls ? { criticMs, criticCalls } : {}),
        ...(tokens ? { tokens: { ...tokens } } : {}),
      }
    },
  }
}

/** A journal-safe copy: whole numbers, bounded lists. */
export function compactTiming(timing) {
  if (!timing || typeof timing !== 'object') return null
  const ms = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Math.round(Number(value))) : null)
  const tools = {}
  for (const [name, entry] of Object.entries(timing.tools || {}).slice(0, MAX_TOOLS)) {
    tools[String(name).slice(0, 60)] = { n: Math.max(0, Math.round(Number(entry?.n) || 0)), ms: ms(entry?.ms) ?? 0 }
  }
  return {
    ...(timing.model ? { model: String(timing.model).slice(0, 80) } : {}),
    totalMs: ms(timing.totalMs),
    ...(ms(timing.beforeModelMs) != null ? { beforeModelMs: ms(timing.beforeModelMs) } : {}),
    modelMs: ms(timing.modelMs) ?? 0,
    modelCalls: (Array.isArray(timing.modelCalls) ? timing.modelCalls : []).slice(0, MAX_CALLS).map((v) => ms(v) ?? 0),
    toolMs: ms(timing.toolMs) ?? 0,
    tools,
    ...(ms(timing.criticMs) != null && timing.criticCalls ? { criticMs: ms(timing.criticMs), criticCalls: Math.round(Number(timing.criticCalls)) } : {}),
    // What the model was sent and wrote, and how much of the input came from the provider's cache.
    ...(timing.tokens && typeof timing.tokens === 'object'
      ? { tokens: { input: ms(timing.tokens.input) ?? 0, output: ms(timing.tokens.output) ?? 0, cached: ms(timing.tokens.cached) ?? 0 } }
      : {}),
  }
}
